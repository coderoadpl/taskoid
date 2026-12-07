import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

const databaseName = `taskoid_0028_${randomUUID().replaceAll('-', '')}`;
const baseDatabaseUrl =
  process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const migrationDatabaseUrl = new URL(baseDatabaseUrl);
migrationDatabaseUrl.pathname = `/${databaseName}`;
const migrationsFolder = 'server/drizzle';
const admin = new pg.Pool({ connectionString: baseDatabaseUrl });
const pool = new pg.Pool({ connectionString: migrationDatabaseUrl.toString() });
let databaseCreated = false;

const WORK_LOG_MIGRATIONS = ['0025_work_logs.sql', '0026_work_log_indexes.sql', '0027_tailscale_actor_attribution.sql', '0028_work_logs_api.sql'];

const replay = async (file: string) => {
  const migration = await readFile(join(migrationsFolder, file), 'utf8');
  for (const statement of migration.split('--> statement-breakpoint')) await pool.query(statement);
};

const catalog = async () => {
  const constraints = await pool.query<{ conname: string }>(`SELECT conname FROM pg_constraint
    WHERE conrelid IN ('public.work_logs'::regclass, 'public.worklog_tasks'::regclass, 'public.work_log_events'::regclass) ORDER BY conname`);
  const indexes = await pool.query<{ indexname: string }>(`SELECT indexname FROM pg_indexes
    WHERE schemaname = 'public' AND tablename IN ('work_logs', 'worklog_tasks', 'work_log_events') ORDER BY indexname`);
  const columns = await pool.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'work_logs' ORDER BY column_name`);
  return { constraints: constraints.rows.map((row) => row.conname), indexes: indexes.rows.map((row) => row.indexname), columns: columns.rows.map((row) => row.column_name) };
};

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${databaseName}`);
  databaseCreated = true;
  await migrateNodePg(drizzleNodePg(pool), { migrationsFolder });
}, 60_000);

afterAll(async () => {
  try {
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${databaseName} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

it('replays the work log migrations 0025 to 0028 twice without changing the schema', async () => {
  const before = await catalog();
  expect(before.constraints).toEqual(expect.arrayContaining([
    'work_logs_parent_fk', 'work_logs_evidence_level_check', 'work_logs_api_fields_check', 'work_log_events_source_key', 'work_log_events_log_fk',
  ]));
  expect(before.indexes).toEqual(expect.arrayContaining(['work_logs_session_identity_uidx', 'work_log_events_log_occurred_idx']));

  for (let round = 0; round < 2; round += 1) for (const file of WORK_LOG_MIGRATIONS) await replay(file);

  expect(await catalog()).toEqual(before);
});

it('keeps one work log per session identity and one event per source event id after the replay', async () => {
  await pool.query(`INSERT INTO tenants (id, slug, name, created_at) VALUES ('replay-test', 'replay-test', 'Replay test', now()::text)`);
  const insertLog = (agentId: string | null) => pool.query(`INSERT INTO work_logs
    (id, tenant_id, agent_kind, state, native_session_id, host, started_at, last_activity_at, agent_id)
    VALUES ($1, 'replay-test', 'codex', 'active', 'session-1', 'host', now(), now(), $2)`, [randomUUID(), agentId]);
  await expect(insertLog(null)).resolves.toMatchObject({ rowCount: 1 });
  await expect(insertLog(null)).rejects.toMatchObject({ code: '23505', constraint: 'work_logs_session_identity_uidx' });
  await expect(insertLog('subagent-1')).resolves.toMatchObject({ rowCount: 1 });

  const log = await pool.query<{ id: string }>(`SELECT id FROM work_logs WHERE tenant_id = 'replay-test' AND agent_id IS NULL`);
  const insertEvent = () => pool.query(`INSERT INTO work_log_events (id, tenant_id, work_log_id, event_name, source_event_id, occurred_at)
    VALUES ($1, 'replay-test', $2, 'activity', 'event-1', now())`, [randomUUID(), log.rows[0]?.id]);
  await expect(insertEvent()).resolves.toMatchObject({ rowCount: 1 });
  await expect(insertEvent()).rejects.toMatchObject({ code: '23505', constraint: 'work_log_events_source_key' });
});
