import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
import { decodePublicId, encodePublicId } from '@taskoid/domain';
import { envelopeSchema, taskCreateOutputSchema, tasksListOutputSchema, labelWireSchema, projectWireSchema, statusWireSchema, sectionWireSchema, pageSchema } from '@taskoid/contract';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createTenantRepository, createTenantAccessReader, createTenantDomainRepository } from '#adapters/db/repositories.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import * as schema from '#adapters/db/schema.js';
import { run, tsxBin } from '../../scripts/smoke-cli.js';
import { baseDeps } from './testing.js';
import { buildApp } from './app.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_tasks_itest';
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const deps = baseDeps();
deps.ids = createUuidV7Generator();
deps.catalog = createProjectCatalog(db); deps.tasks = createTaskRepository(db); deps.workspaces = createWorkspaceRepository(db);
deps.tenants = createTenantRepository(db); deps.tenantAccess = createTenantAccessReader(db); deps.tenantDomains = createTenantDomainRepository(db);
deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, sessionId: 'test-session' }) };
const app = buildApp(deps);
const tenantId = 'task-tests';
const headers = { 'x-tenant': tenantId, 'content-type': 'application/json' };
const request = (path: string, method = 'GET', body?: unknown) => app.request(path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const task = async (input: unknown) => {
  const response = await request('/api/v1/tasks', 'POST', input);
  const parsed = envelopeSchema(taskCreateOutputSchema).parse(await response.json());
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.data.task;
};
const label = async (name: string) => {
  const response = await request('/api/v1/labels', 'POST', { name });
  const parsed = envelopeSchema(labelWireSchema).parse(await response.json());
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.data;
};
const taskList = async (query = '') => {
  const parsed = envelopeSchema(tasksListOutputSchema).parse(await (await request('/api/v1/tasks' + query)).json());
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.data;
};
const legacyIds = [randomUUID(), randomUUID(), randomUUID()];
beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_tasks_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_tasks_itest');
  const folder = mkdtempSync(join(tmpdir(), 'taskoid-task-migrations-'));
  try {
    cpSync('server/drizzle', folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json');
    const journal = z.object({ entries: z.array(z.object({ idx: z.number() }).passthrough()) }).passthrough().parse(JSON.parse(readFileSync(path, 'utf8')));
    writeFileSync(path, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx < 17) }));
    await migrate(db, { migrationsFolder: folder });
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES('task-legacy','task-legacy','Legacy',now())");
    for (let i = 2; i >= 0; i--) await pool.query('INSERT INTO tasks(id,tenant_id,title,created_by,created_at) VALUES($1,\'task-legacy\',$2,\'legacy-user\',$3)', [legacyIds[i], `Legacy ${i}`, `2026-01-0${i + 1}T10:00:00Z`]);
    await migrate(db, { migrationsFolder: 'server/drizzle' });
  } finally { rmSync(folder, { recursive: true, force: true }); }
}, 30_000);
beforeEach(async () => {
  await pool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
  await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Task tests',now())", [tenantId]);
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES('019b0000-0000-7000-8000-000000000001',$1,'human','Writer','writer')", [tenantId]);
  await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('task-grant',$1,'writer','owner')", [tenantId]);
});
afterAll(async () => { await pool.end(); await admin.query('DROP DATABASE IF EXISTS taskoid_tasks_itest'); await admin.end(); });

