// A tiny query interface over node-postgres or PGlite (embedded Postgres, used by tests and
// for a zero-Docker dev run: DAILIES_DB_URL=pglite:.data/pg, or pglite:memory).
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Runs a script of several statements (no parameters) in one round trip. */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

export async function openDb(url: string): Promise<Db> {
  if (url.startsWith('pglite:')) {
    const { PGlite } = await import('@electric-sql/pglite');
    const where = url.slice('pglite:'.length);
    const lite = new PGlite(where === 'memory' ? undefined : where);
    // PGlite runs one query at a time, so calls are serialised by its own queue.
    return {
      async query<T>(sql: string, params: unknown[] = []) {
        return (await lite.query<T>(sql, params)).rows;
      },
      async exec(sql: string) {
        await lite.exec(sql);
      },
      close: () => lite.close(),
    };
  }
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  return {
    async query<T>(sql: string, params: unknown[] = []) {
      return (await pool.query(sql, params)).rows as T[];
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url));

export async function migrate(db: Db): Promise<string[]> {
  await db.query(
    'create table if not exists dailies_migrations (name text primary key, applied_at timestamptz not null default now())',
  );
  const done = new Set((await db.query<{ name: string }>('select name from dailies_migrations')).map((r) => r.name));
  const applied: string[] = [];
  for (const name of (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    const sql = await readFile(join(MIGRATIONS, name), 'utf8');
    const quoted = name.replace(/'/g, "''");
    // One script, so a failed migration rolls back as a whole on either driver.
    await db.exec(`begin;\n${sql}\n;insert into dailies_migrations (name) values ('${quoted}');\ncommit;`);
    applied.push(name);
  }
  return applied;
}
