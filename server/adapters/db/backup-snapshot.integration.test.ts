import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const database = `taskoid_backup_snapshot_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || [...base.searchParams.keys()].some((key) => ['host', 'hostaddr', 'service', 'port'].includes(key))) {
  throw new Error('The backup-snapshot integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const db = new pg.Client({ connectionString: base.href });
const backupScript = join(import.meta.dirname, '../../../ops/backup/backup.sh');
let databaseCreated = false;

beforeAll(async () => {
  expect(spawnSync('psql', ['--version']).status, 'PostgreSQL psql must be on PATH').toBe(0);
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await db.connect();
  await db.query('CREATE TABLE a_first (id integer); INSERT INTO a_first VALUES (1); CREATE TABLE z_locked (id integer)');
});

afterAll(async () => {
  try {
    await db.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

const waitUntil = async (predicate: () => Promise<boolean>, message: string): Promise<void> => {
  const deadline = performance.now() + 2_000;
  while (!(await predicate())) {
    if (performance.now() > deadline) throw new Error(message);
    await pause(10);
  }
};

const waiting = async (application: string, event: string): Promise<boolean> => {
  const result = await db.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND application_name = $2 AND wait_event_type = $3', [database, application, event]);
  return result.rowCount === 1;
};

describe('backup snapshot backend cancellation', () => {
  it.each(['lock wait', 'slow count'])('releases the counting backend and queued application work after a %s timeout', async (scenario) => {
    const root = mkdtempSync(join(tmpdir(), 'taskoid-backup-snapshot-'));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'pg_dump'), '#!/bin/sh\nif [ "$1" = --version ]; then printf "pg_dump (PostgreSQL) 16.16\\n"; exit 0; fi\nexit 9\n', { mode: 0o700 });
    writeFileSync(join(bin, 'pg_restore'), '#!/bin/sh\nif [ "$1" = --version ]; then printf "pg_restore (PostgreSQL) 16.16\\n"; exit 0; fi\nexit 9\n', { mode: 0o700 });
    const passphrase = join(root, 'passphrase');
    writeFileSync(passphrase, randomUUID(), { mode: 0o600 });
    const countsSql = join(root, 'counts.sql');
    writeFileSync(countsSql, `SELECT 'public.a_first', count(*) FROM a_first;\n${scenario === 'lock wait' ? "SELECT 'public.z_locked', count(*) FROM z_locked;" : 'SELECT pg_sleep(12);'}\n`);
    const name = `counts_${randomUUID()}`;
    const blocker = new pg.Client({ connectionString: base.href });
    const ddl = new pg.Client({ connectionString: base.href, application_name: `${name}_ddl` });
    const reader = new pg.Client({ connectionString: base.href, application_name: `${name}_read` });
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    let child: ReturnType<typeof spawn> | undefined;
    let finished: Promise<{ code: number | null; exitedAt: number }> | undefined;
    let altered: Promise<pg.QueryResult> | undefined;
    let read: Promise<pg.QueryResult> | undefined;
    let stderr = '';
    const started = performance.now();
    try {
      await Promise.all([blocker.connect(), ddl.connect(), reader.connect()]);
      if (scenario === 'lock wait') await blocker.query('BEGIN; LOCK TABLE z_locked IN ACCESS EXCLUSIVE MODE');
      child = spawn('sh', [backupScript, 'once'], {
        env: {
          ...process.env,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          PGHOST: base.hostname, PGPORT: base.port || '5432', PGUSER: decodeURIComponent(base.username), PGPASSWORD: decodeURIComponent(base.password), PGDATABASE: database, PGAPPNAME: name,
          BACKUP_PASSPHRASE_FILE: passphrase, BACKUP_DIR: join(root, 'backups'), BACKUP_TMPDIR: root,
          BACKUP_TABLE_COUNTS_SQL: countsSql, BACKUP_COUNTS_TIMEOUT_SECONDS: '3',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      child.stderr?.on('data', (data) => { stderr += String(data); });
      finished = new Promise((resolve, reject) => {
        child?.once('error', reject);
        child?.once('close', (code) => resolve({ code, exitedAt: performance.now() }));
      });
      await waitUntil(() => waiting(name, scenario === 'lock wait' ? 'Lock' : 'Timeout'), 'the real counting backend did not reach its controlled wait');
      altered = ddl.query('ALTER TABLE a_first ADD COLUMN changed integer');
      await waitUntil(() => waiting(`${name}_ddl`, 'Lock'), 'ALTER did not queue behind the counting transaction');
      read = reader.query('SELECT * FROM a_first');
      await waitUntil(() => waiting(`${name}_read`, 'Lock'), 'the application read did not queue behind ALTER');
      const result = await finished;
      expect(result.code, stderr).toBe(1);
      if (scenario === 'lock wait') {
        releaseTimer = setTimeout(() => { void blocker.query('ROLLBACK'); }, 6_000);
      }
      await Promise.all([altered, read]);
      const releasedAfterExit = (performance.now() - result.exitedAt) / 1000;
      console.info(`backup count ${scenario}: exit after ${((result.exitedAt - started) / 1000).toFixed(3)}s; ALTER and app read returned ${releasedAfterExit.toFixed(3)}s after exit`);
      expect(releasedAfterExit, 'a dead psql client must not leave the counting backend holding table locks').toBeLessThan(1.5);
      const remaining = await db.query('SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND application_name = $2', [database, name]);
      expect(remaining.rowCount).toBe(0);
      expect(readdirSync(join(root, 'backups'))).toEqual([]);
      expect(readdirSync(root).filter((entry) => entry.startsWith('taskoid-backup.'))).toEqual([]);
    } finally {
      clearTimeout(releaseTimer);
      await db.query('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND application_name = $2', [database, name]);
      await blocker.query('ROLLBACK');
      if (child?.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await finished;
      await Promise.allSettled([altered, read]);
      await Promise.all([blocker.end(), ddl.end(), reader.end()]);
      await db.query('ALTER TABLE a_first DROP COLUMN IF EXISTS changed');
      rmSync(root, { recursive: true, force: true });
    }
  }, 30_000);
});
