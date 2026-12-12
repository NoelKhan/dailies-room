// The review-proxy worker. A version waits in `transcoding` while streamlab builds its HLS
// ladder; once streamlab reports it ready, one worker claims it (`proxying`), re-encodes the
// top rendition into the 1-second-GOP proxy and writes the frame index, then marks it `ready`.
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db } from './db.js';
import type { ProxyBuilder } from './proxy.js';
import type { Streamlab } from './streamlab.js';

export interface WorkerDeps {
  db: Db;
  streamlab: Streamlab;
  buildProxy: ProxyBuilder;
  mediaDir: string;
  /** How long streamlab may take before the version is marked failed. */
  transcodeTimeoutMs?: number;
  log?: (msg: string) => void;
}

interface Waiting {
  id: string;
  streamlab_video_id: string;
  waited_ms: number;
}

/** One pass over waiting versions. Returns how many became ready. */
export async function workerTick(deps: WorkerDeps): Promise<number> {
  const { db, streamlab, log = () => {} } = deps;
  const timeout = deps.transcodeTimeoutMs ?? 60 * 60_000;
  const waiting = await db.query<Waiting>(
    `select id, streamlab_video_id, extract(epoch from now() - transcoding_since) * 1000 as waited_ms
       from versions where status = 'transcoding' order by transcoding_since limit 20`,
  );
  let ready = 0;
  for (const w of waiting) {
    const video = await streamlab.getVideo(w.streamlab_video_id).catch((e: Error) => {
      log(`streamlab lookup for ${w.id} failed: ${e.message}`);
      return null;
    });
    if (!video || video.status !== 'ready' || !video.playback) {
      if (Number(w.waited_ms) > timeout) {
        await db.query(
          `update versions set status = 'failed', error = 'streamlab did not finish transcoding in time' where id = $1 and status = 'transcoding'`,
          [w.id],
        );
      }
      continue;
    }
    const [claimed] = await db.query(
      `update versions set status = 'proxying', claimed_at = now(), attempts = attempts + 1
         where id = $1 and status = 'transcoding' returning id`,
      [w.id],
    );
    if (!claimed) continue; // another worker took it
    const outDir = join(deps.mediaDir, w.id);
    try {
      await rm(outDir, { recursive: true, force: true });
      await mkdir(outDir, { recursive: true });
      const index = await deps.buildProxy(video.playback.hls, outDir);
      await db.query(
        `update versions set status = 'ready', fps_num = $2, fps_den = $3, frame_count = $4, duration_s = $5,
                width = $6, height = $7, error = null where id = $1`,
        [w.id, index.fps.num, index.fps.den, index.frame_count, index.duration_s, index.width, index.height],
      );
      ready++;
      log(`version ${w.id} ready: ${index.frame_count} frames at ${index.fps.num}/${index.fps.den}`);
    } catch (e) {
      const msg = (e as Error).message.replace(/\0/g, '').slice(0, 2000);
      await db.query(`update versions set status = 'failed', error = $2 where id = $1`, [w.id, `proxy failed: ${msg}`]);
      log(`version ${w.id} failed: ${msg}`);
    }
  }
  return ready;
}

/** Puts versions back in the queue if a worker died while proxying them (claimed over 2 h ago). */
export async function requeueStale(db: Db): Promise<void> {
  await db.query(
    `update versions set status = case when attempts >= 3 then 'failed' else 'transcoding' end,
            error = case when attempts >= 3 then 'proxy worker gave up after 3 attempts' else error end
      where status = 'proxying' and claimed_at < now() - interval '2 hours'`,
  );
}

export async function runWorker(deps: WorkerDeps, signal: AbortSignal, intervalMs = 3000): Promise<void> {
  while (!signal.aborted) {
    try {
      await requeueStale(deps.db);
      await workerTick(deps);
    } catch (e) {
      deps.log?.(`worker tick failed: ${(e as Error).message}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}
