// The review proxy: an H.264 HLS (fMP4) with a keyframe every second and no
// B-frames, so any frame is at most one second of decode from a keyframe, plus `frames.json`,
// the frame-index sidecar the player uses to turn media time into exact frame numbers.
import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { nominal, parseRate, type Rate } from './timecode.js';

export interface FrameIndex {
  version: 1;
  fps: Rate;
  gop: number;
  frame_count: number;
  /** Presentation time of frame 0 in the proxy, in seconds; the player subtracts it. */
  first_pts: number;
  duration_s: number;
  width: number;
  height: number;
  keyframes: number[];
  segments: { uri: string; first_frame: number; frames: number }[];
}

const STANDARD_RATES: Rate[] = [
  { num: 24000, den: 1001 },
  { num: 24, den: 1 },
  { num: 25, den: 1 },
  { num: 30000, den: 1001 },
  { num: 30, den: 1 },
  { num: 50, den: 1 },
  { num: 60000, den: 1001 },
  { num: 60, den: 1 },
];

/** Snaps a probed rate such as 2997/100 or 23.98 to the broadcast rational it stands for. */
export function snapRate(rate: Rate): Rate {
  const f = rate.num / rate.den;
  return STANDARD_RATES.find((r) => Math.abs(r.num / r.den - f) < 0.01) ?? rate;
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`${cmd} failed (${signal ?? code}): ${err.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

/** For an HLS master playlist, the highest-bandwidth variant; any other input is returned as is. */
export async function pickTopVariant(url: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  if (!/^https?:/.test(url) || !url.endsWith('.m3u8')) return url;
  const text = await (await fetchImpl(url, { signal: AbortSignal.timeout(15000) })).text();
  const lines = text.split(/\r?\n/);
  let best: { bw: number; uri: string } | null = null;
  lines.forEach((line, i) => {
    const m = /^#EXT-X-STREAM-INF:.*?BANDWIDTH=(\d+)/.exec(line);
    const uri = lines[i + 1]?.trim();
    if (m && uri && !uri.startsWith('#') && (!best || Number(m[1]) > best.bw)) best = { bw: Number(m[1]), uri };
  });
  return best ? new URL((best as { uri: string }).uri, url).toString() : url;
}

export async function probeVideo(input: string): Promise<{ rate: Rate; width: number; height: number }> {
  const out = await run(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=r_frame_rate,width,height',
      '-of',
      'json',
      input,
    ],
    60_000,
  );
  const s = (JSON.parse(out) as { streams?: { r_frame_rate: string; width: number; height: number }[] }).streams?.[0];
  if (!s) throw new Error('the input has no video stream');
  return { rate: snapRate(parseRate(s.r_frame_rate)), width: s.width, height: s.height };
}

export function proxyArgs(input: string, outDir: string, rate: Rate, maxHeight = 720): string[] {
  // Frames keep their source timestamps; frames.json records first_pts so players can line up.
  const gop = nominal(rate);
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', `scale=-2:'min(${maxHeight},ih)'`,
    // Passthrough keeps one output frame per source frame. Forcing CFR here duplicates a frame
    // when audio starts before video, which streamlab's HLS often does.
    '-fps_mode', 'passthrough',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p',
    '-g', String(gop), '-keyint_min', String(gop), '-sc_threshold', '0', '-bf', '0',
    '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
    '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', join(outDir, 'seg_%05d.m4s'),
    join(outDir, 'index.m3u8'),
  ]; // prettier-ignore
}

/** Reads the proxy's video packets back and writes the frame index next to the playlist. */
export async function indexProxy(outDir: string, rate: Rate): Promise<FrameIndex> {
  const playlist = join(outDir, 'index.m3u8');
  const [packets, dims] = await Promise.all([
    run(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', playlist],
      300_000,
    ),
    probeVideo(playlist),
  ]);
  const frames = packets
    .split('\n')
    .map((l) => l.trim().split(','))
    .filter((p) => p[0] && p[0] !== 'N/A')
    .map(([pts, flags]) => ({ pts: Number(pts), key: (flags ?? '').startsWith('K') }))
    .sort((a, b) => a.pts - b.pts);
  if (frames.length === 0) throw new Error('the proxy has no video frames');
  const firstPts = frames[0]!.pts;
  const keyframes = frames.flatMap((f, i) => (f.key ? [i] : []));
  const uris = (await readFile(playlist, 'utf8')).split(/\r?\n/).filter((l) => l && !l.startsWith('#'));
  const segments = uris.map((uri, i) => {
    const first = keyframes[i] ?? frames.length;
    const next = keyframes[i + 1] ?? frames.length;
    return { uri, first_frame: first, frames: next - first };
  });
  const index: FrameIndex = {
    version: 1,
    fps: rate,
    gop: nominal(rate),
    frame_count: frames.length,
    first_pts: firstPts,
    duration_s: (frames.length * rate.den) / rate.num,
    width: dims.width,
    height: dims.height,
    keyframes,
    segments,
  };
  await writeFile(join(outDir, 'frames.json'), JSON.stringify(index));
  return index;
}

export type ProxyBuilder = (input: string, outDir: string) => Promise<FrameIndex>;

export const buildProxy: ProxyBuilder = async (input, outDir) => {
  const source = await pickTopVariant(input);
  const { rate } = await probeVideo(source);
  await run('ffmpeg', proxyArgs(source, outDir, rate), 60 * 60_000);
  return indexProxy(outDir, rate);
};