describe('US-011 and US-015 persistence', () => {
  it('backfills M0 tasks into Inbox in created_at order without replacing existing columns', async () => {
    const rows = await pool.query("SELECT t.id,t.title,t.created_by,t.ref,t.status_category,t.version,p.is_inbox,s.is_default FROM tasks t JOIN projects p ON p.id=t.project_id JOIN statuses s ON s.id=t.status_id WHERE t.tenant_id='task-legacy' ORDER BY t.created_at");
    expect(rows.rows).toEqual(legacyIds.map((id, i) => ({ id, title: `Legacy ${i}`, created_by: 'legacy-user', ref: `INB-${i + 1}`, status_category: 'unstarted', version: 1, is_inbox: true, is_default: true })));
    expect((await pool.query("SELECT next_ref_number FROM projects WHERE tenant_id='task-legacy' AND is_inbox")).rows).toEqual([{ next_ref_number: 4 }]);
  });
  it('decodes actual POST and GET responses with the frozen previous v1 client schema', async () => {
    const oldTask = z.object({ id: z.string().regex(/^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), tenantId: z.string(), title: z.string(), createdBy: z.string(), createdAt: z.iso.datetime() });
    const post = envelopeSchema(z.object({ task: oldTask })).parse(await (await request('/api/v1/tasks', 'POST', { title: 'Old client' })).json());
    expect(post).toMatchObject({ ok: true, data: { task: { tenantId, createdBy: 'writer' } } });
    const get = envelopeSchema(pageSchema(oldTask)).parse(await (await request('/api/v1/tasks')).json());
    if (!post.ok || !get.ok) throw new Error('Legacy client decode failed');
    expect(get.data.items).toEqual([post.data.task]);
  });
  it('title-only create lands in Inbox with default status and ref INB-1', async () => {
    const value = await task({ title: 'Pierwsze zadanie' });
    expect(value).toMatchObject({ ref: 'INB-1', title: 'Pierwsze zadanie', priority: 4, statusCategory: 'unstarted', version: 1 });
    expect(value.id).toMatch(/^tsk_/); expect(value.workspaceId).toMatch(/^wsp_/);
    const byRef = await request('/api/v1/tasks/inb-1');
    expect(await byRef.json()).toMatchObject({ ok: true, data: { task: value } });
    expect((await pool.query('SELECT p.is_inbox,s.is_default FROM tasks t JOIN projects p ON p.id=t.project_id JOIN statuses s ON s.id=t.status_id WHERE t.id=$1', [decodePublicId('tsk', value.id)])).rows).toEqual([{ is_inbox: true, is_default: true }]);
  });
  it('persists every create field and permits terminal status only with explicit allowTerminal', async () => {
    const first = await task({ title: 'Lookup defaults' });
    const statuses = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await request('/api/v1/statuses?projectId=' + first.projectId)).json());
    if (!statuses.ok) throw new Error('Statuses failed');
    const done = statuses.data.items.find((s) => s.category === 'completed');
    if (!done) throw new Error('No completed status');
    const section = envelopeSchema(sectionWireSchema).parse(await (await request('/api/v1/sections', 'POST', { projectId: first.projectId, name: 'Section' })).json());
    if (!section.ok) throw new Error('Section failed');
    const l = await label('Fields');
    const input = { title: '<b>Plain text</b>', projectId: first.projectId, statusId: done.id, sectionId: section.data.id, description: '# Markdown', priority: 1,
      labelIds: [l.id], due: { kind: 'date', date: '2026-03-29' }, deadline: { kind: 'instant', at: '2026-03-29T12:00:00Z', tz: 'Europe/Warsaw' },
      start: { kind: 'date', date: '2026-03-28' }, durationMinutes: 100000, estimate: 2.5, blocked: true, blockedReason: 'Waiting',
      assigneeActorId: first.createdByActorId, externalRefs: [{ source: 'fields', id: 'one', url: 'https://example.test/one' }],
    };
    expect((await request('/api/v1/tasks', 'POST', input)).status).toBe(400);
    const created = await task({ ...input, allowTerminal: true });
    expect(created).toMatchObject({ ...input, statusCategory: 'completed', completedAt: expect.any(String), cancelledAt: null, version: 1, createdByActorId: first.createdByActorId, updatedByActorId: first.createdByActorId });
    const read = envelopeSchema(taskCreateOutputSchema).parse(await (await request('/api/v1/tasks/' + created.id)).json());
    expect(read).toMatchObject({ ok: true, data: { task: created } });
    const rows = await pool.query('SELECT description,priority,due,deadline,start,duration_minutes,estimate,blocked,blocked_reason,external_refs FROM tasks WHERE id=$1', [decodePublicId('tsk', created.id)]);
    expect(rows.rows).toEqual([{ description: input.description, priority: input.priority, due: input.due, deadline: input.deadline, start: input.start, duration_minutes: input.durationMinutes, estimate: input.estimate, blocked: input.blocked, blocked_reason: input.blockedReason, external_refs: input.externalRefs }]);
  });
  it('project key changes update live refs atomically and preserve the next number', async () => {
    const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'OLD', name: 'Old' })).json());
    if (!project.ok) throw new Error('Project failed');
    const created = await task({ title: 'Stable id', projectId: project.data.id });
    expect((await request('/api/v1/projects/' + project.data.id, 'PATCH', { key: 'NEW' })).status).toBe(200);
    expect((await request('/api/v1/tasks/OLD-1')).status).toBe(404);
    expect(await (await request('/api/v1/tasks/NEW-1')).json()).toMatchObject({ data: { task: { id: created.id, ref: 'NEW-1', version: 2 } } });
    expect((await task({ title: 'Next', projectId: project.data.id })).ref).toBe('NEW-2');
    expect((await request('/api/v1/projects/' + project.data.id, 'DELETE', {})).status).toBe(200);
    const reserved = await request('/api/v1/projects', 'POST', { key: 'NEW', name: 'Collision' });
    expect(reserved.status).toBe(409);
  });
  it('concurrent creates allocate distinct consecutive project refs and ranks', async () => {
    const values = await Promise.all(Array.from({ length: 12 }, (_, i) => task({ title: `Concurrent ${i}` })));
    expect(values.map((t) => Number(t.ref.split('-')[1])).sort((a, b) => a - b)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(new Set(values.map((t) => t.rank)).size).toBe(12);
    expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action=\'task.create\'', [tenantId])).rows).toEqual([{ n: 12 }]);
  });
  it('concurrent identical externalRef upserts create exactly one task without Idempotency-Key', async () => {
    const values = await Promise.all(Array.from({ length: 12 }, () => task({ title: 'Imported', externalRefs: [{ source: 'source', id: 'original' }] })));
    expect(new Set(values.map((t) => t.id)).size).toBe(1);
    expect((await taskList()).items).toHaveLength(1);
    expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action=\'task.create\'', [tenantId])).rows).toEqual([{ n: 1 }]);
    const response = await request('/api/v1/tasks', 'POST', { title: 'Changed title is not a patch', externalRefs: [{ source: 'source', id: 'original' }] });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { task: { title: 'Imported' } } });
  });
  it('date-only due round-trips without timezone shift', async () => {
    const priorTZ = process.env['TZ'];
    process.env['TZ'] = 'Pacific/Kiritimati';
    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    const home = mkdtempSync(join(tmpdir(), 'taskoid-cli-date-'));
    try {
      if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No listening port');
      const env = { XDG_CONFIG_HOME: home, TASKOID_API_URL: `http://localhost:${address.port}`, TASKOID_TENANT: tenantId, TZ: 'Pacific/Honolulu' };
      const added = await run(tsxBin, ['packages/cli/src/main.ts', 'task', 'add', 'Calendar', '--due', '2026-03-29', '--json'], env);
      expect(added.code, added.stderr + added.stdout).toBe(0);
      const parsed = envelopeSchema(taskCreateOutputSchema).parse(JSON.parse(added.stdout));
      if (!parsed.ok) throw new Error('CLI create failed');
      const due = { kind: 'date', date: '2026-03-29' };
      expect(parsed.data.task.due).toEqual(due);
      const shown = await run(tsxBin, ['packages/cli/src/main.ts', 'task', 'show', parsed.data.task.ref, '--json'], env);
      expect(shown.code, shown.stderr + shown.stdout).toBe(0);
      expect(JSON.parse(shown.stdout)).toMatchObject({ data: { task: { due } } });
      expect((await pool.query('SELECT due, jsonb_typeof(due->\'date\') AS type FROM tasks WHERE id=$1', [decodePublicId('tsk', parsed.data.task.id)])).rows).toEqual([{ due, type: 'string' }]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      rmSync(home, { recursive: true, force: true });
      if (priorTZ === undefined) delete process.env['TZ']; else process.env['TZ'] = priorTZ;
    }
  }, 20_000);
  it('label rename is reflected in task reads and delete detaches all tasks with one audit each', async () => {
    const value = await label('Before');
    const created = await task({ title: 'Labelled', labelIds: [value.id] });
    await task({ title: 'Also labelled', labelIds: [value.id] });
    expect((await request('/api/v1/labels/' + value.id, 'PATCH', { name: 'After' })).status).toBe(200);
    expect(await (await request('/api/v1/labels/' + value.id)).json()).toMatchObject({ data: { name: 'After' } });
    expect(await (await request('/api/v1/tasks/' + created.id)).json()).toMatchObject({ data: { task: { labelIds: [value.id] }, labels: [{ id: value.id, name: 'After' }] } });
    const before = z.object({ n: z.number() }).parse((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows[0]).n;
    expect((await request('/api/v1/labels/' + value.id, 'DELETE', {})).status).toBe(200);
    expect((await taskList()).items.map((t) => t.labelIds)).toEqual([[], []]);
    expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: before + 3 }]);
    expect((await pool.query('SELECT deleted_at IS NOT NULL AS deleted FROM labels WHERE id=$1', [decodePublicId('lbl', value.id)])).rows).toEqual([{ deleted: true }]);
    expect((await request('/api/v1/labels/' + value.id)).status).toBe(404);
  });
  it('status delete with tasks requires replacement and atomically recomputes category with per-task audit', async () => {
    const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'WORK', name: 'Work' })).json());
    if (!project.ok) throw new Error('Project failed');
    const statuses = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await request('/api/v1/statuses?projectId=' + project.data.id)).json());
    if (!statuses.ok) throw new Error('Statuses failed');
    const old = statuses.data.items.find((s) => s.name === 'Review'), replacement = statuses.data.items.find((s) => s.category === 'completed');
    if (!old || !replacement) throw new Error('Missing status');
    const first = await task({ title: 'One', projectId: project.data.id, statusId: old.id });
    await task({ title: 'Two', projectId: project.data.id, statusId: old.id });
    expect((await request('/api/v1/statuses/' + old.id, 'DELETE', {})).status).toBe(409);
    expect((await request('/api/v1/statuses/' + old.id, 'DELETE', { replacementStatusId: replacement.id })).status).toBe(200);
    expect((await taskList('?statusId=' + replacement.id)).items).toHaveLength(2);
    expect(await (await request('/api/v1/tasks/' + first.id)).json()).toMatchObject({ data: { task: { statusCategory: 'completed', statusId: replacement.id, version: 2, completedAt: expect.any(String) } } });
    expect((await pool.query("SELECT entity_type, count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action IN ('task.update','status.delete') GROUP BY entity_type ORDER BY entity_type", [tenantId])).rows).toEqual([{ entity_type: 'status', n: 1 }, { entity_type: 'task', n: 2 }]);
  });
  it('filters cursor pages, excludes descriptions and rejects unknown writable fields', async () => {
    const value = await label('Filter');
    const first = await task({ title: 'First', description: '# Full description', labelIds: [value.id] });
    await task({ title: 'Second' });
    const filtered = await taskList('?labelId=' + value.id + '&projectId=' + first.projectId + '&statusId=' + first.statusId);
    expect(filtered.items.map((t) => t.id)).toEqual([first.id]);
    expect(filtered.items[0]).not.toHaveProperty('description');
    expect(await (await request('/api/v1/tasks/' + first.id)).json()).toMatchObject({ data: { task: { description: '# Full description' } } });
    const one = await taskList('?limit=1');
    expect(one.nextCursor).not.toBeNull();
    expect((await taskList('?limit=1&cursor=' + one.nextCursor)).nextCursor).toBeNull();
    const invalid = await request('/api/v1/tasks', 'POST', { title: 'Bad', statusCategory: 'completed', version: 99 });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ details: { unknownFields: ['statusCategory', 'version'] } });
  });
  it('rejects another workspace label actor section and status as not found', async () => {
    const foreign = await pool.query("SELECT p.id AS project_id,s.id AS status_id,a.id AS actor_id FROM projects p JOIN statuses s ON s.project_id=p.id JOIN actors a ON a.tenant_id=p.tenant_id WHERE p.tenant_id='task-legacy' LIMIT 1");
    const ids = z.object({ project_id: z.uuid(), status_id: z.uuid(), actor_id: z.uuid() }).parse(foreign.rows[0]);
    const otherLabel = randomUUID(), otherSection = randomUUID();
    await pool.query("INSERT INTO labels(id,tenant_id,workspace_id,name,color,rank,created_at,updated_at) SELECT $1,id,public_id,'Other','gray','V0V',now(),now() FROM tenants WHERE id='task-legacy'", [otherLabel]);
    await pool.query("INSERT INTO sections(id,tenant_id,project_id,name,rank) VALUES($1,'task-legacy',$2,'Other','V0V')", [otherSection, ids.project_id]);
    for (const input of [ { labelIds: [encodePublicId('lbl', otherLabel)] }, { assigneeActorId: encodePublicId('act', ids.actor_id) }, { sectionId: encodePublicId('sec', otherSection) }, { statusId: encodePublicId('sts', ids.status_id) } ]) {
      const response = await request('/api/v1/tasks', 'POST', { title: 'Foreign', ...input });
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ code: 'not_found' });
    }
  });
  it('rolls back label detachment and status replacement when an audit insert fails', async () => {
    const value = await label('Atomic');
    const created = await task({ title: 'Atomic', labelIds: [value.id] });
    const snapshot = await deps.catalog.snapshot(tenantId);
    const replacement = snapshot.statuses.find((status) => status.category === 'backlog');
    if (!replacement) throw new Error('Missing replacement');
    await db.execute(sql`CREATE FUNCTION taskoid_test_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit failure'; END; $$`);
    await db.execute(sql`CREATE TRIGGER taskoid_test_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION taskoid_test_audit_failure()`);
    try {
      expect((await request('/api/v1/labels/' + value.id, 'DELETE', {})).status).toBe(500);
      expect(await (await request('/api/v1/tasks/' + created.id)).json()).toMatchObject({ data: { task: { labelIds: [value.id], version: 1 } } });
      expect((await request('/api/v1/labels/' + value.id)).status).toBe(200);
      expect((await request('/api/v1/statuses/' + created.statusId, 'DELETE', { replacementStatusId: encodePublicId('sts', replacement.id) })).status).toBe(500);
      expect(await (await request('/api/v1/tasks/' + created.id)).json()).toMatchObject({ data: { task: { statusId: created.statusId, statusCategory: created.statusCategory, version: 1 } } });
      expect((await request('/api/v1/statuses/' + created.statusId)).status).toBe(200);
    } finally { await db.execute(sql`DROP TRIGGER taskoid_test_audit_failure ON audit_events; DROP FUNCTION taskoid_test_audit_failure()`); }
  });
});
