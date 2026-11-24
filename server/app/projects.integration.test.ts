import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';
import { projectWireSchema, statusWireSchema, sectionWireSchema, envelopeSchema, pageSchema } from '@taskoid/contract';
import { decodePublicId } from '@taskoid/domain';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_catalog_itest';
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
let app: ReturnType<typeof buildApp>;
let headers: Record<string, string>;
let tenantId: string;
const request = (path: string, method = 'GET', input?: unknown, key?: string) => app.request(path, {
  method, headers: { ...headers, ...(key ? { 'Idempotency-Key': key } : {}) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }),
});
const project = async (key: string) => {
  const response = await request('/api/v1/projects', 'POST', { key, name: key });
  const parsed = envelopeSchema(projectWireSchema).parse(await response.json());
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.data;
};
const statuses = async (projectId: string) => {
  const response = await request('/api/v1/statuses?projectId=' + projectId);
  const parsed = envelopeSchema(pageSchema(statusWireSchema)).parse(await response.json());
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.data.items;
};
const section = async (projectId: string, name: string) => {
  const response = await request('/api/v1/sections', 'POST', { projectId, name });
  const parsed = envelopeSchema(sectionWireSchema).parse(await response.json());
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.data;
};
beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_catalog_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_catalog_itest');
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const parsed = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: 'http://localhost:46317', APP_BASE_DOMAIN: 'localhost', BETTER_AUTH_SECRET: 'catalog-integration-secret-at-least-32-characters', AUTH_RATE_LIMIT: 'off' });
  if (!parsed.success) throw new Error(parsed.error.message);
  const deps = createDeps({ ...parsed.data, APP_BASE_URL: 'http://localhost:46317' }, { db, email: { sendMail: async () => {} } });
  app = buildApp(deps);
  const response = await app.request(emailAuthRequest('http://localhost:46317', 'signUp', { email: `${randomUUID()}@example.test`, name: 'Catalog', password: 'catalog-test-password' }));
  const account = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await response.json());
  tenantId = `personal-${account.user.id}`;
  const workspace = await deps.workspaces.find(tenantId);
  if (!workspace) throw new Error('No workspace');
  headers = { authorization: 'Bearer ' + account.token, 'x-tenant': workspace.slug, 'content-type': 'application/json' };
}, 30_000);
afterAll(async () => { await pool.end(); await admin.query('DROP DATABASE IF EXISTS taskoid_catalog_itest'); await admin.end(); });

