import { loadConfig } from './config.js';
import { migrate, openDb } from './db.js';
import { buildProxy } from './proxy.js';
import { httpStreamlab } from './streamlab.js';
import { runWorker } from './worker.js';

const cfg = loadConfig();
const db = await openDb(cfg.dbUrl);
await migrate(db);
const stop = new AbortController();
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => stop.abort());
console.log('dailies-room worker started');
await runWorker(
  { db, streamlab: httpStreamlab(cfg.streamlabUrl), buildProxy, mediaDir: cfg.mediaDir, log: console.log },
  stop.signal,
);
await db.close();
