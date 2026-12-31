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
import { beforeAll, beforeEach, afterAll, describe, expect, it, vi } from 'vitest';
import { decodePublicId, encodePublicId } from '@taskoid/domain';
import { envelopeSchema, taskCreateOutputSchema, tasksListOutputSchema, labelWireSchema, projectListItemWireSchema, projectWireSchema, statusWireSchema, sectionWireSchema, pageSchema } from '@taskoid/contract';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createTenantRepository, createTenantAccessReader, createTenantDomainRepository } from '#adapters/db/repositories.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import * as schema from '#adapters/db/schema.js';
import { buildCliBundle } from '../../scripts/cli-binary.js';
import { run } from '../../scripts/smoke-cli.js';
import { baseDeps } from './testing.js';
import { buildApp } from './app.js';

import { testDatabase } from '../../scripts/test-database.js';

const itest = testDatabase('taskoid_tasks_itest');
const url = new URL(itest.url);
const pool = itest.guard(new pg.Pool({ connectionString: url.toString() }));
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
let cliBundleDir = '';
let cliBundle = '';
beforeAll(async () => {
  await itest.create();
  cliBundleDir = mkdtempSync(join(tmpdir(), 'taskoid-tasks-cli-'));
  cliBundle = await buildCliBundle(join(cliBundleDir, 'taskoid.cjs'));
  const folder = mkdtempSync(join(tmpdir(), 'taskoid-task-migrations-'));
  try {
    cpSync('server/drizzle', folder, { recursive: true });
    const path = join(folder, 'meta/_journal.json');
    const journal = z.object({ entries: z.array(z.object({ idx: z.number() }).passthrough()) }).passthrough().parse(JSON.parse(readFileSync(path, 'utf8')));
    writeFileSync(path, JSON.stringify({ ...journal, entries: journal.entries.filter((e) => e.idx < 17) }));
    await migrate(db, { migrationsFolder: folder });
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES('task-legacy','task-legacy','Legacy',now())");
    for (let i = 2; i >= 0; i--) await pool.query('INSERT INTO tasks(id,tenant_id,title,created_by,created_at) VALUES($1,\'task-legacy\',$2,\'legacy-user\',$3)', [legacyIds[i], `Legacy ${i}`, `2026-01-0${i + 1}T10:00:00Z`]);
    for (const category of ['completed', 'cancelled']) {
      const tenant = 'legacy-' + category;
      await pool.query('INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,$1,now())', [tenant]);
      await pool.query('UPDATE statuses SET is_default=(category=$2) WHERE tenant_id=$1', [tenant, category]);
      await pool.query("INSERT INTO tasks(id,tenant_id,title,created_by,created_at) VALUES($1,$2,'Legacy terminal','legacy-user','2026-01-01T10:00:00Z')", [randomUUID(), tenant]);
    }
    await migrate(db, { migrationsFolder: 'server/drizzle' });
  } finally { rmSync(folder, { recursive: true, force: true }); }
});
beforeEach(async () => {
  await pool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
  await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Task tests','2026-01-01T00:00:00.000Z')", [tenantId]);
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES('019b0000-0000-7000-8000-000000000001',$1,'human','Writer','writer')", [tenantId]);
  await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('task-grant',$1,'writer','owner')", [tenantId]);
});
afterAll(async () => {
  try {
    await pool.end();
  } finally {
    if (cliBundleDir !== '') rmSync(cliBundleDir, { recursive: true, force: true });
    await itest.drop();
  }
});

