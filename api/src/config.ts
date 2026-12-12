import { resolve } from 'node:path';

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  return {
    port: Number(env.DAILIES_PORT ?? 8090),
    host: env.DAILIES_HOST ?? '127.0.0.1',
    dbUrl: env.DAILIES_DB_URL ?? 'postgres://streamlab:streamlab@127.0.0.1:5433/dailies_room',
    streamlabUrl: env.STREAMLAB_URL ?? 'http://127.0.0.1:8080',
    mediaDir: resolve(env.DAILIES_MEDIA_DIR ?? '.data/media'),
    webUrl: env.DAILIES_WEB_URL ?? 'http://localhost:3100',
  };
}
