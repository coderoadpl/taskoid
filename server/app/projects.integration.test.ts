import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';
import { projectWireSchema, statusWireSchema, sectionWireSchema, envelopeSchema, pageSchema } from '@taskoid/contract';
import { decodePublicId, encodePublicId, fieldChangeSchema } from '@taskoid/domain';
import { buildApp } from './app.js';
import { createDeps, type AppDeps } from './composition.js';
import { parseEnv } from './env.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_catalog_itest';
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
let app: ReturnType<typeof buildApp>;
let headers: Record<string, string>;
let tenantId: string;
let catalog: AppDeps['catalog'];
const queries: { query: string; params: unknown[] }[] = [];
let legacyInbox: string;
const legacyProject = randomUUID();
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
  const db = drizzle(pool, { schema, logger: { logQuery: (query, params) => { queries.push({ query, params }); } } });
  const folder = mkdtempSync(join(tmpdir(), 'taskoid-catalog-migrations-'));
  try {
    cpSync('server/drizzle', folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json');
    const journal = z.object({ entries: z.array(z.object({ idx: z.number() }).passthrough()) }).passthrough().parse(JSON.parse(readFileSync(path, 'utf8')));
    writeFileSync(path, JSON.stringify({ ...journal, entries: journal.entries.filter((entry) => entry.idx <= 12) }));
    await migrate(db, { migrationsFolder: folder });
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES('catalog-legacy','catalog-legacy','Legacy',now())");
    legacyInbox = z.object({ id: z.uuid() }).parse((await pool.query("SELECT id FROM projects WHERE tenant_id='catalog-legacy' AND is_inbox")).rows[0]).id;
    await pool.query("INSERT INTO projects(id,tenant_id,key,name) VALUES($1,'catalog-legacy','OLD',$2)", [legacyProject, '😀'.repeat(61)]);
    await migrate(db, { migrationsFolder: 'server/drizzle' });
  } finally { rmSync(folder, { recursive: true, force: true }); }
  const parsed = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: 'http://localhost:46317', APP_BASE_DOMAIN: 'localhost', BETTER_AUTH_SECRET: 'catalog-integration-secret-at-least-32-characters', AUTH_RATE_LIMIT: 'off' });
  if (!parsed.success) throw new Error(parsed.error.message);
  const deps = createDeps({ ...parsed.data, APP_BASE_URL: 'http://localhost:46317' }, { db, email: { sendMail: async () => {} } });
  catalog = deps.catalog;
  app = buildApp(deps);
  const response = await app.request(emailAuthRequest('http://localhost:46317', 'signUp', { email: `${randomUUID()}@example.test`, name: 'Catalog', password: 'catalog-test-password' }));
  const account = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await response.json());
  tenantId = `personal-${account.user.id}`;
  await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1,'catalog-legacy',$2,'owner')", [randomUUID(), account.user.id]);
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
    const previous = envelopeSchema(z.union([statusWireSchema, sectionWireSchema])).parse(await archived.json());
    if (!previous.ok) throw new Error('Missing archived entity');
    const persisted = collection === 'statuses' ? await pool.query('SELECT archived_at, created_at, updated_at, version FROM statuses WHERE id=$1', [decodePublicId(prefix, id)]) : await pool.query('SELECT archived_at, created_at, updated_at, version FROM sections WHERE id=$1', [decodePublicId(prefix, id)]);
    expect(persisted.rows).toHaveLength(1);
    const stored = z.object({ archived_at: z.date(), created_at: z.date(), updated_at: z.date(), version: z.number().int() }).parse(persisted.rows[0]);
    expect(stored.version).toBeGreaterThan(1);
    const expectedBefore = { ...previous.data, deletedAt: null, createdAt: stored.created_at.toISOString(), updatedAt: stored.updated_at.toISOString(), version: stored.version };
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
    const events = z.array(z.object({ action: z.string(), changes: z.array(fieldChangeSchema) })).parse((await pool.query('SELECT action, changes FROM audit_events WHERE tenant_id=$1 AND idempotency_key=$2', [tenantId, key])).rows);
    expect(events).toEqual([{
      action: `${collection === 'statuses' ? 'status' : 'section'}.delete`,
      changes: expect.arrayContaining(Object.entries(expectedBefore).map(([field, before]) => ({ field, before, after: null }))),
    }]);
    expect(Object.fromEntries(events[0]?.changes.map(({ field, before }) => [field, before]) ?? [])).toEqual(expectedBefore);
  }
});