describe('US-011 and US-015 persistence', () => {
  it('backfills M0 tasks into Inbox in created_at order without replacing existing columns', async () => {
    const rows = await pool.query("SELECT t.id,t.title,t.created_by,t.ref,t.status_category,t.version,p.is_inbox,s.is_default FROM tasks t JOIN projects p ON p.id=t.project_id JOIN statuses s ON s.id=t.status_id WHERE t.tenant_id='task-legacy' ORDER BY t.created_at");
    expect(rows.rows).toEqual(legacyIds.map((id, i) => ({ id, title: `Legacy ${i}`, created_by: 'legacy-user', ref: `INB-${i + 1}`, status_category: 'unstarted', version: 1, is_inbox: true, is_default: true })));
    expect((await pool.query("SELECT next_ref_number FROM projects WHERE tenant_id='task-legacy' AND is_inbox")).rows).toEqual([{ next_ref_number: 4 }]);
  });
  it('decodes actual POST and GET responses with the frozen previous v1 client schema', async () => {
    const oldTask = z.object({ id: z.string().regex(/^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), tenantId: z.string(), title: z.string().min(1).max(500), createdBy: z.string(), createdAt: z.string().datetime() });
    const post = envelopeSchema(z.object({ task: oldTask })).parse(await (await request('/api/v1/tasks', 'POST', { title: '😀'.repeat(250) })).json());
    expect(post).toMatchObject({ ok: true, data: { task: { tenantId, createdBy: 'writer' } } });
    const get = envelopeSchema(pageSchema(oldTask)).parse(await (await request('/api/v1/tasks')).json());
    if (!post.ok || !get.ok) throw new Error('Legacy client decode failed');
    expect(get.data.items).toEqual([post.data.task]);
    expect(post.data.task.title).toBe('😀'.repeat(250));
    expect((await request('/api/v1/tasks', 'POST', { title: '😀'.repeat(251) })).status).toBe(400);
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
  it('aggregates only live open tasks for each project and only when requested', async () => {
    const open = await task({ title: 'Open in Inbox' });
    const deleted = await task({ title: 'Deleted from Inbox' });
    expect((await request('/api/v1/tasks/' + deleted.id, 'DELETE', {})).status).toBe(200);
    const list = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await request('/api/v1/statuses?projectId=' + open.projectId)).json());
    if (!list.ok) throw new Error('Expected statuses');
    for (const category of ['completed', 'cancelled'] as const) {
      const status = list.data.items.find((candidate) => candidate.category === category);
      if (!status) throw new Error('Missing terminal status');
      await task({ title: category, statusId: status.id, allowTerminal: true });
    }
    const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'WEB', name: 'Website' })).json());
    if (!project.ok) throw new Error('Expected project');
    const listProjects = async (search = '') => {
      const result = envelopeSchema(pageSchema(projectListItemWireSchema)).parse(await (await request('/api/v1/projects' + search)).json());
      if (!result.ok) throw new Error('Expected projects');
      return result.data;
    };
    expect((await listProjects()).items.every((item) => !Object.hasOwn(item, 'openTaskCount'))).toBe(true);
    const first = await listProjects('?includeOpenTaskCount=true&limit=1');
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = await listProjects('?includeOpenTaskCount=true&cursor=' + first.nextCursor);
    expect([...first.items, ...second.items].map(({ id, openTaskCount }) => [id, openTaskCount])).toEqual(
      expect.arrayContaining([[open.projectId, 1], [project.data.id, 0]]),
    );
    expect(second.items).toHaveLength(1);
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
  it('resumes quick wins after a lost response and retries a rejected partial batch after repair', async () => {
    const home = mkdtempSync(join(tmpdir(), 'taskoid-cli-quick-wins-'));
    const file = join(home, 'quick-wins.json');
    const bucketLabels = ['QW_ALPHA', 'QW_BETA', 'QW_GAMMA', 'QW_DELTA'];
    const payload = (id: string, labelName: string) => ({ mode: 'partial', ops: [{
      clientItemId: id, op: 'create', input: { title: id, projectId: 'QWIN', labelIds: [labelName] },
    }] });
    const input = {
      projects: [{ key: 'QWIN', name: 'Quick wins' }], labels: bucketLabels.map((name) => ({ name })), bucketLabels,
      taskoidPayload: [payload('first', 'QW_ALPHA'), payload('second', 'QW_BETA')],
    };
    const writes: string[] = [];
    let loseResponse = true;
    const server = serve({ hostname: '127.0.0.1', port: 0, fetch: async (req) => {
      const path = new URL(req.url).pathname;
      if (req.method !== 'GET') writes.push(path);
      const response = await app.fetch(req);
      if (loseResponse && path === '/api/v1/tasks/bulk' && response.ok) {
        await response.arrayBuffer();
        loseResponse = false;
        return new Response('Reply lost', { status: 503 });
      }
      return response;
    } });
    try {
      if (!server.listening) await new Promise<void>((resolve) => server.once('listening', resolve));
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('No listening port');
      const env = { HOME: home, TASKOID_ORIGIN: `http://127.0.0.1:${address.port}`, TASKOID_WORKSPACE: tenantId, TASKOID_API_URL: undefined, TASKOID_TENANT: undefined };
      const invoke = async (exit: number, ...args: string[]) => {
        const result = await run(process.execPath, [cliBundle, '--json', 'import', 'quick-wins', file, ...args], env, home, 60_000);
        expect(result.code, result.stderr + result.stdout).toBe(exit);
        return z.record(z.string(), z.unknown()).parse(JSON.parse(result.stdout));
      };
      writeFileSync(file, JSON.stringify(input));
      expect(await invoke(0)).toMatchObject({ ok: true, data: { dryRun: true, totals: { create: 2, created: 0 } } });
      expect(writes).toEqual([]);
      expect(await invoke(8, '--apply')).toMatchObject({ ok: false, code: 'unavailable', retryable: true });
      expect(loseResponse).toBe(false);
      expect((await taskList()).items.map((item) => item.title)).toEqual(['first']);
      expect(await invoke(0, '--apply')).toMatchObject({ ok: true, data: { totals: { created: 1, recovered: 1 } } });
      expect(writes.filter((path) => path === '/api/v1/tasks/bulk')).toHaveLength(2);
      writes.length = 0;
      expect(await invoke(0, '--apply')).toMatchObject({ ok: true, data: { totals: { alreadyThere: 2, created: 0 } } });
      expect(writes).toEqual([]);
      expect((await taskList()).items.map((item) => item.title).sort()).toEqual(['first', 'second']);

      const externalRefs = [{ source: 'other', id: 'existing' }];
      const owner = await task({ title: 'Unrelated', externalRefs });
      const row = (id: string) => ({ clientItemId: id, op: 'create', input: { title: id, projectId: 'QWIN', labelIds: ['QW_ALPHA'], externalRefs } });
      const replaceBatch = (...ids: string[]) => writeFileSync(file, JSON.stringify({
        ...input, taskoidPayload: [{ mode: 'partial', ops: ids.map(row) }],
      }));
      replaceBatch('third', 'fourth');
      expect(await invoke(2, '--apply')).toMatchObject({ ok: false, code: 'validation' });
      replaceBatch('third');
      expect(await invoke(6, '--apply')).toMatchObject({ ok: false, code: 'conflict' });
      expect(writes).toEqual([]);

      const path = `/api/v1/tasks/${owner.id}`;
      expect((await request(path, 'DELETE', {})).status).toBe(200);
      expect(await invoke(6, '--apply')).toMatchObject({ ok: false, code: 'conflict', details: { report: { totals: { failed: 1 } } } });
      expect(writes).toEqual(['/api/v1/tasks/bulk']);
      expect((await request(`${path}/restore`, 'POST', {})).status).toBe(200);
      expect((await request(path, 'PATCH', { externalRefs: [] })).status).toBe(200);
      expect(await invoke(0, '--apply')).toMatchObject({ ok: true, data: { totals: { created: 1 } } });
      expect((await taskList()).items.map((item) => item.title).sort()).toEqual(['Unrelated', 'first', 'second', 'third']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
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
      const cliTimeoutMs = 60_000;
      const env = { XDG_CONFIG_HOME: home, TASKOID_API_URL: `http://localhost:${address.port}`, TASKOID_TENANT: tenantId, TZ: 'Pacific/Honolulu' };
      const added = await run(process.execPath, [cliBundle, 'task', 'add', 'Calendar', '--due', '2026-03-29', '--json'], env, undefined, cliTimeoutMs);
      expect(added.code, added.stderr + added.stdout).toBe(0);
      const parsed = envelopeSchema(taskCreateOutputSchema).parse(JSON.parse(added.stdout));
      if (!parsed.ok) throw new Error('CLI create failed');
      const due = { kind: 'date', date: '2026-03-29' };
      expect(parsed.data.task.due).toEqual(due);
      const shown = await run(process.execPath, [cliBundle, 'task', 'show', parsed.data.task.ref, '--json'], env, undefined, cliTimeoutMs);
      expect(shown.code, shown.stderr + shown.stdout).toBe(0);
      expect(JSON.parse(shown.stdout)).toMatchObject({ data: { task: { due } } });
      const archivedProject = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'ARCH', name: 'Archived' })).json());
      if (!archivedProject.ok) throw new Error('Project failed');
      const archivedTask = await task({ title: 'Still live', projectId: archivedProject.data.id });
      expect((await request('/api/v1/projects/' + archivedProject.data.id + '/archive', 'POST', {})).status).toBe(200);
      const pages = [];
      for (const project of ['ARCH', archivedProject.data.id]) {
        const listed = await run(process.execPath, [cliBundle, 'task', 'list', '--project', project, '--json'], env, undefined, cliTimeoutMs);
        expect(listed.code, listed.stderr + listed.stdout).toBe(0);
        const page = envelopeSchema(tasksListOutputSchema).parse(JSON.parse(listed.stdout));
        if (!page.ok) throw new Error('Listing failed');
        pages.push(page.data.items.map((t) => t.id));
      }
      expect(pages).toEqual([[archivedTask.id], [archivedTask.id]]);
      expect((await request('/api/v1/tasks', 'POST', { title: 'No new task', projectId: archivedProject.data.id })).status).toBe(404);
      expect((await pool.query('SELECT due, jsonb_typeof(due->\'date\') AS type FROM tasks WHERE id=$1', [decodePublicId('tsk', parsed.data.task.id)])).rows).toEqual([{ due, type: 'string' }]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      rmSync(home, { recursive: true, force: true });
      if (priorTZ === undefined) delete process.env['TZ']; else process.env['TZ'] = priorTZ;
    }
  });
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
    const second = await task({ title: 'Two', projectId: project.data.id, statusId: old.id });
    const control = await task({ title: 'Other status', projectId: project.data.id });
    const inboxControl = await task({ title: 'Other project' });
    expect((await request('/api/v1/statuses/' + old.id, 'DELETE', {})).status).toBe(409);
    expect((await request('/api/v1/statuses/' + old.id, 'DELETE', { replacementStatusId: replacement.id })).status).toBe(200);
    expect((await taskList('?statusId=' + replacement.id)).items.map((t) => t.id).sort()).toEqual([first.id, second.id].sort());
    for (const untouched of [control, inboxControl]) expect(await (await request('/api/v1/tasks/' + untouched.id)).json()).toMatchObject({ data: { task: untouched } });
    expect(await (await request('/api/v1/tasks/' + first.id)).json()).toMatchObject({ data: { task: { statusCategory: 'completed', statusId: replacement.id, version: 2, completedAt: expect.any(String) } } });
    expect((await pool.query("SELECT entity_type, count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action IN ('task.completed','status.delete') GROUP BY entity_type ORDER BY entity_type", [tenantId])).rows).toEqual([{ entity_type: 'status', n: 1 }, { entity_type: 'task', n: 2 }]);
  });
  it('filters cursor pages, excludes descriptions and rejects unknown writable fields', async () => {
    const value = await label('Filter');
    const first = await task({ title: 'First', description: '# Full description', labelIds: [value.id] });
    const second = await task({ title: 'Second' });
    const snapshot = await deps.catalog.snapshot(tenantId);
    const backlog = snapshot.statuses.find((s) => s.category === 'backlog');
    if (!backlog) throw new Error('Missing backlog');
    const third = await task({ title: 'Other status', statusId: encodePublicId('sts', backlog.id), labelIds: [value.id] });
    const otherProject = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'OTHER', name: 'Other' })).json());
    if (!otherProject.ok) throw new Error('Missing other project');
    const fourth = await task({ title: 'Other project', projectId: otherProject.data.id, labelIds: [value.id] });
    for (const [query, expected] of [
      ['?projectId=' + first.projectId, [first.id, second.id, third.id]],
      ['?statusId=' + first.statusId, [first.id, second.id]],
      ['?labelId=' + value.id, [first.id, third.id, fourth.id]],
    ] as const) expect((await taskList(query)).items.map((t) => t.id).sort()).toEqual([...expected].sort());
    const raw = await (await request('/api/v1/tasks')).json();
    const rawItems = z.object({ data: z.object({ items: z.array(z.record(z.string(), z.unknown())) }) }).parse(raw).data.items;
    expect(rawItems).toHaveLength(4);
    for (const item of rawItems) expect(item).not.toHaveProperty('description');
    const filtered = await taskList('?labelId=' + value.id + '&projectId=' + first.projectId + '&statusId=' + first.statusId);
    expect(filtered.items.map((t) => t.id)).toEqual([first.id]);
    expect(filtered.items[0]).not.toHaveProperty('description');
    expect(await (await request('/api/v1/tasks/' + first.id)).json()).toMatchObject({ data: { task: { description: '# Full description' } } });
    const one = await taskList('?limit=1&statusId=' + first.statusId);
    expect(one.nextCursor).not.toBeNull();
    expect((await taskList('?limit=1&statusId=' + first.statusId + '&cursor=' + one.nextCursor)).nextCursor).toBeNull();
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
    const defaults = await deps.catalog.snapshot(tenantId);
    const projectId = encodePublicId('prj', defaults.projects.find((p) => p.isInbox)?.id);
    const section = envelopeSchema(sectionWireSchema).parse(await (await request('/api/v1/sections', 'POST', { name: 'Atomic section', projectId })).json());
    if (!section.ok) throw new Error('Section failed');
    const created = await task({ title: 'Atomic', labelIds: [value.id], sectionId: section.data.id });
    const snapshot = await deps.catalog.snapshot(tenantId);
    const replacement = snapshot.statuses.find((status) => status.category === 'backlog');
    if (!replacement) throw new Error('Missing replacement');
    await db.execute(sql`CREATE FUNCTION taskoid_test_audit_failure() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test audit failure'; END; $$`);
    await db.execute(sql`CREATE TRIGGER taskoid_test_audit_failure BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION taskoid_test_audit_failure()`);
    try {
      expect((await request('/api/v1/labels/' + value.id, 'DELETE', {})).status).toBe(500);
      expect(await (await request('/api/v1/tasks/' + created.id)).json()).toMatchObject({ data: { task: { labelIds: [value.id], version: 1 } } });
      expect((await request('/api/v1/labels/' + value.id)).status).toBe(200);
      expect((await request('/api/v1/sections/' + section.data.id, 'DELETE', {})).status).toBe(500);
      expect(await (await request('/api/v1/tasks/' + created.id)).json()).toMatchObject({ data: { task: { sectionId: section.data.id, version: 1 } } });
      expect((await request('/api/v1/sections/' + section.data.id)).status).toBe(200);
      expect((await request('/api/v1/statuses/' + created.statusId, 'DELETE', { replacementStatusId: encodePublicId('sts', replacement.id) })).status).toBe(500);
      expect(await (await request('/api/v1/tasks/' + created.id)).json()).toMatchObject({ data: { task: { statusId: created.statusId, statusCategory: created.statusCategory, version: 1 } } });
      expect((await request('/api/v1/statuses/' + created.statusId)).status).toBe(200);
    } finally { await db.execute(sql`DROP TRIGGER taskoid_test_audit_failure ON audit_events; DROP FUNCTION taskoid_test_audit_failure()`); }
  });
});