describe('project catalog atomic persistence', () => {
  it('provisions Inbox defaults and creates six audited statuses with a replayable project', async () => {
    const list = envelopeSchema(pageSchema(projectWireSchema)).parse(await (await request('/api/v1/projects')).json());
    if (!list.ok) throw new Error('No projects');
    const inbox = list.data.items.find((p) => p.isInbox);
    if (!inbox) throw new Error('No Inbox');
    expect(await statuses(inbox.id)).toHaveLength(6);
    const key = randomUUID();
    const first = await request('/api/v1/projects', 'POST', { key: 'TEST', name: 'Test' }, key);
    expect(first.status).toBe(200);
    const body = await first.text();
    const replay = await request('/api/v1/projects', 'POST', { key: 'TEST', name: 'Test' }, key);
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true'); expect(await replay.text()).toBe(body);
    const parsed = envelopeSchema(projectWireSchema).parse(JSON.parse(body));
    if (!parsed.ok) throw new Error('No project');
    const initial = await statuses(parsed.data.id);
    expect(initial.map((s) => s.name)).toEqual(['Backlog', 'Todo', 'In progress', 'Review', 'Done', 'Cancelled']);
    const events = await pool.query('SELECT entity_id, action FROM audit_events WHERE tenant_id=$1 AND idempotency_key=$2', [tenantId, key]);
    expect(events.rows).toHaveLength(7);
    expect(new Set(events.rows.map((e) => e.entity_id)).size).toBe(7);
    const review = initial.find((s) => s.name === 'Review');
    if (!review) throw new Error('No Review');
    expect((await request('/api/v1/statuses/' + review.id, 'PATCH', { name: 'Peer review' })).status).toBe(200);
    expect(await (await request('/api/v1/statuses/' + review.id)).json()).toMatchObject({ data: { id: review.id, name: 'Peer review', category: 'started' } });
    expect((await request('/api/v1/projects/' + parsed.data.id + '/archive', 'POST', {})).status).toBe(200);
    expect((await request('/api/v1/projects/' + inbox.id + '/archive', 'POST', {})).status).toBe(409);
    expect((await request('/api/v1/projects/' + inbox.id, 'DELETE', {})).status).toBe(409);
  });
  it('concurrent moves into one gap converge to distinct ranks', async () => {
    const p = await project('ORDER');
    const a = await section(p.id, 'A'); const b = await section(p.id, 'B');
    const c = await section(p.id, 'C'); const d = await section(p.id, 'D');
    const responses = await Promise.all([c, d].map((s) => request('/api/v1/sections/' + s.id, 'PATCH', { before: a.id, after: b.id }, randomUUID())));
    expect(responses.map((r) => r.status)).toEqual([200, 200]);
    const parsed = envelopeSchema(pageSchema(sectionWireSchema)).parse(await (await request('/api/v1/sections?projectId=' + p.id)).json());
    if (!parsed.ok) throw new Error('No sections');
    expect(new Set(parsed.data.items.map((s) => s.rank)).size).toBe(4);
    for (const item of parsed.data.items.filter((s) => [c.id, d.id].includes(s.id))) expect(item.rank > a.rank && item.rank < b.rank).toBe(true);
  });
  it('database constraints protect the default, terminal categories, rank alphabet, collation and workspace ownership', async () => {
    const p = await project('RULE');
    const list = await statuses(p.id); const done = list.find((s) => s.category === 'completed'); const todo = list.find((s) => s.isDefault);
    if (!done || !todo) throw new Error('Missing status');
    expect((await request('/api/v1/statuses/' + done.id, 'DELETE', {})).status).toBe(409);
    await expect(pool.query('DELETE FROM statuses WHERE id=$1', [decodePublicId('sts', done.id)])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query('UPDATE statuses SET is_default=false WHERE id=$1', [decodePublicId('sts', todo.id)])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query("UPDATE statuses SET rank='bad!' WHERE id=$1", [decodePublicId('sts', done.id)])).rejects.toMatchObject({ code: '23514' });
    await expect(pool.query("UPDATE statuses SET tenant_id='other' WHERE id=$1", [decodePublicId('sts', done.id)])).rejects.toMatchObject({ code: '23503' });
    const collations = await pool.query("SELECT collation_name FROM information_schema.columns WHERE table_name IN ('statuses','sections') AND column_name='rank'");
    expect(collations.rows).toEqual([{ collation_name: 'C' }, { collation_name: 'C' }]);
    expect((await request('/api/v1/statuses/' + done.id, 'PATCH', { isDefault: true })).status).toBe(200);
    expect((await statuses(p.id)).filter((s) => s.isDefault).map((s) => s.id)).toEqual([done.id]);
  });
  it('dryRun and rejected audit writes leave entities, receipts and revision untouched', async () => {
    const snapshot = async () => (await pool.query('SELECT catalog_version, (SELECT count(*) FROM audit_events) AS events, (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM statuses) AS statuses, (SELECT count(*) FROM idempotency_records) AS receipts FROM tenants WHERE id=$1', [tenantId])).rows;
    const before = await snapshot();
    expect((await request('/api/v1/projects?dryRun=true', 'POST', { key: 'PRE', name: 'Preview' }, randomUUID())).status).toBe(200);
    expect(await snapshot()).toEqual(before);
    await pool.query("CREATE FUNCTION catalog_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'audit rejected'; END; $$");
    await pool.query('CREATE TRIGGER catalog_reject_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION catalog_reject_audit()');
    try {
      expect((await request('/api/v1/projects', 'POST', { key: 'FAIL', name: 'Fail' }, randomUUID())).status).toBe(500);
      expect(await snapshot()).toEqual(before);
    } finally { await pool.query('DROP TRIGGER catalog_reject_audit ON audit_events'); await pool.query('DROP FUNCTION catalog_reject_audit()'); }
  });
  it('soft delete permits key reuse while replay does not repeat the write', async () => {
    const p = await project('DELETE'); const key = randomUUID();
    expect((await request('/api/v1/projects/' + p.id, 'DELETE', {}, key)).status).toBe(200);
    expect((await request('/api/v1/projects/' + p.id)).status).toBe(404);
    expect((await request('/api/v1/projects/' + p.id, 'DELETE', {}, key)).headers.get('Idempotent-Replayed')).toBe('true');
    expect((await project('DELETE')).id).not.toBe(p.id);
    const row = (await pool.query('SELECT deleted_at FROM projects WHERE id=$1', [decodePublicId('prj', p.id)])).rows[0];
    expect(row.deleted_at).not.toBeNull();
  });
});