it('migration 0013 backfills the original Inbox and ordinary project with six ordered defaults', async () => {
  for (const id of [legacyInbox, legacyProject]) {
    const rows = await pool.query('SELECT project_id, name, category, is_default FROM statuses WHERE project_id=$1 ORDER BY rank COLLATE "C"', [id]);
    expect(rows.rows).toEqual([
      { project_id: id, name: 'Backlog', category: 'backlog', is_default: false },
      { project_id: id, name: 'Todo', category: 'unstarted', is_default: true },
      { project_id: id, name: 'In progress', category: 'started', is_default: false },
      { project_id: id, name: 'Review', category: 'started', is_default: false },
      { project_id: id, name: 'Done', category: 'completed', is_default: false },
      { project_id: id, name: 'Cancelled', category: 'cancelled', is_default: false },
    ]);
  }
  const response = await app.request('/api/v1/projects', { headers: { ...headers, 'x-tenant': 'catalog-legacy' } });
  expect(response.status).toBe(200);
  const parsed = envelopeSchema(pageSchema(projectWireSchema)).parse(await response.json());
  expect(parsed.ok && parsed.data.items.map((p) => [p.id, p.name])).toContainEqual([encodePublicId('prj', legacyProject), '😀'.repeat(61)]);
});

it('deleting a backfilled Review preserves its complete state without an earlier create audit', async () => {
  const projectId = encodePublicId('prj', legacyProject);
  const legacyHeaders = { ...headers, 'x-tenant': 'catalog-legacy' };
  const list = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await app.request('/api/v1/statuses?projectId=' + projectId, { headers: legacyHeaders })).json());
  if (!list.ok) throw new Error('Missing legacy statuses');
  const review = list.data.items.find((s) => s.name === 'Review');
  if (!review) throw new Error('Missing legacy Review');
  const persisted = await pool.query('SELECT created_at, updated_at, version FROM statuses WHERE id=$1', [decodePublicId('sts', review.id)]);
  const stored = z.object({ created_at: z.date(), updated_at: z.date(), version: z.number().int() }).parse(persisted.rows[0]);
  expect((await pool.query('SELECT id FROM audit_events WHERE tenant_id=$1 AND entity_id=$2', ['catalog-legacy', review.id])).rows).toEqual([]);
  const deleted = await app.request('/api/v1/statuses/' + review.id, { method: 'DELETE', headers: legacyHeaders, body: '{}' });
  expect(deleted.status).toBe(200);
  expect((await pool.query('SELECT id FROM statuses WHERE id=$1', [decodePublicId('sts', review.id)])).rows).toEqual([]);
  const events = z.array(z.object({ action: z.string(), changes: z.array(fieldChangeSchema) })).parse((await pool.query('SELECT action, changes FROM audit_events WHERE tenant_id=$1 AND entity_id=$2', ['catalog-legacy', review.id])).rows);
  expect(events).toHaveLength(1);
  expect(events[0]?.action).toBe('status.delete');
  expect(events[0]?.changes.every(({ after }) => after === null)).toBe(true);
  expect(Object.fromEntries(events[0]?.changes.map(({ field, before }) => [field, before]) ?? [])).toEqual({
    ...review, deletedAt: null, createdAt: stored.created_at.toISOString(), updatedAt: stored.updated_at.toISOString(), version: stored.version,
  });
});

it('catalog reads use bounded SQL pages and ignore removed projects and unrelated invalid rows', async () => {
  const p = await project('READ');
  const review = (await statuses(p.id)).find((s) => s.name === 'Review');
  if (!review) throw new Error('Missing Review');
  const s = await section(p.id, 'Read section');
  const uuid = decodePublicId('prj', p.id);
  if (!uuid) throw new Error('Invalid fixture id');
  queries.length = 0;
  expect(await catalog.findProject(tenantId, uuid)).toMatchObject({ id: uuid });
  expect(await catalog.findProject('other', uuid)).toBeNull();
  expect(await catalog.findChild('other', 'status', decodePublicId('sts', review.id) ?? '')).toBeNull();
  expect(await catalog.listProjects(tenantId, { after: null, limit: 1, includeArchived: false })).toHaveLength(2);
  expect(await catalog.listChildren(tenantId, 'status', uuid, { after: null, limit: 1, includeArchived: false })).toHaveLength(2);
  expect(await catalog.listChildren(tenantId, 'section', uuid, { after: null, limit: 1, includeArchived: true })).toHaveLength(1);
  expect(queries).toHaveLength(6);
  for (const { query, params } of queries) {
    expect(query).not.toContain('jsonb_agg');
    expect(query).toMatch(/"tenant_id" = /);
    expect(query).toMatch(/"deleted_at" is null/);
    expect(query).toMatch(/limit \$/);
    expect([1, 2]).toContain(params.at(-1));
  }
  for (const { query } of queries.slice(3)) expect(query).toMatch(/order by/);
  const page = await request('/api/v1/statuses?projectId=' + p.id + '&limit=1');
  const parsed = envelopeSchema(pageSchema(statusWireSchema)).parse(await page.json());
  if (!parsed.ok || !parsed.data.nextCursor) throw new Error('Missing cursor');
  const next = await request('/api/v1/statuses?projectId=' + p.id + '&limit=1&cursor=' + parsed.data.nextCursor);
  const second = envelopeSchema(pageSchema(statusWireSchema)).parse(await next.json());
  expect(second.ok && second.data.items[0]?.name).toBe('Todo');
  await request('/api/v1/projects/' + p.id, 'DELETE', {});
  await pool.query("UPDATE projects SET icon='' WHERE id=$1", [uuid]);
  expect(await catalog.findProject(tenantId, uuid)).toBeNull();
  expect(await catalog.findChild(tenantId, 'status', decodePublicId('sts', review.id) ?? '')).toBeNull();
  expect(await catalog.findChild(tenantId, 'section', decodePublicId('sec', s.id) ?? '')).toBeNull();
  expect(await catalog.listChildren(tenantId, 'status', uuid, { after: null, limit: 1, includeArchived: true })).toEqual([]);
  expect((await request('/api/v1/projects?limit=1')).status).toBe(200);
  expect((await project('SAFE')).key).toBe('SAFE');
});