it.each(['completed', 'cancelled'])('sets deterministic %s timestamps for backfill and legacy INSERT', async (category) => {
  const tenant = 'legacy-' + category;
  const expected = { status_category: category, completed_at: category === 'completed' ? new Date('2026-01-01T10:00:00Z') : null, cancelled_at: category === 'cancelled' ? new Date('2026-01-01T10:00:00Z') : null };
  expect((await pool.query('SELECT status_category,completed_at,cancelled_at FROM tasks WHERE tenant_id=$1', [tenant])).rows).toEqual([expected]);
  const inserted = await pool.query("INSERT INTO tasks(id,tenant_id,title,created_by,created_at) VALUES($1,$2,'Old writer','legacy-user','2026-01-01T10:00:00Z') RETURNING status_category,completed_at,cancelled_at", [randomUUID(), tenant]);
  expect(inserted.rows).toEqual([expected]);
});
it('replans when a legacy INSERT commits after the new writer snapshot', async () => {
  const apply = deps.catalog.apply;
  const fence = vi.spyOn(deps.catalog, 'apply').mockImplementationOnce(async (plan, revision) => {
    await pool.query("INSERT INTO tasks(id,tenant_id,title,created_by,created_at) VALUES($1,$2,'Old writer','writer',now())", [randomUUID(), tenantId]);
    const result = await apply(plan, revision);
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'workspace_changed' } } });
    return result;
  });
  try {
    expect((await task({ title: 'New writer' })).ref).toBe('INB-2');
    expect(fence).toHaveBeenCalledTimes(2);
    expect((await pool.query('SELECT ref FROM tasks WHERE tenant_id=$1 ORDER BY ref', [tenantId])).rows).toEqual([{ ref: 'INB-1' }, { ref: 'INB-2' }]);
  } finally { fence.mockRestore(); }
});
it('records exact upsert receipts without task changes or audit and rejects reused keys', async () => {
  const input = { title: 'Original', externalRefs: [{ source: 'receipt', id: 'one' }] };
  const original = await task(input);
  const keyed = (body: unknown, query = '') => app.request('/api/v1/tasks' + query, { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'existing-upsert' }, body: JSON.stringify(body) });
  expect((await keyed(input, '?dryRun=true')).status).toBe(200);
  expect((await pool.query('SELECT count(*)::int AS n FROM idempotency_records WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 0 }]);
  const first = await keyed(input);
  const bytes = await first.text();
  const again = await keyed(input);
  expect(again.status).toBe(first.status);
  expect(again.headers.get('Idempotent-Replayed')).toBe('true');
  expect(await again.text()).toBe(bytes);
  expect((await keyed({ ...input, title: 'Different' })).status).toBe(422);
  expect((await pool.query('SELECT resulting_ids,response_body FROM idempotency_records WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ resulting_ids: [original.id], response_body: bytes }]);
  expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 1 }]);
  expect(await (await request('/api/v1/tasks/' + original.id)).json()).toMatchObject({ data: { task: original } });
  const keys = await pool.query("SELECT id FROM task_external_refs WHERE tenant_id=$1", [tenantId]);
  expect(z.array(z.object({ id: z.uuid() })).parse(keys.rows)).toHaveLength(1);
});
it('deletes sections and detaches live tasks in one audited operation', async () => {
  const defaults = await task({ title: 'Control' });
  const section = envelopeSchema(sectionWireSchema).parse(await (await request('/api/v1/sections', 'POST', { projectId: defaults.projectId, name: 'Remove' })).json());
  if (!section.ok) throw new Error('Section failed');
  const attached = await task({ title: 'Attached', sectionId: section.data.id });
  expect((await request('/api/v1/sections/' + section.data.id, 'DELETE', {})).status).toBe(200);
  expect(await (await request('/api/v1/tasks/' + attached.id)).json()).toMatchObject({ data: { task: { sectionId: null, version: 2, updatedByActorId: attached.createdByActorId } } });
  expect(await (await request('/api/v1/tasks/' + defaults.id)).json()).toMatchObject({ data: { task: defaults } });
  expect((await request('/api/v1/sections/' + section.data.id)).status).toBe(404);
  expect((await pool.query("SELECT action FROM audit_events WHERE tenant_id=$1 AND action IN ('section.delete','task.update') ORDER BY seq", [tenantId])).rows).toEqual([{ action: 'section.delete' }, { action: 'task.update' }]);
});
it('denies disabled owners all label writes including dry runs without changing tasks or audit', async () => {
  const value = await label('Unchanged');
  const attached = await task({ title: 'Attached', labelIds: [value.id] });
  const before = (await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows;
  await pool.query('UPDATE actors SET disabled_at=now() WHERE tenant_id=$1 AND user_id=$2', [tenantId, 'writer']);
  for (const query of ['', '?dryRun=true']) for (const [method, path, body] of [
    ['POST', '/api/v1/labels', { name: 'Denied' }], ['PATCH', '/api/v1/labels/' + value.id, { name: 'Denied' }], ['DELETE', '/api/v1/labels/' + value.id, {}],
  ] as const) expect((await request(path + query, method, body)).status).toBe(403);
  expect(await (await request('/api/v1/tasks/' + attached.id)).json()).toMatchObject({ data: { task: attached } });
  expect(await (await request('/api/v1/labels/' + value.id)).json()).toMatchObject({ data: value });
  expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows).toEqual(before);
});
it('uses PostgreSQL label-name equivalence for create rename and previews', async () => {
  const folded = z.object({ folded: z.string() }).parse((await pool.query("SELECT lower('İ') AS folded")).rows[0]).folded;
  expect(folded).toBe('i');
  await label('İ');
  const other = await label('Other');
  for (const query of ['', '?dryRun=true']) {
    expect((await request('/api/v1/labels' + query, 'POST', { name: 'i' })).status).toBe(409);
    expect((await request('/api/v1/labels/' + other.id + query, 'PATCH', { name: 'i' })).status).toBe(409);
  }
  expect(await (await request('/api/v1/labels/' + other.id)).json()).toMatchObject({ data: { name: 'Other', version: 1 } });
});
it('reads a label page and ID without task snapshots regardless of task description size', async () => {
  const value = await label('Small read');
  await task({ title: 'Large', description: 'x'.repeat(32768) });
  const snapshot = vi.spyOn(deps.catalog, 'snapshot');
  try {
    expect(await (await request('/api/v1/labels?limit=1')).json()).toMatchObject({ data: { items: [value], nextCursor: null } });
    expect(await (await request('/api/v1/labels/' + value.id)).json()).toMatchObject({ data: value });
    expect(snapshot).not.toHaveBeenCalled();
    const selected = await deps.catalog.snapshot(tenantId, { taskCreate: { labelIds: [], assigneeActorId: null, externalRefs: [] } });
    expect(selected.tasks).toEqual([]);
    expect(selected.labels).toEqual([]);
    expect(selected.actors).toEqual([]);
    expect(Object.values(selected.lastTaskRanks)).toHaveLength(1);
  } finally { snapshot.mockRestore(); }
});
it('never mixes task label IDs with definitions during concurrent label deletion', async () => {
  const value = await label('Concurrent');
  const attached = await task({ title: 'Attached', labelIds: [value.id] });
  const snapshot = vi.spyOn(deps.catalog, 'snapshot');
  const reads = await Promise.all([
    ...Array.from({ length: 10 }, () => request('/api/v1/tasks/' + attached.id)),
    request('/api/v1/labels/' + value.id, 'DELETE', {}),
    ...Array.from({ length: 10 }, () => request('/api/v1/tasks/' + attached.id)),
  ]);
  expect(snapshot).toHaveBeenCalledTimes(1);
  snapshot.mockRestore();
  for (const response of reads.filter((_, index) => index !== 10)) {
    expect(response.status).toBe(200);
    const data = z.object({ data: z.object({ task: z.object({ labelIds: z.array(z.string()), version: z.number() }), labels: z.array(z.object({ id: z.string() })) }) }).parse(await response.json()).data;
    expect(data.task.labelIds).toEqual(data.labels.map((l) => l.id));
    expect(data.task.labelIds).toEqual(data.task.version === 1 ? [value.id] : []);
  }
});

it('cascades across forty thousand maximum-description tasks without aggregating their bodies', async () => {
  const count = 40_000;
  const bulkTenantId = 'task-tests-bulk';
  const bulkHeaders = { 'x-tenant': bulkTenantId, 'content-type': 'application/json' };
  const bulkRequest = (path: string, method = 'GET', body?: unknown) =>
    app.request(path, { method, headers: bulkHeaders, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Bulk task tests',now())", [bulkTenantId]);
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES('019b0000-0000-7000-8000-000000000002',$1,'human','Writer','writer')", [bulkTenantId]);
  await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('task-bulk-grant',$1,'writer','owner')", [bulkTenantId]);
  const project = envelopeSchema(projectWireSchema).parse(await (await bulkRequest('/api/v1/projects', 'POST', { key: 'BULK', name: 'Bulk' })).json());
  if (!project.ok) throw new Error('Project failed');
  const projectId = project.data.id;
  const section = envelopeSchema(sectionWireSchema).parse(await (await bulkRequest('/api/v1/sections', 'POST', { projectId, name: 'Bulk section' })).json());
  if (!section.ok) throw new Error('Section failed');
  const labelResponse = envelopeSchema(labelWireSchema).parse(await (await bulkRequest('/api/v1/labels', 'POST', { name: 'Bulk label' })).json());
  if (!labelResponse.ok) throw new Error('Label failed');
  const value = labelResponse.data;
  const firstResponse = envelopeSchema(taskCreateOutputSchema).parse(await (await bulkRequest('/api/v1/tasks', 'POST', {
    title: 'Large', projectId, sectionId: section.data.id, labelIds: [value.id], description: 'x'.repeat(32768), externalRefs: [{ source: 'bulk', id: 'original' }],
  })).json());
  if (!firstResponse.ok) throw new Error('Task failed');
  const first = firstResponse.data.task;
  await pool.query('ANALYZE tasks');
  await pool.query(`INSERT INTO tasks(id,tenant_id,title,created_by,created_at,workspace_id,project_id,status_id,status_category,section_id,ref,description,label_ids,rank,created_by_actor_id,updated_by_actor_id,updated_at,parent_id)
    SELECT gen_random_uuid(),tenant_id,title,created_by,created_at,workspace_id,project_id,status_id,status_category,section_id,'BULK-'||n,description,label_ids,'W'||lpad(n::text,8,'0')||'V',created_by_actor_id,updated_by_actor_id,updated_at,id
    FROM tasks CROSS JOIN generate_series(2,$2::int) n WHERE id=$1`, [decodePublicId('tsk', first.id), count]);
  await pool.query('UPDATE projects SET next_ref_number=$2 WHERE id=$1', [decodePublicId('prj', projectId), count + 1]);
  await pool.query('UPDATE tenants SET catalog_version=catalog_version+1 WHERE id=$1', [bulkTenantId]);
  await pool.query('ANALYZE tasks');
  expect((await pool.query('SELECT sum(octet_length(description))::text AS bytes FROM tasks WHERE tenant_id=$1', [bulkTenantId])).rows).toEqual([{ bytes: String(count * 32768) }]);
  const snapshot = await deps.catalog.snapshot(bulkTenantId, { taskLabelId: decodePublicId('lbl', value.id) ?? '' });
  expect(snapshot.tasks).toEqual([]);
  expect(snapshot.cascadeTasks).toHaveLength(count);
  expect(snapshot.cascadeTasks[0]).not.toHaveProperty('description');
  expect(snapshot.cascadeTasks[0]).not.toHaveProperty('externalRefs');
  const mutation = await deps.catalog.snapshot(bulkTenantId, { taskWrite: { idOrRef: first.id, externalRefs: [] } });
  expect(mutation.tasks).toHaveLength(1);
  expect(mutation.cascadeTasks).toHaveLength(count);
  expect(mutation.cascadeTasks.every((t) => !('description' in t) && !('externalRefs' in t))).toBe(true);
  expect((await bulkRequest('/api/v1/tasks/' + first.id, 'PATCH', { priority: 1 })).status).toBe(200);
  expect(mutation.taskTree).toHaveLength(count);
  expect(mutation.taskTree[0]).not.toHaveProperty('description');
  const replacement = snapshot.statuses.find((s) => s.projectId === decodePublicId('prj', projectId) && s.category === 'completed');
  if (!replacement) throw new Error('Missing replacement');
  for (const [path, method, body] of [
    ['/api/v1/labels/' + value.id, 'DELETE', {}],
    ['/api/v1/sections/' + section.data.id, 'DELETE', {}],
    ['/api/v1/statuses/' + first.statusId, 'DELETE', { replacementStatusId: encodePublicId('sts', replacement.id) }],
    ['/api/v1/projects/' + projectId, 'PATCH', { key: 'NEXT' }],
  ] as const) {
    const response = await bulkRequest(path, method, body);
    expect(response.status, await response.text()).toBe(200);
  }
  expect((await pool.query(`SELECT count(*)::int AS n FROM tasks WHERE tenant_id=$1 AND description=repeat('x',32768)
    AND label_ids='[]'::jsonb AND section_id IS NULL AND status_id=$2 AND status_category='completed' AND completed_at IS NOT NULL
    AND cancelled_at IS NULL AND ref LIKE 'NEXT-%' AND version=CASE WHEN parent_id IS NULL THEN 6 ELSE 5 END`, [bulkTenantId, replacement.id])).rows).toEqual([{ n: count }]);
  expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action='task.update'", [bulkTenantId])).rows).toEqual([{ n: count * 3 + 1 }]);
  expect((await pool.query("SELECT count(*)::int AS n FROM audit_events, jsonb_array_elements(changes) c WHERE tenant_id=$1 AND action='task.update' AND c->>'field' IN ('description','externalRefs','title')", [bulkTenantId])).rows).toEqual([{ n: 0 }]);
  expect((await pool.query('SELECT external_refs FROM tasks WHERE id=$1', [decodePublicId('tsk', first.id)])).rows).toEqual([{ external_refs: first.externalRefs }]);
  expect((await pool.query('SELECT task_id FROM task_external_refs WHERE tenant_id=$1', [bulkTenantId])).rows).toEqual([{ task_id: decodePublicId('tsk', first.id) }]);
}, 400_000);

it('denies disabled owners external-ref receipts without changing tasks audit or idempotency records', async () => {
  const input = { title: 'Existing', externalRefs: [{ source: 'disabled', id: 'existing' }] };
  const existing = await task(input);
  await pool.query('UPDATE actors SET disabled_at=now() WHERE tenant_id=$1 AND user_id=$2', [tenantId, 'writer']);
  for (const query of ['', '?dryRun=true']) for (const id of ['existing', 'new']) {
    const response = await app.request('/api/v1/tasks' + query, { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'disabled-upsert' }, body: JSON.stringify({ ...input, externalRefs: [{ source: 'disabled', id }] }) });
    expect(response.status).toBe(403);
  }
  expect((await pool.query('SELECT count(*)::int AS n FROM idempotency_records WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 0 }]);
  expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 1 }]);
  expect(await (await request('/api/v1/tasks/' + existing.id)).json()).toMatchObject({ data: { task: existing } });
});
it.each([true, false])('retries PostgreSQL name checks after a concurrent rename and name reuse for dryRun=%s', async (dryRun) => {
  const original = await label('Urgent');
  const check = deps.catalog.labelNameExists;
  const names = vi.spyOn(deps.catalog, 'labelNameExists').mockImplementationOnce(async (...args) => {
    expect((await request('/api/v1/labels/' + original.id, 'PATCH', { name: 'Today' })).status).toBe(200);
    await label('Urgent');
    return check(...args);
  });
  try {
    const response = await request('/api/v1/labels/' + original.id + (dryRun ? '?dryRun=true' : ''), 'PATCH', { color: 'red' });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: dryRun ? { dryRun: true, result: { name: 'Today', color: 'red' } } : { name: 'Today', color: 'red' } });
    expect(await (await request('/api/v1/labels/' + original.id)).json()).toMatchObject({ data: { name: 'Today', color: dryRun ? 'gray' : 'red' } });
    expect(names).toHaveBeenCalledTimes(4);
  } finally { names.mockRestore(); }
});

describe('US-012/013/014/017 atomic task writes', () => {
  const update = (id: string, input: unknown, extra: Record<string, string> = {}) => app.request('/api/v1/tasks/' + id, { method: 'PATCH', headers: { ...headers, ...extra }, body: JSON.stringify(input) });
  const readTask = async (id: string) => {
    const result = envelopeSchema(taskCreateOutputSchema).parse(await (await request('/api/v1/tasks/' + id)).json());
    if (!result.ok) throw new Error(JSON.stringify(result));
    return result.data.task;
  };
  it('two concurrent moves into one gap get two distinct ranks', async () => {
    const left = await task({ title: 'Left' }); const right = await task({ title: 'Right' });
    const one = await task({ title: 'One' }); const two = await task({ title: 'Two' });
    const results = await Promise.all([one, two].map((t) => update(t.id, { position: { after: left.id, before: right.id } })));
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const rows = await Promise.all([one, two].map((t) => readTask(t.id)));
    expect(new Set(rows.map((t) => t.rank)).size).toBe(2);
    expect(rows.every((t) => left.rank < t.rank && t.rank < right.rank)).toBe(true);
  });
  it('50 concurrent reorders by 5 clients produce a total order without duplicates', async () => {
    const clients = [];
    for (let n = 0; n < 5; n++) clients.push({ left: await task({ title: `Left ${n}` }), middle: await task({ title: `Middle ${n}` }), right: await task({ title: `Right ${n}` }), moving: await task({ title: `Moving ${n}` }) });
    const moves = clients.flatMap((client) => Array.from({ length: 10 }, async (_, index) => {
      const lower = index % 2 === 0 ? client.left : client.middle;
      const upper = index % 2 === 0 ? client.middle : client.right;
      const response = await update(client.moving.id, { position: { after: lower.id, before: upper.id } });
      expect(response.status).toBe(200);
      const result = envelopeSchema(taskCreateOutputSchema).parse(await response.json());
      if (!result.ok) throw new Error('Failed move');
      expect(lower.rank < result.data.task.rank && result.data.task.rank < upper.rank).toBe(true);
      return result.data.task;
    }));
    const results = await Promise.all(moves);
    const ordered = z.array(z.object({ id: z.string(), rank: z.string() })).parse((await pool.query('SELECT id,rank FROM tasks WHERE tenant_id=$1 ORDER BY rank COLLATE "C",id', [tenantId])).rows);
    expect(new Set(ordered.map((t) => t.rank)).size).toBe(20);
    for (let i = 1; i < ordered.length; i++) expect((ordered[i - 1]?.rank ?? '') < (ordered[i]?.rank ?? '')).toBe(true);
    for (const client of clients) {
      const responses = results.filter((t) => t.id === client.moving.id).sort((a, b) => a.version - b.version);
      expect(responses.map((t) => t.version)).toEqual(Array.from({ length: 10 }, (_, i) => i + 2));
      expect(await readTask(client.moving.id)).toEqual(responses.at(-1));
    }
    const audit = await pool.query("SELECT count(*)::integer AS n FROM audit_events WHERE tenant_id=$1 AND entity_type='task' AND action='task.update'", [tenantId]);
    expect(audit.rows).toEqual([{ n: 50 }]);
  });
  it('concurrent field-level merges retain both changes and only one writer consumes an ETag', async () => {
    const t = await task({ title: 'Initial' });
    expect((await Promise.all([update(t.id, { title: 'Title' }), update(t.id, { description: 'Description' })])).map((r) => r.status)).toEqual([200, 200]);
    expect(await readTask(t.id)).toMatchObject({ title: 'Title', description: 'Description', version: 3 });
    const guarded = await Promise.all([update(t.id, { title: 'One' }, { 'If-Match': '"3"' }), update(t.id, { title: 'Two' }, { 'If-Match': '"3"' })]);
    expect(guarded.map((r) => r.status).sort()).toEqual([200, 412]);
    const stale = guarded.find((r) => r.status === 412);
    expect(await stale?.json()).toMatchObject({ code: 'precondition_failed', details: { current: { version: 4 } } });
  });
  it('task creation and reads return no-store ETags; reads ignore If-None-Match', async () => {
    const created = await request('/api/v1/tasks', 'POST', { title: 'Cache' });
    const result = envelopeSchema(taskCreateOutputSchema).parse(await created.json());
    if (!result.ok) throw new Error('Expected task');
    const t = result.data.task;
    expect(created.headers.get('etag')).toBe('"1"'); expect(created.headers.get('cache-control')).toBe('no-store');
    const get = await app.request('/api/v1/tasks/' + t.id, { headers: { ...headers, 'If-None-Match': '"1"' } });
    expect(get.status).toBe(200); expect(get.headers.get('etag')).toBe('"1"'); expect(get.headers.get('cache-control')).toBe('no-store'); expect(get.headers.get('last-modified')).toBeNull();
  });
  it('an idempotent task update replays its original ETag and body after a later update', async () => {
    const t = await task({ title: 'Replay' });
    const key = { 'Idempotency-Key': 'etag-replay', 'If-Match': '"1"' };
    const first = await update(t.id, { title: 'Updated' }, key); const body = await first.text();
    expect(first.headers.get('etag')).toBe('"2"');
    expect((await update(t.id, { description: 'Later' })).headers.get('etag')).toBe('"3"');
    const replay = await update(t.id, { title: 'Updated' }, key);
    expect(await replay.text()).toBe(body); expect(replay.headers.get('etag')).toBe('"2"'); expect(replay.headers.get('cache-control')).toBe('no-store'); expect(replay.headers.get('idempotent-replayed')).toBe('true');
  });
  it('task lifecycle writes ignore If-None-Match and return no-store ETags', async () => {
    const t = await task({ title: 'Lifecycle cache' });
    for (const intent of ['complete', 'reopen', 'cancel', 'reopen']) {
      const r = await app.request(`/api/v1/tasks/${t.id}/${intent}`, { method: 'POST', headers: { ...headers, 'If-None-Match': '*' }, body: '{}' });
      expect(r.status).toBe(200); expect(r.headers.get('etag')).toMatch(/^"[1-9][0-9]*"$/); expect(r.headers.get('cache-control')).toBe('no-store'); expect(r.headers.get('last-modified')).toBeNull();
    }
  });
  it('task updates reject invalid If-Match formats', async () => {
    const t = await task({ title: 'Invalid ETag' });
    for (const ifMatch of ['W/"1"', '*', '"1", "2"']) expect((await update(t.id, {}, { 'If-Match': ifMatch })).status).toBe(400);
  });
  it('task lifecycle writes reject a stale If-Match', async () => {
    const t = await task({ title: 'Stale ETag' });
    expect((await update(t.id, { title: 'Updated' })).headers.get('etag')).toBe('"2"');
    for (const intent of ['complete', 'cancel', 'reopen']) {
      const r = await app.request(`/api/v1/tasks/${t.id}/${intent}`, { method: 'POST', headers: { ...headers, 'If-Match': '"1"' }, body: '{}' });
      expect(r.status).toBe(412);
    }
  });
  it('completing a parent with open children returns open_subtasks; with cascade complete all complete', async () => {
    const parent = await task({ title: 'Parent' }); const child = await task({ title: 'Child', parentId: parent.id });
    const conflict = await request(`/api/v1/tasks/${parent.id}/complete`, 'POST', {});
    expect(conflict.status).toBe(409); expect(await conflict.json()).toMatchObject({ code: 'conflict', details: { reason: 'open_subtasks' } });
    const applied = await request(`/api/v1/tasks/${parent.id}/complete`, 'POST', { cascade: 'complete' }); expect(applied.status).toBe(200);
    for (const t of [parent, child]) {
      expect(await readTask(t.id)).toMatchObject({ statusCategory: 'completed', version: 2 });
      const audit = await pool.query("SELECT count(*)::integer AS n FROM audit_events WHERE tenant_id=$1 AND entity_id=$2 AND action<>'task.create'", [tenantId, t.id]);
      expect(audit.rows).toEqual([{ n: 1 }]);
    }
  });
  it('external ref replacement releases removed refs and rejects stealing another task ref', async () => {
    const t = await task({ title: 'External', externalRefs: [{ source: 'm1', id: 'old' }] });
    expect((await update(t.id, { externalRefs: [{ source: 'm1', id: 'new' }] })).status).toBe(200);
    const other = await task({ title: 'Other', externalRefs: [{ source: 'm1', id: 'old' }] }); expect(other.id).not.toBe(t.id);
    expect((await update(other.id, { externalRefs: [{ source: 'm1', id: 'new' }] })).status).toBe(409);
  });
});

it('moving a parent and its subtree atomically reassigns refs and target statuses', async () => {
  const parent = await task({ title: 'Parent' }); const child = await task({ title: 'Child', parentId: parent.id, description: 'Preserve child' });
  const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'MOVE', name: 'Move target' })).json());
  if (!project.ok) throw new Error('Missing project');
  const section = envelopeSchema(sectionWireSchema).parse(await (await request('/api/v1/sections', 'POST', { projectId: project.data.id, name: 'Target section' })).json());
  if (!section.ok) throw new Error('Missing section');
  const invalid = await request('/api/v1/tasks/' + parent.id, 'PATCH', { projectId: project.data.id, statusId: parent.statusId, sectionId: section.data.id });
  expect(invalid.status).toBe(404);
  const before = envelopeSchema(taskCreateOutputSchema).parse(await (await request('/api/v1/tasks/' + parent.id)).json());
  expect(before).toMatchObject({ ok: true, data: { task: { projectId: parent.projectId, version: 1 } } });
  const moved = await request('/api/v1/tasks/' + parent.id, 'PATCH', { projectId: project.data.id, sectionId: section.data.id });
  expect(moved.status).toBe(200); expect(moved.headers.get('etag')).toBe('"2"');
  const root = envelopeSchema(taskCreateOutputSchema).parse(await moved.json());
  const leaf = envelopeSchema(taskCreateOutputSchema).parse(await (await request('/api/v1/tasks/' + child.id)).json());
  expect(root).toMatchObject({ ok: true, data: { task: { id: parent.id, ref: 'MOVE-1', sectionId: section.data.id, statusCategory: 'unstarted' } } });
  expect(leaf).toMatchObject({ ok: true, data: { task: { id: child.id, ref: 'MOVE-2', projectId: project.data.id, parentId: parent.id, description: 'Preserve child', sectionId: null, version: 2 } } });
  expect((await task({ title: 'Next', projectId: project.data.id })).ref).toBe('MOVE-3');
  const events = await pool.query("SELECT entity_id,count(*)::integer AS n FROM audit_events WHERE tenant_id=$1 AND action='task.update' GROUP BY entity_id ORDER BY entity_id", [tenantId]);
  expect(events.rows).toEqual([parent.id, child.id].sort().map((entity_id) => ({ entity_id, n: 1 })));
});

