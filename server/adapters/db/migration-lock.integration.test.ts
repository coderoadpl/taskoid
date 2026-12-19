import { spawn } from 'node:child_process';
import { join } from 'node:path';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { MIGRATION_LOCK_KEY, withMigrationLock } from './migration-lock.js';

const LOCK_DB = 'taskoid_migration_lock_itest';
const RACE_DB = 'taskoid_migration_race_itest';
const baseDatabaseUrl = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const databaseUrl = (database: string): string => {
  const url = new URL(baseDatabaseUrl);
  url.pathname = `/${database}`;
  return url.toString();
};
const tsxBin = join(process.cwd(), 'node_modules/.bin/tsx');

const withAdmin = async (run: (admin: pg.Client) => Promise<void>): Promise<void> => {
  const admin = new pg.Client({ connectionString: baseDatabaseUrl });
  await admin.connect();
  try {
    await run(admin);
  } finally {
    await admin.end();
  }
};

const dropDatabase = (database: string) => withAdmin(async (admin) => {
  await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
});

const recreateDatabase = (database: string) => withAdmin(async (admin) => {
  await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${database}`);
});

const connect = async (database: string): Promise<pg.Client> => {
  const client = new pg.Client({ connectionString: databaseUrl(database) });
  await client.connect();
  return client;
};

const tryLock = async (client: pg.Client): Promise<boolean> => {
  const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [MIGRATION_LOCK_KEY]);
  if (rows[0]?.locked === true) await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
  return rows[0]?.locked === true;
};

const runMigrate = (): Promise<{ code: number | null; output: string }> =>
  new Promise((resolve) => {
    const child = spawn(tsxBin, ['server/adapters/db/migrate.ts'], {
      env: { ...process.env, DB_DRIVER: 'node-postgres', DATABASE_URL: databaseUrl(RACE_DB) },
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString(); });
    child.on('close', (code) => resolve({ code, output }));
  });

describe('migration advisory lock against PostgreSQL', () => {
  let holder: pg.Client;
  let observer: pg.Client;

  beforeAll(async () => {
    await recreateDatabase(LOCK_DB);
    holder = await connect(LOCK_DB);
    observer = await connect(LOCK_DB);
  });

  afterAll(async () => {
    await holder.end();
    await observer.end();
    await dropDatabase(LOCK_DB);
    await dropDatabase(RACE_DB);
  });

  it('holds the lock while migrating and releases it after success', async () => {
    const heldDuringRun = await withMigrationLock(holder, () => tryLock(observer));
    expect(heldDuringRun).toBe(false);
    expect(await tryLock(observer)).toBe(true);
  });

  it('releases the lock after a failed migration', async () => {
    await expect(withMigrationLock(holder, async () => {
      expect(await tryLock(observer)).toBe(false);
      throw new Error('migration failed');
    })).rejects.toThrow('migration failed');
    expect(await tryLock(observer)).toBe(true);
  });

  it('serializes concurrent migrators so their critical sections never overlap', async () => {
    const events: string[] = [];
    const migrator = (name: string, session: pg.Client) => withMigrationLock(session, async () => {
      events.push(`${name}:start`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      events.push(`${name}:end`);
    });
    await Promise.all([migrator('a', holder), migrator('b', observer)]);
    expect([
      ['a:start', 'a:end', 'b:start', 'b:end'],
      ['b:start', 'b:end', 'a:start', 'a:end'],
    ]).toContainEqual(events);
  });

  it('applies every migration once when two migrate processes start together on an empty database', async () => {
    await recreateDatabase(RACE_DB);
    const results = await Promise.all([runMigrate(), runMigrate()]);
    for (const { code, output } of results) expect(code, output).toBe(0);
    const client = await connect(RACE_DB);
    try {
      const { rows } = await client.query<{ total: string; distinct_hashes: string }>(
        'SELECT count(*) AS total, count(DISTINCT hash) AS distinct_hashes FROM drizzle.__drizzle_migrations',
      );
      expect(rows[0]?.total).toBe(rows[0]?.distinct_hashes);
      expect(Number(rows[0]?.total)).toBeGreaterThan(0);
    } finally {
      await client.end();
    }
  }, 60_000);
});
