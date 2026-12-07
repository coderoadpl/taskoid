import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { drizzle as drizzleNodePg } from 'drizzle-orm/node-postgres';
import { migrate as migrateNodePg } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

const databaseName = `taskoid_0027_${randomUUID().replaceAll('-', '')}`;
const baseDatabaseUrl =
  process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const migrationDatabaseUrl = new URL(baseDatabaseUrl);
migrationDatabaseUrl.pathname = `/${databaseName}`;
const migrationsFolder = 'server/drizzle';
const admin = new pg.Pool({ connectionString: baseDatabaseUrl });
const pool = new pg.Pool({ connectionString: migrationDatabaseUrl.toString() });
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${databaseName}`);
  databaseCreated = true;
  await migrateNodePg(drizzleNodePg(pool), { migrationsFolder });
}, 60_000);

afterAll(async () => {
  try {
    closing = true;
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${databaseName} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

it('replays the actor attribution migration without removing its constraint or index', async () => {
  const migration = await readFile(join(migrationsFolder, '0027_tailscale_actor_attribution.sql'), 'utf8');
  const statements = migration.split('--> statement-breakpoint').map((statement) => statement.trim());
  expect(statements).toHaveLength(2);
  expect(statements.find((statement) => statement.includes('DROP CONSTRAINT')))
    .toContain('ADD CONSTRAINT actors_kind_check');

  for (const statement of statements) await pool.query(statement);

  const constraint = await pool.query(`SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.actors'::regclass AND conname = 'actors_kind_check' AND contype = 'c'`);
  expect(constraint.rowCount).toBe(1);
  const index = await pool.query(`SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'actors' AND indexname = 'actors_agent_host_uidx'`);
  expect(index.rowCount).toBe(1);

  await pool.query(`INSERT INTO tenants (id, slug, name, created_at)
    VALUES ('migration-test', 'migration-test', 'Migration test', now()::text)`);
  const insertAgent = (hostLabel: string | null) => pool.query(`INSERT INTO actors
    (id, tenant_id, kind, display_name, agent_kind, host_label)
    VALUES ($1, 'migration-test', 'agent', 'Migration test agent', 'antigravity', $2)`, [randomUUID(), hostLabel]);
  await expect(insertAgent('host')).resolves.toMatchObject({ rowCount: 1 });
  await expect(insertAgent(null)).rejects.toMatchObject({ code: '23514', constraint: 'actors_kind_check' });
});
