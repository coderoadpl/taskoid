import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { API_ROUTES, auditPageSchema, envelopeSchema, taskCreateOutputSchema } from '@taskoid/contract';
import { buildApp } from './app.js';
import { baseDeps } from './testing.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createTenantRepository, createTenantAccessReader, createTenantDomainRepository } from '#adapters/db/repositories.js';
import * as schema from '#adapters/db/schema.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = '/taskoid_write_itest';
const pool = new pg.Pool({ connectionString: url.toString() });
const admin = new pg.Client({ connectionString: base });
const db = drizzle(pool, { schema });
const deps = baseDeps();
deps.ids = { nextId: randomUUID };
deps.tasks = createTaskRepository(db);
deps.audit = createAuditRepository(db);
deps.tenants = createTenantRepository(db);
deps.tenantAccess = createTenantAccessReader(db);
deps.tenantDomains = createTenantDomainRepository(db);
deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, sessionId: 'test-session' }) };
const app = buildApp(deps);
const tenantId = 'write-tests';
const headers = { 'x-tenant': 'write-tests', 'content-type': 'application/json' };
const post = (key: string, title = key, suffix = '') => app.request(API_ROUTES.tasksCreate.path + suffix, {
  method: 'POST', headers: { ...headers, 'Idempotency-Key': key, 'Taskoid-Source': 'cli', 'Taskoid-Host': 'test-host' }, body: JSON.stringify({ title }),
});
const counts = async () => (await pool.query(`SELECT
  (SELECT count(*)::int FROM tasks) AS tasks,
  (SELECT count(*)::int FROM audit_events) AS audit,
  (SELECT count(*)::int FROM idempotency_records) AS receipts`)).rows;

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_write_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_write_itest');
  await migrate(drizzle(pool), { migrationsFolder: 'server/drizzle' });
  await pool.query("INSERT INTO tenants (id,slug,name,created_at) VALUES ($1,$1,'Writes',$2)", [tenantId, new Date().toISOString()]);
  await pool.query("INSERT INTO tenant_admins (id,tenant_id,user_id,role) VALUES ('grant',$1,'writer','owner')", [tenantId]);
}, 30_000);
afterAll(async () => {
  await pool.end();
  await admin.query('DROP DATABASE IF EXISTS taskoid_write_itest');
  await admin.end();
});

