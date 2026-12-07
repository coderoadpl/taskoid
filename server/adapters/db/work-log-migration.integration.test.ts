import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, expect, it } from 'vitest';

const baseDatabaseUrl =
  process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const migrationsFolder = 'server/drizzle';
const admin = new pg.Pool({ connectionString: baseDatabaseUrl });
const createdDatabases: string[] = [];
let closing = false;

const isTerminatedByAdmin = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01';
const databasePool = (prefix: string) => {
  const name = `${prefix}_${randomUUID().replaceAll('-', '')}`;
  const url = new URL(baseDatabaseUrl);
  url.pathname = `/${name}`;
  const created = new pg.Pool({ connectionString: url.toString() });
  created.on('error', (error: unknown) => {
    if (!closing || !isTerminatedByAdmin(error)) throw error;
  });
  return { name, pool: created };
};
const migrated = databasePool('taskoid_0028');
const populated = databasePool('taskoid_0028_data');
const pool = migrated.pool;

const WORK_LOG_MIGRATIONS = ['0025_work_logs.sql', '0026_work_log_indexes.sql', '0027_tailscale_actor_attribution.sql', '0028_work_logs_api.sql', '0031_agent_feed_indexes.sql'];

const statementsOf = async (file: string) =>
  (await readFile(join(migrationsFolder, file), 'utf8')).split('--> statement-breakpoint');
const replay = async (file: string) => {
  for (const statement of await statementsOf(file)) await pool.query(statement);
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

const journalSchema = z.object({ entries: z.array(z.object({ tag: z.string() })) });

beforeAll(async () => {
  for (const { name } of [migrated, populated]) {
    await admin.query(`CREATE DATABASE ${name}`);
    createdDatabases.push(name);
  }
  await migrateNodePg(drizzleNodePg(pool), { migrationsFolder });
}, 60_000);

afterAll(async () => {
  try {
    closing = true;
    await Promise.all([migrated.pool.end(), populated.pool.end()]);
    for (const name of createdDatabases) await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

it('replays the work log migrations 0025 to 0028 and 0031 twice without changing the schema', async () => {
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
  await expect(pool.query(`UPDATE work_logs SET parent_work_log_id = id WHERE id = $1`, [log.rows[0]?.id]))
    .rejects.toMatchObject({ code: '23514', constraint: 'work_logs_api_fields_check' });
  const insertEvent = () => pool.query(`INSERT INTO work_log_events (id, tenant_id, work_log_id, event_name, source_event_id, occurred_at)
    VALUES ($1, 'replay-test', $2, 'activity', 'event-1', now())`, [randomUUID(), log.rows[0]?.id]);
  await expect(insertEvent()).resolves.toMatchObject({ rowCount: 1 });
  await expect(insertEvent()).rejects.toMatchObject({ code: '23505', constraint: 'work_log_events_source_key' });
});

it('migrates duplicate legacy sessions without losing a row or a task link', async () => {
  const data = populated.pool;
  const journal = journalSchema.parse(JSON.parse(await readFile(join(migrationsFolder, 'meta/_journal.json'), 'utf8')));
  const tags = journal.entries.map((entry) => entry.tag);
  const target = tags.indexOf('0028_work_logs_api');
  expect(target).toBeGreaterThan(0);
  for (const tag of tags.slice(0, target)) {
    for (const statement of await statementsOf(`${tag}.sql`)) await data.query(statement);
  }

  const [projectId, taskId, olderId, newerId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  await data.query(`INSERT INTO tenants (id, slug, name, created_at) VALUES ('legacy', 'legacy', 'Legacy', now()::text)`);
  await data.query(`INSERT INTO projects (id, tenant_id, key, name) VALUES ($1, 'legacy', 'LEG', 'Legacy')`, [projectId]);
  await data.query(`INSERT INTO tasks (id, tenant_id, title, created_by, created_at) VALUES ($1, 'legacy', 'Legacy task', 'legacy-user', now())`, [taskId]);
  for (const [id, activity] of [[olderId, '2026-12-01T10:00:00Z'], [newerId, '2026-12-02T10:00:00Z']]) {
    await data.query(`INSERT INTO work_logs (id, tenant_id, project_id, agent_kind, state, native_session_id, host, started_at, last_activity_at)
      VALUES ($1, 'legacy', $2, 'codex', 'active', 'dup-session', 'host', $3, $3)`, [id, projectId, activity]);
    await data.query(`INSERT INTO worklog_tasks (tenant_id, work_log_id, task_id) VALUES ('legacy', $1, $2)`, [id, taskId]);
  }

  const statements = await statementsOf('0028_work_logs_api.sql');
  const dedupe = statements.findIndex((statement) => statement.includes('row_number()'));
  expect(dedupe).toBeGreaterThan(0);
  for (const statement of statements.slice(0, dedupe + 1)) await data.query(statement);
  for (const statement of statements) await data.query(statement);

  const rows = await data.query<{ id: string; agent_id: string | null }>(`SELECT id, agent_id FROM work_logs WHERE tenant_id = 'legacy' ORDER BY last_activity_at`);
  expect(rows.rows).toEqual([{ id: olderId, agent_id: `legacy-${olderId}` }, { id: newerId, agent_id: null }]);
  const links = await data.query(`SELECT work_log_id FROM worklog_tasks WHERE tenant_id = 'legacy' AND task_id = $1`, [taskId]);
  expect(links.rowCount).toBe(2);
  await expect(data.query(`INSERT INTO work_logs (id, tenant_id, agent_kind, state, native_session_id, host, started_at, last_activity_at)
    VALUES ($1, 'legacy', 'codex', 'active', 'dup-session', 'host', now(), now())`, [randomUUID()]))
    .rejects.toMatchObject({ code: '23505', constraint: 'work_logs_session_identity_uidx' });
});