it('a status move counts live top-level tasks of the limited statuses in the task project without loading the task tree', async () => {
  const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'WIP', name: 'Wip' })).json());
  if (!project.ok) throw new Error('Missing project');
  const listed = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await request('/api/v1/statuses?projectId=' + project.data.id)).json());
  if (!listed.ok) throw new Error('Missing statuses');
  const review = listed.data.items.find((s) => s.name === 'Review');
  if (!review) throw new Error('Missing Review');
  expect((await request('/api/v1/statuses/' + review.id, 'PATCH', { wipLimit: 2 })).status).toBe(200);
  const first = await task({ title: 'First', projectId: project.data.id, statusId: review.id });
  await task({ title: 'Second', projectId: project.data.id, statusId: review.id });
  await task({ title: 'Nested', projectId: project.data.id, statusId: review.id, parentId: first.id });
  await task({ title: 'Elsewhere' });
  const moving = await task({ title: 'Moving', projectId: project.data.id });
  const snapshot = await deps.catalog.snapshot(tenantId, { taskWrite: { idOrRef: moving.id, externalRefs: [], tree: false }, wipCounts: { idOrRef: moving.id, projectId: null } });
  expect(snapshot.wipCounts).toEqual({ [decodePublicId('sts', review.id) ?? '']: 2 });
  expect(snapshot.taskTree).toEqual([]);
  const moved = z.object({ data: z.object({ warnings: z.array(z.unknown()) }) }).parse(await (await request('/api/v1/tasks/' + moving.id, 'PATCH', { statusId: review.id })).json());
  expect(moved.data.warnings).toEqual([{ code: 'wip_exceeded', statusId: review.id, count: 3, limit: 2 }]);
});

