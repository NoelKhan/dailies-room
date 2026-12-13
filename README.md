# dailies room

A private, frame-accurate review room for cuts and dailies, built on top of
[streamlab](https://github.com/NoelKhan/streamlab). Upload a version, share a link, and
reviewers leave notes pinned to exact frames; the editor pulls them into Resolve as markers.

## Why

Review tools tend to pin notes to seconds, and seconds drift: at 29.97 drop-frame, "1:10:00" in a
browser is not the frame the editor sees. dailies room stores every note as a **frame number** and
only renders timecode as a label, using the same maths for the player, the API and the exports. A
note at frame 17982 of a 01:00:00;00 project is `01:10:00;00` in the player, the CSV and the EDL.

## Quick start

You need Node 22+, ffmpeg, and a running [streamlab](https://github.com/NoelKhan/streamlab)
(see its README; it listens on :8080, or set `STREAMLAB_URL`).

```bash
make install
make dev        # API on :8090 (PGlite in .data, worker inline) + web on :3100
```

Open http://localhost:3100 and sign in with a streamlab creator account.

## How it works

```
browser ──► web (Next.js, :3100) ─┬─ /api/auth/*  ──► streamlab (:8080)
                                  └─ /api/dr/*, /media/* ──► dailies API (Fastify, :8090)
                                                               │  ├─ Postgres or PGlite
                                                               │  └─ proxy worker ── ffmpeg
                                                               └─ streamlab API (OpenAPI contract only)
```

- **streamlab is used only through its OpenAPI contract**: `/api/auth/me` (the owner's
  `sl_session` cookie, kept first-party by the web app's rewrites), `createVideo`,
  `upload-complete` and `getVideo`. Uploads go straight to streamlab's presigned URL.
- **The worker** waits for streamlab's transcode, then re-encodes its top rendition into a review
  proxy: constant frame rate, 1 s GOP, no B-frames, fMP4 HLS, and a `frames.json` with fps,
  frame count, first PTS and keyframes.
- **The player** (hls.js) maps `mediaTime - first_pts` to a frame, using
  `requestVideoFrameCallback` where the browser has it, and seeks to the middle of a frame so
  rounding never lands on its neighbour. ←/→ step one frame, shift ten; type a timecode to jump.
- **Guests** use share links (`viewer` or `commenter`, optional expiry, revocable). The token is
  shown once; only its SHA-256 is stored. It travels as an `x-share-token` header.
- **Exports**: a Resolve marker EDL (one marker per thread, replies folded in) and a CSV guarded
  against spreadsheet formula injection.

## Layout

| Path                            | What                                                   |
| ------------------------------- | ------------------------------------------------------ |
| `api/src/timecode.ts`           | SMPTE maths: rational rates, 23.976 ND, 29.97/59.94 DF |
| `api/src/proxy.ts`              | ffmpeg review proxy and `frames.json`                  |
| `api/src/worker.ts`             | polls streamlab, claims versions, builds proxies       |
| `api/src/app.ts`                | routes under `/api/dr/*` and `/media/:versionId/:file` |
| `api/src/export.ts`             | EDL and CSV                                            |
| `web/src/components/Review.tsx` | the player and notes                                   |
| `web/src/lib/frames.ts`         | frame/time/timecode mapping for the player             |
| `ci/run.sh`                     | local CI (preflight, static, unit, e2e, live)          |

## Testing

```bash
bash ci/run.sh --fast   # static checks, next build, unit and API e2e (PGlite + streamlab stub)
bash ci/run.sh          # adds the live stage: real streamlab on :8080, real upload, EDL check
```

The live stage skips cleanly when streamlab or ffmpeg is missing. Reports land in `.data/ci/`.

## Honest limits

- The proxy is re-encoded from streamlab's top HLS rendition, so it is a second-generation encode.
  Fine for notes, not for judging grain or grade.
- Variable-frame-rate sources are snapped to the nearest standard rate.
- Every owner request checks the session with streamlab; there is no cache.
- With PGlite, one process owns the data dir, so the worker runs inside the API process. With
  Postgres, run `npm run worker` separately. A failed Postgres migration stops the process.
- The player needs Media Source Extensions (hls.js); there is no native-HLS fallback.
- No drawings, watermarks or FCPXML yet: see [ROADMAP.md](ROADMAP.md).

## Contributing

Issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md) and the
[code of conduct](CODE_OF_CONDUCT.md). [ROADMAP.md](ROADMAP.md) lists what is planned next.
Pull requests are applied upstream in the Self-made monorepo, then synced back here.

## Licence

MIT. See [LICENSE](LICENSE).
