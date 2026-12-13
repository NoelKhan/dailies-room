#!/usr/bin/env bash
# shellcheck disable=SC2329  # stage_* functions are called indirectly
# dailies-room local CI. Usage: ci/run.sh [--fast]   (STAGES=a,b to pick stages)
#   full : preflight, static, unit, e2e, live (live skips unless streamlab answers on :8080)
#   fast : preflight, static, unit, e2e; no streamlab, no ports, no network beyond npm ci
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
ROOT=$PWD
FAST=0
for a in "$@"; do
  case "$a" in
    --fast) FAST=1 ;;
    -h|--help) sed -n 2,4p "$0"; exit 0 ;;
    *) echo "unknown option: $a" >&2; exit 64 ;;
  esac
done
if [ -n "${STAGES:-}" ]; then
  IFS=',' read -r -a RUN_STAGES <<<"$STAGES"
elif [ "$FAST" = 1 ]; then
  RUN_STAGES=(preflight static unit e2e)
else
  RUN_STAGES=(preflight static unit e2e live)
fi

RUN_ID="$(date +%Y%m%d-%H%M%S)"
OUT="$ROOT/.data/ci/$RUN_ID"
mkdir -p "$OUT" "$ROOT/.data/tmp"
export npm_config_cache="${npm_config_cache:-$ROOT/.data/npm-cache}"
export TMPDIR="$ROOT/.data/tmp"
export NEXT_TELEMETRY_DISABLED=1
RESULTS=()
FAILED=0

stage_preflight() {
  node -e 'const [maj] = process.versions.node.split(".").map(Number); if (maj < 22) { console.error("node >= 22 needed, have " + process.version); process.exit(1); } console.log("node " + process.version)' || return 1
  if command -v ffmpeg >/dev/null; then ffmpeg -version | head -1; else echo "ffmpeg missing: proxy tests will skip"; fi
  for d in api web; do
    if [ ! -d "$d/node_modules" ] || [ "$d/package-lock.json" -nt "$d/node_modules/.package-lock.json" ]; then
      (cd "$d" && npm ci --no-audit --no-fund) || return 1
    fi
  done
}

stage_static() {
  (cd api && npx tsc --noEmit && npx eslint . && npx prettier --check .) || return 1
  (cd web && npx tsc --noEmit && npx eslint . && npx prettier --check .) || return 1
  (cd web && npx next build) || return 1
  if command -v shellcheck >/dev/null; then shellcheck ci/*.sh; else echo "shellcheck not installed; skipped"; fi
}

stage_unit() {
  (cd api && npx vitest run --exclude 'test/**/*.e2e.test.ts') || return 1
  (cd web && npx vitest run) || return 1
}

stage_e2e() {
  # PGlite + a contract-following streamlab stub; the proxy test uses real ffmpeg when present.
  (cd api && npx vitest run test/api.e2e.test.ts)
}

stage_live() {
  node "$ROOT/ci/live.mjs" "$OUT"
}

for s in "${RUN_STAGES[@]}"; do
  if ! declare -F "stage_$s" >/dev/null; then echo "unknown stage: $s" >&2; exit 64; fi
  printf '== %s\n' "$s"
  start=$(date +%s)
  stage_"$s" >"$OUT/$s.log" 2>&1
  rc=$?
  dur=$(( $(date +%s) - start ))
  status=pass
  if [ $rc -eq 0 ] && grep -q '^SKIP:' "$OUT/$s.log"; then status=skip; fi
  if [ $rc -ne 0 ]; then status=fail; FAILED=1; fi
  tail -n 3 "$OUT/$s.log" | sed 's/^/   /'
  printf '   -> %s (%ss)\n' "$status" "$dur"
  RESULTS+=("$s|$status|$dur")
  [ $rc -ne 0 ] && break
done

{
  echo "# dailies-room CI $RUN_ID"
  echo
  echo "| stage | result | seconds |"
  echo "|---|---|---|"
  for r in "${RESULTS[@]}"; do IFS='|' read -r n st d <<<"$r"; echo "| $n | $st | $d |"; done
} >"$OUT/report.md"
{
  printf '{"run":"%s","ok":%s,"stages":[' "$RUN_ID" "$([ $FAILED = 0 ] && echo true || echo false)"
  sep=""
  for r in "${RESULTS[@]}"; do IFS='|' read -r n st d <<<"$r"; printf '%s{"name":"%s","result":"%s","seconds":%s}' "$sep" "$n" "$st" "$d"; sep=","; done
  printf ']}\n'
} >"$OUT/report.json"
echo "report: $OUT/report.md"
exit $FAILED