it('cookie mutations require the exact target Origin and reject missing, sibling and forged forwarded origins without writes', async () => {
  const response = await app.request(emailAuthRequest('http://localhost:46317', 'signUp', { email: `${randomUUID()}@example.test`, name: 'CSRF', password: 'catalog-test-password' }));
  const account = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await response.json());
  const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
  expect(cookie).not.toBe('');
  const workspace = await pool.query('SELECT slug FROM tenants WHERE id=$1', [`personal-${account.user.id}`]);
  const tenant = z.object({ slug: z.string() }).parse(workspace.rows[0]).slug;
  const target = 'http://localhost:46317';
  const create = await app.request(target + '/api/v1/projects', { method: 'POST', headers: { authorization: 'Bearer ' + account.token, 'x-tenant': tenant, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'CSRF', name: 'Protected' }) });
  const parsed = envelopeSchema(projectWireSchema).parse(await create.json());
  if (!parsed.ok) throw new Error('Missing project');
  const path = target + '/api/v1/projects/' + parsed.data.id + '/archive';
  const before = (await pool.query('SELECT catalog_version FROM tenants WHERE id=$1', [`personal-${account.user.id}`])).rows;
  for (const origin of [undefined, 'null', 'http://evil.localhost:46317', 'http://localhost:46381', 'https://localhost:46317']) {
    const denied = await app.request(path, { method: 'POST', headers: { cookie, 'x-tenant': tenant, 'x-forwarded-host': 'evil.localhost:46317', 'x-forwarded-proto': 'https', ...(origin === undefined ? {} : { origin }) } });
    expect(denied.status).toBe(403);
  }
  expect((await pool.query('SELECT catalog_version FROM tenants WHERE id=$1', [`personal-${account.user.id}`])).rows).toEqual(before);
  expect((await pool.query('SELECT archived_at FROM projects WHERE id=$1', [decodePublicId('prj', parsed.data.id)])).rows).toEqual([{ archived_at: null }]);
  expect((await app.request(path, { method: 'POST', headers: { cookie, 'x-tenant': tenant, origin: target } })).status).toBe(200);
  expect((await pool.query('SELECT archived_at FROM projects WHERE id=$1', [decodePublicId('prj', parsed.data.id)])).rows[0]?.archived_at).not.toBeNull();
});

it('status project ownership cannot change even when the destination set would remain valid', async () => {
  const source = await project('SOURCE');
  const destination = await project('DEST');
  const completed = (await statuses(source.id)).find((s) => s.category === 'completed');
  if (!completed) throw new Error('Missing completed status');
  await expect(pool.query('UPDATE statuses SET project_id=$1, rank=$2 WHERE id=$3', [decodePublicId('prj', destination.id), 'zzV', decodePublicId('sts', completed.id)])).rejects.toMatchObject({ code: '23514', constraint: 'statuses_project_immutable' });
  expect((await statuses(source.id)).some((s) => s.id === completed.id)).toBe(true);
  expect(await statuses(destination.id)).toHaveLength(6);
});

it('status and section deletes remove rows atomically while archives retain rows and replay adds no audit', async () => {
  const p = await project('HARD');
  const review = (await statuses(p.id)).find((s) => s.name === 'Review');
  if (!review) throw new Error('Missing Review');
  const s = await section(p.id, 'Delete me');
  for (const [collection, prefix, id] of [['statuses', 'sts', review.id], ['sections', 'sec', s.id]] as const) {
    const path = '/api/v1/' + collection + '/' + id;
    const archived = collection === 'statuses' ? await request(path, 'PATCH', { archived: true }) : await request(path + '/archive', 'POST', {});
    expect(archived.status).toBe(200);
    const persisted = collection === 'statuses' ? await pool.query('SELECT archived_at FROM statuses WHERE id=$1', [decodePublicId(prefix, id)]) : await pool.query('SELECT archived_at FROM sections WHERE id=$1', [decodePublicId(prefix, id)]);
    expect(persisted.rows).toHaveLength(1);
    expect(persisted.rows[0]?.archived_at).not.toBeNull();
    const key = randomUUID();
    expect((await request(path + '?dryRun=true', 'DELETE', {}, key)).status).toBe(200);
    expect((await request(path)).status).toBe(200);
    const removed = await request(path, 'DELETE', {}, key);
    expect(removed.status).toBe(200);
    const replay = await request(path, 'DELETE', {}, key);
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await replay.text()).toBe(await removed.text());
    const rows = collection === 'statuses' ? await pool.query('SELECT id FROM statuses WHERE id=$1', [decodePublicId(prefix, id)]) : await pool.query('SELECT id FROM sections WHERE id=$1', [decodePublicId(prefix, id)]);
    expect(rows.rows).toEqual([]);
    expect((await pool.query('SELECT action FROM audit_events WHERE tenant_id=$1 AND idempotency_key=$2', [tenantId, key])).rows).toEqual([{ action: `${collection === 'statuses' ? 'status' : 'section'}.delete` }]);
  }
});
