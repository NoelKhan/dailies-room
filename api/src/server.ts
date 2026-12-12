import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate, openDb } from './db.js';
import { buildProxy } from './proxy.js';
import { httpStreamlab } from './streamlab.js';
import { runWorker } from './worker.js';

const cfg = loadConfig();
const db = await openDb(cfg.dbUrl);
const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(', ')}`);
const app = await buildApp({
  db,
  streamlab: httpStreamlab(cfg.streamlabUrl),
  mediaDir: cfg.mediaDir,
  webUrl: cfg.webUrl,
  logger: true,
});
await app.listen({ port: cfg.port, host: cfg.host });

// PGlite allows one process per data dir, so with it (or DAILIES_INLINE_WORKER=1) the proxy
// worker runs inside the API process.
const stop = new AbortController();
if (cfg.dbUrl.startsWith('pglite:') || process.env.DAILIES_INLINE_WORKER === '1') {
  const streamlab = httpStreamlab(cfg.streamlabUrl);
  void runWorker({ db, streamlab, buildProxy, mediaDir: cfg.mediaDir, log: (m) => app.log.info(m) }, stop.signal);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => {
    stop.abort();
    void app
      .close()
      .then(() => db.close())
      .then(() => process.exit(0));
  });
}