it('a project move without a statusId warns over the WIP limit of the destination status the server picks', async () => {
  const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'WIPTO', name: 'Wip target' })).json());
  if (!project.ok) throw new Error('Missing project');
  const listed = envelopeSchema(pageSchema(statusWireSchema)).parse(await (await request('/api/v1/statuses?projectId=' + project.data.id)).json());
  if (!listed.ok) throw new Error('Missing statuses');
  const landing = listed.data.items.find((s) => s.isDefault);
  if (!landing) throw new Error('Missing default status');
  expect((await request('/api/v1/statuses/' + landing.id, 'PATCH', { wipLimit: 2 })).status).toBe(200);
  await task({ title: 'There 1', projectId: project.data.id });
  await task({ title: 'There 2', projectId: project.data.id });
  const moving = await task({ title: 'Arriving' });
  const moved = z.object({ data: z.object({ warnings: z.array(z.unknown()) }) }).parse(await (await request('/api/v1/tasks/' + moving.id, 'PATCH', { projectId: project.data.id })).json());
  expect(moved.data.warnings).toEqual([{ code: 'wip_exceeded', statusId: landing.id, count: 3, limit: 2 }]);
});

it('database tree constraints reject cycles cross-project parents and excess depth', async () => {
  const parent = await task({ title: 'Root' }); let child = parent;
  for (let i = 1; i <= 4; i++) child = await task({ title: `Depth ${i}`, parentId: child.id });
  const dbId = (id: string) => decodePublicId('tsk', id);
  await expect(pool.query('UPDATE tasks SET parent_id=$1 WHERE id=$2', [dbId(child.id), dbId(parent.id)])).rejects.toMatchObject({ constraint: 'tasks_tree_check' });
  const other = await task({ title: 'Other root' });
  await expect(pool.query('UPDATE tasks SET parent_id=$1 WHERE id=$2', [dbId(other.id), dbId(parent.id)])).rejects.toMatchObject({ constraint: 'tasks_tree_check' });
  const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'TREE', name: 'Tree' })).json());
  if (!project.ok) throw new Error('Missing project');
  const foreign = await task({ title: 'Other project', projectId: project.data.id });
  await expect(pool.query('UPDATE tasks SET parent_id=$1 WHERE id=$2', [dbId(foreign.id), dbId(other.id)])).rejects.toMatchObject({ constraint: 'tasks_tree_check' });
});

