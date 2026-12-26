import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const database = `taskoid_restore_owner_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || [...base.searchParams.keys()].some((key) => ['host', 'hostaddr', 'service', 'port'].includes(key))) {
  throw new Error('The restore-drill integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const db = new pg.Client({ connectionString: base.href });
const sqlRoot = join(import.meta.dirname, '../../..', 'ops/k8s/base/drill/scripts');
const ownerSql = readFileSync(join(sqlRoot, 'owner.sql'), 'utf8');
const tableCountsSql = readFileSync(join(sqlRoot, '../../../../backup/table-counts.sql'), 'utf8');
let databaseCreated = false;

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await db.connect();
});

beforeEach(async () => {
  await db.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public;
    CREATE TABLE tenants (id text PRIMARY KEY);
    CREATE TABLE "user" (id text PRIMARY KEY);
    CREATE TABLE tenant_admins (id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id), user_id text NOT NULL, role text NOT NULL);
    CREATE TABLE actors (id uuid PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id), user_id text, kind text NOT NULL, disabled_at timestamptz);
    CREATE TABLE members (id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id));
    CREATE TABLE tasks (id uuid PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id));
    CREATE TABLE audit_events (id uuid PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id), at timestamptz NOT NULL);
    INSERT INTO tenants VALUES ('workspace');
    INSERT INTO "user" VALUES ('owner');
    INSERT INTO tenant_admins VALUES ('admin', 'workspace', 'owner', 'owner');
    INSERT INTO actors VALUES ('00000000-0000-4000-8000-000000000001', 'workspace', 'owner', 'human', NULL);
    INSERT INTO tasks VALUES ('00000000-0000-4000-8000-000000000002', 'workspace');
    INSERT INTO audit_events VALUES ('00000000-0000-4000-8000-000000000003', 'workspace', now());`);
});

afterAll(async () => {
  try {
    await db.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

const status = async (): Promise<string> => {
  const result = await db.query(ownerSql);
  return z.array(z.object({ owner_status: z.enum(['owner-usable', 'owner-unusable']) })).length(1).parse(result.rows)[0]?.owner_status ?? '';
};

describe('restore drill SQL against the tenant-scoped schema', () => {
  it('accepts a user with an owner grant and an enabled human actor, even without members', async () => {
    expect(await status()).toBe('owner-usable');
    const counts = await db.query(tableCountsSql);
    expect(counts.rows).toContainEqual({ table_name: 'public.members', row_count: '0' });
    expect(counts.rows).toContainEqual({ table_name: 'public.tasks', row_count: '1' });
  });

  it.each([
    ['a missing user', 'DELETE FROM "user"'],
    ['only an admin grant', "UPDATE tenant_admins SET role = 'admin'"],
    ['a disabled actor', 'UPDATE actors SET disabled_at = now()'],
    ['only an agent actor', "UPDATE actors SET kind = 'agent', user_id = NULL"],
    ['a missing actor', 'DELETE FROM actors'],
    ['a different actor user', "UPDATE actors SET user_id = 'someone-else'"],
    ['a workspace whose owner exists only in another workspace', "INSERT INTO tenants VALUES ('other'); INSERT INTO tenant_admins VALUES ('other-admin', 'other', 'owner', 'owner')"],
    ['an empty instance', 'TRUNCATE tenants CASCADE'],
  ])('rejects %s', async (_name, mutation) => {
    await db.query(mutation);
    expect(await status()).toBe('owner-unusable');
  });

  it('rejects a fixture missing the real tenant_id column rather than silently accepting it', async () => {
    await db.query('ALTER TABLE actors DROP COLUMN tenant_id');
    await expect(status()).rejects.toThrow(/tenant_id/);
  });
});