it('legacy whitespace icons survive reads and unrelated catalog writes without silent changes', async () => {
  const p = await project('ICON');
  const review = (await statuses(p.id)).find((s) => s.name === 'Review');
  if (!review) throw new Error('Missing Review');
  for (const icon of [' ', ' star ']) {
    await pool.query('UPDATE projects SET icon=$1 WHERE id=$2', [icon, decodePublicId('prj', p.id)]);
    const read = await request('/api/v1/projects/' + p.id);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ data: { icon } });
    const list = envelopeSchema(pageSchema(projectWireSchema)).parse(await (await request('/api/v1/projects')).json());
    expect(list.ok && list.data.items.find((item) => item.id === p.id)?.icon).toBe(icon);
    const key = randomUUID();
    const updated = await request('/api/v1/projects/' + p.id, 'PATCH', { name: 'Renamed icon project' }, key);
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ data: { icon } });
    expect((await request('/api/v1/statuses/' + review.id, 'PATCH', { color: 'blue' })).status).toBe(200);
    expect((await pool.query('SELECT icon FROM projects WHERE id=$1', [decodePublicId('prj', p.id)])).rows).toEqual([{ icon }]);
    const events = z.array(z.object({ changes: z.array(fieldChangeSchema) })).parse((await pool.query('SELECT changes FROM audit_events WHERE tenant_id=$1 AND idempotency_key=$2', [tenantId, key])).rows);
    expect(events).toHaveLength(1);
    expect(events[0]?.changes.map(({ field }) => field)).not.toContain('icon');
    const explicit = await request('/api/v1/projects/' + p.id, 'PATCH', { icon });
    expect(explicit.status).toBe(200);
    expect(await explicit.json()).toMatchObject({ data: { icon } });
  }
});

it('unpersistable catalog text is rejected identically in preview and apply without database effects', async () => {
  const p = await project('TEXT');
  const review = (await statuses(p.id)).find((s) => s.name === 'Review');
  if (!review) throw new Error('Missing Review');
  const s = await section(p.id, 'Text');
  const snapshot = async () => (await pool.query('SELECT catalog_version, (SELECT count(*) FROM audit_events) AS events, (SELECT count(*) FROM idempotency_records) AS receipts FROM tenants WHERE id=$1', [tenantId])).rows;
  const before = await snapshot();
  for (const text of ['\u0000', '\uD800', '\uDC00']) {
    for (const dryRun of ['', '?dryRun=true']) {
      for (const [path, input] of [
        ['/api/v1/projects/' + p.id, { description: text }], ['/api/v1/projects/' + p.id, { name: text }], ['/api/v1/projects/' + p.id, { icon: text }],
        ['/api/v1/statuses/' + review.id, { name: text }], ['/api/v1/sections/' + s.id, { name: text }],
      ] as const) expect((await request(path + dryRun, 'PATCH', input, randomUUID())).status).toBe(400);
    }
  }
  expect(await snapshot()).toEqual(before);
  expect((await request('/api/v1/projects/' + p.id, 'PATCH', { name: '😀'.repeat(120) })).status).toBe(200);
  expect((await request('/api/v1/statuses/' + review.id, 'PATCH', { name: '😀'.repeat(40) })).status).toBe(200);
  expect((await request('/api/v1/sections/' + s.id, 'PATCH', { name: '😀'.repeat(120) })).status).toBe(200);
});

it('project cursor pagination uses the same millisecond key for migrated rows and SQL comparisons', async () => {
  await pool.query("UPDATE projects SET created_at='2026-01-01T00:00:00.123456Z' WHERE tenant_id='catalog-legacy'");
  const first = await catalog.listProjects('catalog-legacy', { after: null, limit: 1, includeArchived: false });
  const item = first[0];
  if (!item) throw new Error('Missing first project');
  const second = await catalog.listProjects('catalog-legacy', { after: { createdAt: item.createdAt, id: item.id }, limit: 1, includeArchived: false });
  expect(second).toHaveLength(1);
  expect(second[0]?.id).not.toBe(item.id);
  const last = second[0];
  if (!last) throw new Error('Missing second project');
  expect(await catalog.listProjects('catalog-legacy', { after: { createdAt: last.createdAt, id: last.id }, limit: 1, includeArchived: false })).toEqual([]);
});