it('nested label operators expose unknownFields and malformed parent UUIDs return 400', async () => {
  const value = await task({ title: 'Root' });
  const bad = await request('/api/v1/tasks/' + value.id, 'PATCH', { labelIds: { add: [], extra: [] } });
  expect(bad.status).toBe(400); expect(await bad.json()).toMatchObject({ details: { unknownFields: ['extra'] } });
  const parent = await request('/api/v1/tasks', 'POST', { title: 'Bad', parentId: 'tsk_00000000000000000000000001' });
  expect(parent.status).toBe(400);
  const missing = await request('/api/v1/tasks', 'POST', { title: 'Missing', parentId: encodePublicId('tsk', randomUUID()) });
  expect(missing.status).toBe(400);
  expect((await pool.query('SELECT count(*)::int AS n FROM tasks WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 1 }]);
  expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 1 }]);
});
it('cascade preview with If-Match changes neither versions audit nor receipt', async () => {
  const parent = await task({ title: 'Parent' }); const child = await task({ title: 'Child', parentId: parent.id });
  const result = await app.request('/api/v1/tasks/' + parent.id + '/complete?dryRun=true', { method: 'POST', headers: { ...headers, 'If-Match': '"1"', 'Idempotency-Key': 'preview' }, body: JSON.stringify({ cascade: 'complete' }) });
  expect(result.status).toBe(200); expect(result.headers.get('etag')).toBeNull(); expect(result.headers.get('cache-control')).toBe('no-store');
  expect(await result.json()).toMatchObject({ data: { dryRun: true, result: { task: { statusCategory: 'completed' } } } });
  for (const t of [parent, child]) expect(await (await request('/api/v1/tasks/' + t.id)).json()).toMatchObject({ data: { task: { version: 1, completedAt: null } } });
  expect((await pool.query('SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 2 }]);
  expect((await pool.query('SELECT count(*)::int AS n FROM idempotency_records WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ n: 0 }]);
});

it.each([false, true])('replays a concurrent committed PATCH before stale version or missing ref errors, move=%s', async (move) => {
  const original = await task({ title: 'Replay race' });
  const project = envelopeSchema(projectWireSchema).parse(await (await request('/api/v1/projects', 'POST', { key: 'DEST', name: 'Destination' })).json());
  if (!project.ok) throw new Error('Missing project');
  const input = move ? { projectId: project.data.id } : { title: 'Committed' };
  const path = '/api/v1/tasks/' + original.ref;
  const init = { method: 'PATCH', headers: { ...headers, 'If-Match': '"1"', 'Idempotency-Key': 'racing-patch' }, body: JSON.stringify(input) };
  const read = deps.catalog.snapshot;
  let body = ''; let etag: string | null = null;
  const snapshot = vi.spyOn(deps.catalog, 'snapshot').mockImplementationOnce(async (...args) => {
    const first = await app.request(path, init);
    expect(first.status).toBe(200); body = await first.text(); etag = first.headers.get('etag');
    return read(...args);
  });
  try {
    const replay = await app.request(path, init);
    expect(replay.status).toBe(200); expect(await replay.text()).toBe(body);
    expect(replay.headers.get('etag')).toBe(etag); expect(etag).toBe('"2"');
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE tenant_id=$1 AND action='task.update'", [tenantId])).rows).toEqual([{ n: 1 }]);
  } finally { snapshot.mockRestore(); }
});
