// Live stage: the whole flow against a real streamlab on :8080 and a dailies API started here
// (PGlite in .data, inline worker). Skips cleanly when streamlab or ffmpeg is missing.
// Usage: node ci/live.mjs <out-dir>
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(process.argv[2] ?? join(ROOT, '.data/ci/live'));
const STREAMLAB = process.env.STREAMLAB_URL ?? 'http://127.0.0.1:8080';
const PORT = Number(process.env.DAILIES_LIVE_PORT ?? 8091);
const DR = `http://127.0.0.1:${PORT}`;
const FRAME = 61; // 01:00:00;00 is frame 107892 at 29.97 DF; 61 frames later is 01:00:02;01
const EXPECT_TC = '01:00:02;01';
const FRAMES = 75;

const skip = (why) => {
  console.log(`SKIP: ${why}`);
  process.exit(0);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const r = await fetch(`${STREAMLAB}/healthz`, { signal: AbortSignal.timeout(3000) });
  if (!r.ok) skip(`streamlab at ${STREAMLAB} answered ${r.status}`);
} catch {
  skip(`streamlab is not running at ${STREAMLAB} (start it from the streamlab checkout)`);
}
if (spawnSync('ffmpeg', ['-version']).status !== 0) skip('ffmpeg is not installed');

mkdirSync(OUT, { recursive: true });
const clip = join(OUT, 'live-clip.mp4');
// Audio too: streamlab's HLS starts audio before video, which is what broke forced-CFR proxies.
const ff = spawnSync('ffmpeg', [
  '-y', '-loglevel', 'error',
  '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30000/1001',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
  '-frames:v', String(FRAMES), '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', clip,
]);
if (ff.status !== 0) throw new Error(`ffmpeg failed: ${ff.stderr}`);

// The test account is throwaway: a random address and password made for this run only.
const email = `dailies-live-${randomBytes(4).toString('hex')}@example.test`;
const password = randomBytes(12).toString('base64url');
const signup = await fetch(`${STREAMLAB}/api/auth/signup`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ email, password, role: 'creator' }),
});
if (signup.status !== 201) throw new Error(`streamlab signup: ${signup.status} ${await signup.text()}`);
const session = /sl_session=([^;]+)/.exec(signup.headers.get('set-cookie') ?? '')?.[1];
if (!session) throw new Error('streamlab signup set no sl_session cookie');
const cookie = `sl_session=${session}`;

const api = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: join(ROOT, 'api'),
  env: {
    ...process.env,
    DAILIES_PORT: String(PORT),
    DAILIES_DB_URL: `pglite:${join(OUT, 'pglite')}`,
    DAILIES_MEDIA_DIR: join(OUT, 'media'),
    STREAMLAB_URL: STREAMLAB,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let apiLog = '';
api.stdout.on('data', (d) => (apiLog += d));
api.stderr.on('data', (d) => (apiLog += d));

async function dr(path, init = {}) {
  const res = await fetch(`${DR}${path}`, {
    ...init,
    headers: { cookie, ...(init.body ? { 'content-type': 'application/json' } : {}), ...(init.headers ?? {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init.method ?? 'GET'} ${path}: ${res.status} ${text}`);
  return text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
}

try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${DR}/healthz`)).ok) break;
    } catch {
      /* not up yet */
    }
    if (i > 60) throw new Error(`dailies API did not start:\n${apiLog}`);
    await sleep(500);
  }
  const project = await dr('/api/dr/projects', {
    method: 'POST',
    body: JSON.stringify({ name: 'live check', start_timecode: '01:00:00;00', drop_frame: true }),
  });
  const size = statSync(clip).size;
  const { version, upload } = await dr(`/api/dr/projects/${project.id}/versions`, {
    method: 'POST',
    body: JSON.stringify({ label: 'live', size_bytes: size }),
  });
  const put = await fetch(upload.url, { method: upload.method, headers: upload.headers, body: readFileSync(clip) });
  if (!put.ok) throw new Error(`upload PUT: ${put.status}`);
  await dr(`/api/dr/versions/${version.id}/upload-complete`, { method: 'POST' });
  console.log(`uploaded v${version.number}; waiting for streamlab and the proxy worker`);

  let v;
  for (let i = 0; i < 180; i++) {
    v = await dr(`/api/dr/versions/${version.id}`);
    if (v.status === 'ready' || v.status === 'failed') break;
    await sleep(2000);
  }
  if (v.status !== 'ready') throw new Error(`version ended ${v.status}: ${v.error ?? 'timed out'}`);
  console.log(`ready: ${v.frame_count} frames at ${v.fps.num}/${v.fps.den}`);
  if (v.fps.num !== 30000 || v.fps.den !== 1001) throw new Error('proxy lost 29.97');
  if (v.frame_count !== FRAMES) throw new Error(`proxy has ${v.frame_count} frames, not ${FRAMES}`);

  const link = await dr(`/api/dr/projects/${project.id}/share-links`, {
    method: 'POST',
    body: JSON.stringify({ role: 'commenter', label: 'live guest' }),
  });
  const guest = await fetch(`${DR}/api/dr/versions/${version.id}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-share-token': link.token },
    body: JSON.stringify({ frame: FRAME, body: 'Live check note', author_name: 'Live guest' }),
  });
  if (guest.status !== 201) throw new Error(`guest comment: ${guest.status} ${await guest.text()}`);

  const edl = await dr(`/api/dr/versions/${version.id}/export.edl`);
  if (!edl.includes(`${EXPECT_TC} 01:00:02;02 ${EXPECT_TC} 01:00:02;02`)) throw new Error(`EDL lacks ${EXPECT_TC}:\n${edl}`);
  const csv = await dr(`/api/dr/versions/${version.id}/export.csv`);
  if (!csv.includes(`,${FRAME},${EXPECT_TC},Live guest,Live check note,`)) throw new Error(`CSV lacks the note:\n${csv}`);
  const frames = await dr(`/media/${version.id}/frames.json`);
  if (frames.frame_count !== v.frame_count) throw new Error('frames.json disagrees with the version');
  if (JSON.stringify(frames.keyframes) !== '[0,30,60]') throw new Error(`keyframes ${frames.keyframes}`);
  const playlist = await dr(`/media/${version.id}/index.m3u8`);
  if (!playlist.includes('#EXT-X-MAP')) throw new Error('playlist is not fMP4 HLS');
  console.log(`EDL marker at ${EXPECT_TC}: ok`);
} finally {
  api.kill('SIGTERM');
}
