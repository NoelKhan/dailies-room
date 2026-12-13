import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildProxy, pickTopVariant, snapRate, type FrameIndex } from '../src/proxy.js';

const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('snapRate and pickTopVariant', () => {
  it('snaps near rates to broadcast rationals', () => {
    expect(snapRate({ num: 2997, den: 100 })).toEqual({ num: 30000, den: 1001 });
    expect(snapRate({ num: 25, den: 1 })).toEqual({ num: 25, den: 1 });
    expect(snapRate({ num: 12, den: 1 })).toEqual({ num: 12, den: 1 });
  });

  it('picks the highest-bandwidth variant of a master playlist', async () => {
    const master =
      '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\nv360/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2800000\nv720/index.m3u8\n';
    const fake = (async () => new Response(master)) as unknown as typeof fetch;
    expect(await pickTopVariant('http://s/videos/x/master.m3u8', fake)).toBe('http://s/videos/x/v720/index.m3u8');
    expect(await pickTopVariant('/local/file.mp4', fake)).toBe('/local/file.mp4');
  });
});

describe.skipIf(!hasFfmpeg)('buildProxy (ffmpeg)', () => {
  let dir: string;
  let index: FrameIndex;

  beforeAll(async () => {
    dir = await mkdtemp(join(process.env.DAILIES_TMP ?? tmpdir(), 'proxy-'));
    const src = join(dir, 'src.mp4');
    // 75 frames at 23.976 with a long GOP (keyint 250), so every keyframe in the proxy is ours.
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24000/1001',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-frames:v', '75', '-shortest', '-c:v', 'libx264', '-g', '250', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]); // prettier-ignore
    const out = join(dir, 'proxy');
    await import('node:fs/promises').then((fs) => fs.mkdir(out));
    index = await buildProxy(src, out);
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('keeps every frame at the source rate', () => {
    expect(index.fps).toEqual({ num: 24000, den: 1001 });
    expect(index.frame_count).toBe(75);
    expect(index.width).toBe(640);
  });

  it('puts a keyframe every 24 frames and one segment per GOP', () => {
    expect(index.gop).toBe(24);
    expect(index.keyframes).toEqual([0, 24, 48, 72]);
    expect(index.segments.map((s) => [s.first_frame, s.frames])).toEqual([
      [0, 24],
      [24, 24],
      [48, 24],
      [72, 3],
    ]);
  });

  it('writes the playlist, init segment and sidecar', async () => {
    const files = await readdir(join(dir, 'proxy'));
    expect(files).toEqual(expect.arrayContaining(['index.m3u8', 'init.mp4', 'frames.json', 'seg_00000.m4s']));
    const sidecar = JSON.parse(await readFile(join(dir, 'proxy', 'frames.json'), 'utf8')) as FrameIndex;
    expect(sidecar.frame_count).toBe(75);
  });

  it('adds no frame when audio starts before video (as in streamlab HLS)', async () => {
    const src = join(dir, 'offset.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y',
      '-itsoffset', '0.05', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30000/1001',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-map', '0:v', '-map', '1:a', '-frames:v', '75', '-t', '3',
      '-c:v', 'libx264', '-g', '250', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src]); // prettier-ignore
    const out = join(dir, 'offset');
    await import('node:fs/promises').then((fs) => fs.mkdir(out));
    const idx = await buildProxy(src, out);
    expect(idx.fps).toEqual({ num: 30000, den: 1001 });
    expect(idx.frame_count).toBe(75);
    expect(idx.keyframes).toEqual([0, 30, 60]);
    expect(idx.first_pts).toBeGreaterThan(0.03);
  });
});