describe('v1 shared write pipeline with real Postgres', () => {
  it.each(Object.entries(API_ROUTES).filter(([, route]) => route.path.startsWith('/api/v1/') && route.method !== 'GET'))(
    'registry write %s replays three times byte-for-byte and creates one resource and event', async (name, route) => {
      const inputs: Record<string, unknown> = { tasksCreate: { title: 'Registry replay' } };
      expect(inputs).toHaveProperty(name);
      const key = randomUUID();
      const send = () => app.request(route.path, { method: route.method, headers: { ...headers, 'Idempotency-Key': key, 'Taskoid-Source': 'cli', 'Taskoid-Host': 'test-host' }, body: JSON.stringify(inputs[name]) });
      const first = await send();
      expect(first.status).toBe(200);
      const body = await first.text();
      const firstCount = await counts();
      for (let i = 0; i < 3; i += 1) {
        const replay = await send();
        expect(replay.status).toBe(first.status);
        expect(await replay.text()).toBe(body);
        expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
        for (const header of ['content-type', 'cache-control', 'x-request-id']) expect(replay.headers.get(header)).toBe(first.headers.get(header));
      }
      expect(await counts()).toEqual(firstCount);
      const events = await pool.query('SELECT * FROM audit_events WHERE idempotency_key=$1', [key]);
      expect(events.rows).toHaveLength(1);
      expect(events.rows[0]).toMatchObject({ action: 'task.create', actor_user_id: 'writer', actor_id: null, token_id: null, session_id: 'test-session', host: 'test-host', source: 'cli', request_id: first.headers.get('x-request-id'), plan_id: null });
    },
  );
  it('rejects key reuse with another canonical body with 422', async () => {
    const key = randomUUID();
    expect((await post(key)).status).toBe(200);
    const response = await post(key, 'changed');
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: 'idempotency_key_reused', retryable: false });
  });
  it('scopes the same key independently to workspace and session user', async () => {
    const key = randomUUID();
    expect((await post(key)).status).toBe(200);
    await pool.query("INSERT INTO tenants (id,slug,name,created_at) VALUES ('scope','scope','Scope',$1)", [new Date().toISOString()]);
    await pool.query("INSERT INTO tenant_admins (id,tenant_id,user_id,role) VALUES ('scope-grant','scope','writer','owner'),('second-writer','write-tests','writer-2','admin')");
    const scoped = await app.request(API_ROUTES.tasksCreate.path, { method: 'POST', headers: { ...headers, 'x-tenant': 'scope', 'Idempotency-Key': key }, body: JSON.stringify({ title: key }) });
    expect(scoped.status).toBe(200);
    expect(scoped.headers.get('Idempotent-Replayed')).toBeNull();
    const auth = deps.authPort;
    try {
      deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer-2', email: 'writer2@example.test', name: 'Writer 2', emailVerified: true }) };
      const secondPrincipal = await post(key);
      expect(secondPrincipal.status).toBe(200);
      expect(secondPrincipal.headers.get('Idempotent-Replayed')).toBeNull();
      expect((await pool.query('SELECT count(*)::int AS count FROM idempotency_records WHERE key=$1', [key])).rows).toEqual([{ count: 3 }]);
    } finally {
      deps.authPort = auth;
      await pool.query("DELETE FROM tenants WHERE id='scope'");
    }
  });
  it('two concurrent requests with one key never create two resources', async () => {
    const key = randomUUID();
    const results = await Promise.all([post(key), post(key)]);
    const statuses = results.map((response) => response.status).sort();
    expect([[200, 200], [200, 409]]).toContainEqual(statuses);
    if (statuses[1] === 200) expect(results.filter((r) => r.headers.get('Idempotent-Replayed') === 'true')).toHaveLength(1);
    expect((await pool.query('SELECT count(*)::int AS count FROM tasks WHERE title=$1', [key])).rows).toEqual([{ count: 1 }]);
    expect((await pool.query('SELECT count(*)::int AS count FROM audit_events WHERE idempotency_key=$1', [key])).rows).toEqual([{ count: 1 }]);
  });
  it('returns retryable 409 while an identical principal key is locked in flight', async () => {
    const key = randomUUID();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([tenantId, 'user:writer', key])]);
      const response = await post(key);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'idempotency_in_progress', retryable: true });
    } finally { await client.query('ROLLBACK'); client.release(); }
    expect((await post(key)).status).toBe(200);
  });
  it('dry-run leaves tasks audit and receipts unchanged and does not consume its key', async () => {
    const key = randomUUID();
    const before = await counts();
    const response = await post(key, 'preview', '?dryRun=true');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, data: { dryRun: true, result: { task: { title: 'preview' } }, changes: expect.arrayContaining([{ entity: 'task', id: expect.stringMatching(/^tsk_/), field: 'title', before: null, after: 'preview' }]), warnings: [] } });
    expect(await counts()).toEqual(before);
    expect((await post(key, 'different real input')).status).toBe(200);
  });
  it('does not cache validation failures as completed receipts', async () => {
    const key = randomUUID();
    const before = await counts();
    expect((await post(key, '')).status).toBe(400);
    expect(await counts()).toEqual(before);
    expect((await post(key, 'valid')).status).toBe(200);
  });
  it('allocates gap-free workspace sequences under concurrent unrelated writes', async () => {
    const responses = await Promise.all(Array.from({ length: 12 }, () => post(randomUUID())));
    expect(responses.every((response) => response.status === 200)).toBe(true);
    const rows = await pool.query('SELECT seq::text FROM audit_events WHERE tenant_id=$1 ORDER BY audit_events.seq', [tenantId]);
    expect(rows.rows.map((row, i) => z.object({ seq: z.string() }).parse(row).seq === String(i + 1))).not.toContain(false);
  });
  it('rolls back the domain write and receipt when its audit insert fails', async () => {
    const previous = await pool.query('SELECT seq::text FROM audit_counters WHERE tenant_id=$1', [tenantId]);
    await pool.query('UPDATE audit_counters SET seq=0 WHERE tenant_id=$1', [tenantId]);
    const before = await counts();
    const key = randomUUID();
    try {
      expect((await post(key)).status).toBe(500);
      expect(await counts()).toEqual(before);
    } finally {
      await pool.query('UPDATE audit_counters SET seq=$1 WHERE tenant_id=$2', [z.object({ seq: z.string() }).parse(previous.rows[0]).seq, tenantId]);
    }
    expect((await post(key)).status).toBe(200);
  });
  it('retains late-replay receipts for 31 days and purges without a scheduler', async () => {
    const key = randomUUID();
    expect((await post(key)).status).toBe(200);
    await pool.query("UPDATE idempotency_records SET created_at=now()-interval '25 hours' WHERE key=$1", [key]);
    const before = await counts();
    const expired = await post(key);
    expect(expired.status).toBe(409);
    expect(await expired.json()).toMatchObject({ code: 'conflict', details: { reason: 'idempotency_receipt_retained' }, retryable: false });
    await pool.query('SELECT purge_idempotency_records()');
    expect((await post(key)).status).toBe(409);
    expect(await counts()).toEqual(before);
    const receipt = await pool.query('SELECT response_body,resulting_ids FROM idempotency_records WHERE key=$1', [key]);
    expect(receipt.rows[0]).toMatchObject({ response_body: null, resulting_ids: [expect.stringMatching(/^tsk_/)] });
    await pool.query("UPDATE idempotency_records SET created_at=now()-interval '32 days' WHERE key=$1", [key]);
    await pool.query('SELECT purge_idempotency_records()');
    expect((await pool.query('SELECT id FROM idempotency_records WHERE key=$1', [key])).rows).toEqual([]);
  });
  it('pages the authorized audit log on seq without leaking other tenants', async () => {
    const first = await app.request(API_ROUTES.audit.path + '?limit=2', { headers });
    const firstBody = envelopeSchema(auditPageSchema).parse(await first.json());
    expect(firstBody.ok).toBe(true);
    if (!firstBody.ok) throw new Error('Expected audit page');
    expect(firstBody.data.items.map((event) => event.seq)).toEqual(['1', '2']);
    const next = await app.request(API_ROUTES.audit.path + '?limit=2&cursor=' + firstBody.data.nextCursor, { headers });
    const nextBody = envelopeSchema(auditPageSchema).parse(await next.json());
    expect(nextBody.ok && nextBody.data.items.map((event) => event.seq)).toEqual(['3', '4']);
    await pool.query("INSERT INTO tenants (id,slug,name,created_at) VALUES ('other','other','Other',$1)", [new Date().toISOString()]);
    await pool.query("INSERT INTO tenant_admins (id,tenant_id,user_id,role) VALUES ('other-grant','other','writer','admin')");
    const other = await app.request(API_ROUTES.audit.path, { headers: { 'x-tenant': 'other' } });
    expect(await other.json()).toEqual({ ok: true, data: { items: [], nextCursor: null } });
  });
  it('rejects UPDATE and direct DELETE but allows owning-tenant offboarding cascade', async () => {
    await expect(pool.query("UPDATE audit_events SET host='forged' WHERE tenant_id=$1", [tenantId])).rejects.toThrow('append-only');
    await expect(pool.query('DELETE FROM audit_events WHERE tenant_id=$1', [tenantId])).rejects.toThrow('append-only');
    const result = await post(randomUUID());
    expect(envelopeSchema(taskCreateOutputSchema).parse(await result.json()).ok).toBe(true);
    await pool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
    expect(await counts()).toEqual([{ tasks: 0, audit: 0, receipts: 0 }]);
  });
});
