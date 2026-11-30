import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decodePublicId, encodePublicId } from '@taskoid/domain';
import {
  API_ROUTES, auditPageSchema, auditRevertWriteOutputSchema, labelWireSchema, problemSchema, projectWireSchema, sectionWireSchema,
  statusWireSchema, taskBulkOutputSchema, taskCreateOutputSchema, tasksListOutputSchema, trashPageSchema,
} from '@taskoid/contract';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createMaintenanceRepository, createTrashRepository } from '#adapters/db/trash-repository.js';
import { createTenantRepository, createTenantAccessReader, createTenantDomainRepository } from '#adapters/db/repositories.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import * as schema from '#adapters/db/schema.js';
import { baseDeps } from './testing.js';
import { buildApp } from './app.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_trash_itest';
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const deps = baseDeps();
deps.ids = createUuidV7Generator();
deps.catalog = createProjectCatalog(db); deps.tasks = createTaskRepository(db); deps.workspaces = createWorkspaceRepository(db);
deps.audit = createAuditRepository(db); deps.trash = createTrashRepository(db); deps.maintenance = createMaintenanceRepository(db);
deps.tenants = createTenantRepository(db); deps.tenantAccess = createTenantAccessReader(db); deps.tenantDomains = createTenantDomainRepository(db);
deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, sessionId: 'test-session' }) };
const now = () => new Date().toISOString();
deps.clock = { nowIso: now };
const app = buildApp(deps);
const tenantId = 'trash-tests';
const actorId = '019b0000-0000-7000-8000-000000000001';
const headers = { 'x-tenant': tenantId, 'content-type': 'application/json' };
const request = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) =>
  app.request(path, { method, headers: { ...headers, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (route: { path: string }, id: string) => route.path.replace(':id', id);
const data = async <T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> => {
  const body: unknown = await response.json();
  const parsed = z.object({ ok: z.literal(true), data: z.unknown() }).safeParse(body);
  if (!parsed.success) throw new Error(JSON.stringify(body));
  return schema.parse(parsed.data.data);
};
const task = async (input: unknown) => (await data(await request(API_ROUTES.tasksCreate.path, 'POST', input), taskCreateOutputSchema)).task;
const listIds = async () => (await data(await request(API_ROUTES.tasks.path + '?limit=200'), tasksListOutputSchema)).items.map((t) => t.id);
const trash = async (query = '') => data(await request(API_ROUTES.trash.path + query), trashPageSchema);
const events = async () => (await data(await request(API_ROUTES.audit.path + '?limit=200'), auditPageSchema)).items;
const eventsFor = async (id: string) => (await events()).filter((event) => event.entityId === id);
const lastEvent = async (id: string) => {
  const event = (await eventsFor(id)).at(-1);
  if (!event) throw new Error('Missing audit event for ' + id);
  return event;
};
const revert = (eventId: string, suffix = '', extra: Record<string, string> = {}) => request(at(API_ROUTES.auditRevert, eventId) + suffix, 'POST', {}, extra);
const purge = async () => deps.maintenance.purgeTrash(new Date(Date.now() - 30 * 86_400_000).toISOString());
const counts = async () => z.object({ tasks: z.number(), audit: z.number(), receipts: z.number() }).parse((await pool.query(`SELECT
  (SELECT count(*)::int FROM tasks WHERE tenant_id=$1) AS tasks, (SELECT count(*)::int FROM audit_events WHERE tenant_id=$1) AS audit,
  (SELECT count(*)::int FROM idempotency_records WHERE tenant_id=$1) AS receipts`, [tenantId])).rows[0]);

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_trash_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_trash_itest');
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  await pool.query('DELETE FROM tenants WHERE id=$1', [tenantId]);
  await pool.query('DELETE FROM jobs');
  await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Trash tests',now())", [tenantId]);
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES($2,$1,'human','Writer','writer')", [tenantId, actorId]);
  await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES('trash-grant',$1,'writer','owner')", [tenantId]);
});
afterAll(async () => { await pool.end(); await admin.query('DROP DATABASE IF EXISTS taskoid_trash_itest'); await admin.end(); });

describe('US-019 trash', () => {
  it('deleted task disappears from lists, appears in trash, restores with history intact', async () => {
    const parent = await task({ title: 'Parent' });
    const child = await task({ title: 'Child', parentId: parent.id });
    expect((await request(at(API_ROUTES.taskUpdate, parent.id), 'PATCH', { title: 'Parent renamed' })).status).toBe(200);
    const history = await eventsFor(parent.id);
    expect(history.map((event) => event.action)).toEqual(['task.create', 'task.update']);
    expect((await request(at(API_ROUTES.taskDelete, parent.id), 'DELETE', {}, { 'If-Match': '"1"' })).status).toBe(412);
    const deleted = await request(at(API_ROUTES.taskDelete, parent.id), 'DELETE', {}, { 'If-Match': '"2"' });
    expect(deleted.status).toBe(200);
    expect(deleted.headers.get('etag')).toBe('"3"');
    expect(await listIds()).not.toContain(parent.id);
    expect(await listIds()).not.toContain(child.id);
    expect((await request(at(API_ROUTES.taskGet, parent.id))).status).toBe(404);
    const trashed = await trash('?entityType=task');
    expect(trashed.items.map((item) => item.id).sort()).toEqual([parent.id, child.id].sort());
    expect(trashed.items.find((item) => item.id === parent.id)).toMatchObject({ entityType: 'task', name: 'Parent renamed', ref: parent.ref, deletedByActorId: encodePublicId('act', actorId), version: 3 });
    expect((await eventsFor(child.id)).map((event) => event.action)).toEqual(['task.create', 'task.delete']);
    const jobs = await pool.query("SELECT name, run_at > now() + interval '29 days' AS later FROM jobs");
    expect(jobs.rows).toEqual([{ name: 'trash.purge', later: true }]);

    const restored = await request(at(API_ROUTES.taskRestore, parent.ref), 'POST', {});
    expect(restored.status).toBe(200);
    expect((await data(restored, taskCreateOutputSchema)).task).toMatchObject({ id: parent.id, ref: parent.ref, title: 'Parent renamed', version: 4 });
    expect((await listIds()).sort()).toEqual([parent.id, child.id].sort());
    expect((await trash()).items).toEqual([]);
    const after = await eventsFor(parent.id);
    expect(after.slice(0, history.length)).toEqual(history);
    expect(after.slice(history.length).map((event) => event.action)).toEqual(['task.delete', 'task.restore']);
    expect(await (await request(at(API_ROUTES.taskRestore, parent.id), 'POST', {})).json()).toMatchObject({ code: 'conflict', details: { reason: 'not_trashed' } });
  });

  it('rejects malformed JSON bodies instead of treating them as empty', async () => {
    const kept = await task({ title: 'Kept' });
    const raw = (path: string, method: string) => app.request(path, { method, headers, body: '{' });
    for (const [path, method] of [[at(API_ROUTES.taskDelete, kept.id), 'DELETE'], [at(API_ROUTES.taskRestore, kept.id), 'POST'], [API_ROUTES.tasksBulk.path, 'POST'], [at(API_ROUTES.auditRevert, (await lastEvent(kept.id)).id), 'POST']] as const) {
      const response = await raw(path, method);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: 'validation', detail: 'Invalid JSON' });
    }
    expect(await listIds()).toContain(kept.id);
    expect((await app.request(at(API_ROUTES.taskDelete, kept.id), { method: 'DELETE', headers: { 'x-tenant': tenantId } })).status).toBe(200);
  });

  it('refuses a child restore while its parent is trashed and gives a taken ref a new number', async () => {
    const project = await data(await request(API_ROUTES.projectCreate.path, 'POST', { key: 'OLD', name: 'Old' }), projectWireSchema);
    const parent = await task({ title: 'Parent', projectId: project.id });
    const child = await task({ title: 'Child', projectId: project.id, parentId: parent.id });
    expect((await request(at(API_ROUTES.taskDelete, child.id), 'DELETE', {})).status).toBe(200);
    expect((await request(at(API_ROUTES.taskDelete, parent.id), 'DELETE', {})).status).toBe(200);
    expect(await (await request(at(API_ROUTES.taskRestore, child.id), 'POST', {})).json()).toMatchObject({ code: 'conflict', details: { reason: 'parent_trashed' } });
    expect((await request(at(API_ROUTES.projectUpdate, project.id), 'PATCH', { key: 'NEW' })).status).toBe(200);
    expect((await data(await request(at(API_ROUTES.taskRestore, parent.id), 'POST', {}), taskCreateOutputSchema)).task).toMatchObject({ id: parent.id, ref: 'NEW-3' });
    expect((await data(await request(at(API_ROUTES.taskRestore, child.id), 'POST', {}), taskCreateOutputSchema)).task).toMatchObject({ id: child.id, ref: 'NEW-4', parentId: parent.id });
    expect((await task({ title: 'Next', projectId: project.id })).ref).toBe('NEW-5');
  });

  it('gives a restored task a new ref when a live task holds its ref in the same project', async () => {
    const trashedTask = await task({ title: 'Trashed' });
    const squatter = await task({ title: 'Squatter' });
    expect((await request(at(API_ROUTES.taskDelete, trashedTask.id), 'DELETE', {})).status).toBe(200);
    await pool.query('UPDATE tasks SET ref=$1 WHERE id=$2', [trashedTask.ref, decodePublicId('tsk', squatter.id)]);
    const restored = (await data(await request(at(API_ROUTES.taskRestore, trashedTask.id), 'POST', {}), taskCreateOutputSchema)).task;
    expect(restored.id).toBe(trashedTask.id);
    expect(restored.ref).not.toBe(trashedTask.ref);
    expect(restored.ref).toMatch(new RegExp('^' + trashedTask.ref.split('-')[0] + '-[0-9]+$'));
  });

  it('keeps a trashed task external refs reserved until it is restored or purged', async () => {
    const imported = await task({ title: 'Imported', externalRefs: [{ source: 'gh', id: '9' }] });
    expect((await request(at(API_ROUTES.taskDelete, imported.id), 'DELETE', {})).status).toBe(200);
    const duplicate = await request(API_ROUTES.tasksCreate.path, 'POST', { title: 'Re-import', externalRefs: [{ source: 'gh', id: '9' }] });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toMatchObject({ code: 'conflict', details: { reason: 'external_ref_trashed' } });
    expect((await request(at(API_ROUTES.taskRestore, imported.id), 'POST', {})).status).toBe(200);
    expect((await task({ title: 'Re-import', externalRefs: [{ source: 'gh', id: '9' }] })).id).toBe(imported.id);
    expect((await pool.query('SELECT count(*)::int AS count FROM tasks WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ count: 1 }]);
  });

  it('fails a restore whose project is gone and restores projects and labels', async () => {
    const project = await data(await request(API_ROUTES.projectCreate.path, 'POST', { key: 'GONE', name: 'Gone' }), projectWireSchema);
    const orphan = await task({ title: 'Orphan', projectId: project.id });
    expect((await request(at(API_ROUTES.taskDelete, orphan.id), 'DELETE', {})).status).toBe(200);
    expect((await request(at(API_ROUTES.projectDelete, project.id), 'DELETE', {})).status).toBe(200);
    expect(await (await request(at(API_ROUTES.taskRestore, orphan.id), 'POST', {})).json()).toMatchObject({ code: 'conflict', details: { reason: 'project_deleted' } });
    expect((await trash('?entityType=project')).items).toEqual([expect.objectContaining({ id: project.id, name: 'Gone', ref: 'GONE' })]);
    const restoredProject = await request(at(API_ROUTES.projectRestore, project.id), 'POST', {});
    expect(restoredProject.status).toBe(200);
    expect(await data(restoredProject, projectWireSchema)).toMatchObject({ id: project.id, version: 3 });
    expect((await request(at(API_ROUTES.taskRestore, orphan.id), 'POST', {})).status).toBe(200);

    const label = await data(await request(API_ROUTES.labelCreate.path, 'POST', { name: 'Keep' }), labelWireSchema);
    expect((await request(at(API_ROUTES.labelDelete, label.id), 'DELETE', {})).status).toBe(200);
    expect((await request(API_ROUTES.labelCreate.path, 'POST', { name: 'keep' })).status).toBe(200);
    expect(await (await request(at(API_ROUTES.labelRestore, label.id), 'POST', {})).json()).toMatchObject({ code: 'conflict' });
    expect((await trash('?entityType=label&limit=1')).items).toEqual([expect.objectContaining({ id: label.id, entityType: 'label', ref: null })]);
    expect((await events()).filter((event) => event.action === 'project.restore')).toHaveLength(1);
  });

  it('commits the purge job in the same statement as the delete and rolls both back together', async () => {
    const doomed = await task({ title: 'Rolled back' });
    const previous = z.object({ seq: z.string() }).parse((await pool.query('SELECT seq::text FROM audit_counters WHERE tenant_id=$1', [tenantId])).rows[0]);
    await pool.query('UPDATE audit_counters SET seq=0 WHERE tenant_id=$1', [tenantId]);
    try {
      expect((await request(at(API_ROUTES.taskDelete, doomed.id), 'DELETE', {})).status).toBe(500);
      expect((await pool.query('SELECT count(*)::int AS count FROM jobs')).rows).toEqual([{ count: 0 }]);
      expect(await listIds()).toContain(doomed.id);
    } finally {
      await pool.query('UPDATE audit_counters SET seq=$1 WHERE tenant_id=$2', [previous.seq, tenantId]);
    }
    expect((await request(at(API_ROUTES.taskDelete, doomed.id), 'DELETE', {})).status).toBe(200);
    expect((await pool.query('SELECT count(*)::int AS count FROM jobs')).rows).toEqual([{ count: 1 }]);
  });

  it('pages the trash newest first with an opaque cursor', async () => {
    const ids: string[] = [];
    for (const title of ['One', 'Two', 'Three']) {
      const created = await task({ title });
      expect((await request(at(API_ROUTES.taskDelete, created.id), 'DELETE', {})).status).toBe(200);
      ids.push(created.id);
    }
    const first = await trash('?limit=2');
    expect(first.items.map((item) => item.id)).toEqual([ids[2], ids[1]]);
    expect(first.nextCursor).not.toBeNull();
    const second = await trash('?limit=2&cursor=' + first.nextCursor);
    expect(second.items.map((item) => item.id)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
    expect((await request(API_ROUTES.trash.path + '?entityType=invalid')).status).toBe(400);
  });

  it('purge removes only >30-day trash and keeps audit events', async () => {
    const old = await task({ title: 'Old trash', externalRefs: [{ source: 'gh', id: 'old' }] });
    const recent = await task({ title: 'Recent trash' });
    const live = await task({ title: 'Live' });
    for (const id of [old.id, recent.id]) expect((await request(at(API_ROUTES.taskDelete, id), 'DELETE', {})).status).toBe(200);
    const label = await data(await request(API_ROUTES.labelCreate.path, 'POST', { name: 'Old label' }), labelWireSchema);
    expect((await request(at(API_ROUTES.labelDelete, label.id), 'DELETE', {})).status).toBe(200);
    await pool.query("UPDATE tasks SET deleted_at = now() - interval '31 days' WHERE id = $1", [decodePublicId('tsk', old.id)]);
    await pool.query("UPDATE labels SET deleted_at = now() - interval '31 days' WHERE id = $1", [decodePublicId('lbl', label.id)]);
    const project = await data(await request(API_ROUTES.projectCreate.path, 'POST', { key: 'PURGE', name: 'Old project' }), projectWireSchema);
    expect((await request(at(API_ROUTES.projectDelete, project.id), 'DELETE', {})).status).toBe(200);
    await pool.query("UPDATE projects SET deleted_at = now() - interval '31 days' WHERE id = $1", [decodePublicId('prj', project.id)]);
    const auditBefore = (await events()).length;
    const version = async () => z.object({ v: z.number() }).parse((await pool.query('SELECT catalog_version AS v FROM tenants WHERE id=$1', [tenantId])).rows[0]).v;
    const revision = await version();
    expect(await purge()).toEqual({ tasks: 1, projects: 1, labels: 1, epics: 0, comments: 0 });
    expect(await version()).toBe(revision + 1);
    expect((await pool.query('SELECT count(*)::int AS count FROM task_external_refs WHERE tenant_id=$1', [tenantId])).rows).toEqual([{ count: 0 }]);
    expect((await pool.query('SELECT count(*)::int AS count FROM statuses WHERE project_id=$1', [decodePublicId('prj', project.id)])).rows).toEqual([{ count: 0 }]);
    const remaining = (await pool.query('SELECT id FROM tasks WHERE tenant_id=$1', [tenantId])).rows.map((row) => encodePublicId('tsk', z.object({ id: z.string() }).parse(row).id));
    expect(remaining.sort()).toEqual([recent.id, live.id].sort());
    expect((await events()).length).toBe(auditBefore);
    expect((await eventsFor(old.id)).map((event) => event.action)).toEqual(['task.create', 'task.delete']);
  });

  it('purge keeps an old trashed parent while a recent trashed child still references it', async () => {
    const parent = await task({ title: 'Old parent' });
    const child = await task({ title: 'Recent child', parentId: parent.id });
    expect((await request(at(API_ROUTES.taskDelete, child.id), 'DELETE', {})).status).toBe(200);
    expect((await request(at(API_ROUTES.taskDelete, parent.id), 'DELETE', {})).status).toBe(200);
    await pool.query("UPDATE tasks SET deleted_at = now() - interval '40 days' WHERE id = $1", [decodePublicId('tsk', parent.id)]);
    expect(await purge()).toEqual({ tasks: 0, projects: 0, labels: 0, epics: 0, comments: 0 });
    await pool.query("UPDATE tasks SET deleted_at = now() - interval '35 days' WHERE id = $1", [decodePublicId('tsk', child.id)]);
    expect(await purge()).toEqual({ tasks: 2, projects: 0, labels: 0, epics: 0, comments: 0 });
  });
});

describe('US-018 audit revert', () => {
  it('revert of an unchanged entity restores it', async () => {
    const created = await task({ title: 'Original', priority: 2 });
    expect((await request(at(API_ROUTES.taskUpdate, created.id), 'PATCH', { title: 'Changed', priority: 1 })).status).toBe(200);
    const update = await lastEvent(created.id);
    const before = await counts();
    expect((await revert(update.id, '?dryRun=true')).status).toBe(200);
    expect(await counts()).toEqual(before);
    const key = randomUUID();
    const response = await revert(update.id, '', { 'Idempotency-Key': key });
    expect(response.status).toBe(200);
    const body = await response.text();
    const reverted = auditRevertWriteOutputSchema.parse(z.object({ data: z.unknown() }).parse(JSON.parse(body)).data);
    expect(reverted).toMatchObject({ revertedEventId: update.id, entityType: 'task', entity: { id: created.id, title: 'Original', priority: 2, version: 3 } });
    const replay = await revert(update.id, '', { 'Idempotency-Key': key });
    expect(await replay.text()).toBe(body);
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
    const revertEvent = await lastEvent(created.id);
    expect(revertEvent).toMatchObject({ action: 'task.revert', revertedEventId: update.id, actorId: encodePublicId('act', actorId) });
    expect(revertEvent.changes).toEqual(expect.arrayContaining([{ field: 'title', before: 'Changed', after: 'Original' }]));
  });

  it('reverting a move restores the refs of the moved subtree, and reverting a delete restores the trashed subtree', async () => {
    const away = await data(await request(API_ROUTES.projectCreate.path, 'POST', { key: 'AWB', name: 'Away' }), projectWireSchema);
    const parent = await task({ title: 'Parent' });
    const child = await task({ title: 'Child', parentId: parent.id });
    const moved = await request(at(API_ROUTES.taskUpdate, parent.id), 'PATCH', { projectId: away.id });
    const move = z.object({ data: z.object({ auditEventId: z.string() }) }).parse(await moved.json()).data.auditEventId;
    expect(await lastEvent(child.id)).toMatchObject({ causeEventId: move });
    expect((await revert(move)).status).toBe(200);
    const readBack = async (id: string) => (await data(await request(at(API_ROUTES.taskGet, id)), taskCreateOutputSchema)).task;
    expect([await readBack(parent.id), await readBack(child.id)]).toEqual([
      expect.objectContaining({ ref: parent.ref, projectId: parent.projectId }), expect.objectContaining({ ref: child.ref, rank: child.rank, projectId: child.projectId }),
    ]);

    const deleted = await request(at(API_ROUTES.taskDelete, parent.id), 'DELETE', {});
    const removal = z.object({ data: z.object({ auditEventId: z.string() }) }).parse(await deleted.json()).data.auditEventId;
    expect((await revert(removal)).status).toBe(200);
    expect(await listIds()).toEqual(expect.arrayContaining([parent.id, child.id]));
  });

  it('revert of a changed entity returns conflict stale_revert', async () => {
    const created = await task({ title: 'First' });
    expect((await request(at(API_ROUTES.taskUpdate, created.id), 'PATCH', { title: 'Second' })).status).toBe(200);
    const first = await lastEvent(created.id);
    expect((await request(at(API_ROUTES.taskUpdate, created.id), 'PATCH', { title: 'Third' })).status).toBe(200);
    const before = await counts();
    const response = await revert(first.id);
    expect(response.status).toBe(409);
    expect(problemSchema.parse(await response.json())).toMatchObject({ code: 'conflict', details: { reason: 'stale_revert' } });
    expect(await counts()).toEqual(before);
  });

  it('refuses events older than seven days with stale_revert', async () => {
    const created = await task({ title: 'Aged' });
    const event = await lastEvent(created.id);
    deps.clock = { nowIso: () => new Date(Date.now() + 8 * 86_400_000).toISOString() };
    try {
      expect(await (await revert(event.id)).json()).toMatchObject({ code: 'conflict', details: { reason: 'stale_revert' } });
    } finally {
      deps.clock = { nowIso: now };
    }
    expect((await revert(event.id)).status).toBe(200);
    expect(await listIds()).not.toContain(created.id);
  });

  it('reverts deletes and catalog changes for projects, labels, statuses and sections', async () => {
    const created = await task({ title: 'Undo me' });
    expect((await request(at(API_ROUTES.taskDelete, created.id), 'DELETE', {})).status).toBe(200);
    expect((await revert((await lastEvent(created.id)).id)).status).toBe(200);
    expect(await listIds()).toContain(created.id);

    const project = await data(await request(API_ROUTES.projectCreate.path, 'POST', { key: 'REV', name: 'Before' }), projectWireSchema);
    expect((await request(at(API_ROUTES.projectUpdate, project.id), 'PATCH', { name: 'After' })).status).toBe(200);
    expect(await data(await revert((await lastEvent(project.id)).id), auditRevertWriteOutputSchema)).toMatchObject({ entityType: 'project', entity: { name: 'Before' } });

    const label = await data(await request(API_ROUTES.labelCreate.path, 'POST', { name: 'Temporary' }), labelWireSchema);
    expect((await revert((await lastEvent(label.id)).id)).status).toBe(200);
    expect((await trash('?entityType=label')).items.map((item) => item.id)).toContain(label.id);

    const section = await data(await request(API_ROUTES.sectionCreate.path, 'POST', { projectId: project.id, name: 'Lane' }), sectionWireSchema);
    expect((await request(at(API_ROUTES.sectionDelete, section.id), 'DELETE', {})).status).toBe(200);
    const sectionRevert = await revert((await lastEvent(section.id)).id);
    expect(sectionRevert.status, await sectionRevert.clone().text()).toBe(200);
    expect((await request(at(API_ROUTES.sectionGet, section.id))).status).toBe(200);
    const createdAt = await pool.query("SELECT to_char(created_at AT TIME ZONE 'UTC', 'US') AS micros FROM sections WHERE id=$1", [decodePublicId('sec', section.id)]);
    expect(z.object({ micros: z.string() }).parse(createdAt.rows[0]).micros).toMatch(/000$/);

    const statuses = await data(await request(API_ROUTES.statuses.path + '?projectId=' + project.id), z.object({ items: z.array(statusWireSchema) }));
    const review = statuses.items.find((status) => status.name === 'Review');
    if (!review) throw new Error('Missing Review status');
    expect((await request(at(API_ROUTES.statusDelete, review.id), 'DELETE', {})).status).toBe(200);
    const statusDelete = await lastEvent(review.id);
    expect((await revert(statusDelete.id)).status).toBe(200);
    expect(await data(await request(at(API_ROUTES.statusGet, review.id)), statusWireSchema)).toMatchObject({ id: review.id, name: 'Review', category: 'started' });
    expect((await revert(statusDelete.id)).status).toBe(409);
  });
});

describe('US-023 bulk', () => {
  const bulk = (body: unknown, suffix = '', extra: Record<string, string> = {}) => request(API_ROUTES.tasksBulk.path + suffix, 'POST', body, extra);

  it('a bulk of 50 ops is atomic; partial mode returns per-op results by clientItemId; dryRun writes nothing', async () => {
    const existing = await task({ title: 'Existing' });
    const ops = [
      ...Array.from({ length: 47 }, (_, i) => ({ clientItemId: 'c' + i, op: 'create', input: { title: 'Bulk ' + i } })),
      { clientItemId: 'u', op: 'update', id: existing.id, input: { title: 'Bulk updated' } },
      { clientItemId: 'done', op: 'complete', id: existing.ref },
      { clientItemId: 'bad', op: 'update', id: existing.id, input: { title: '' } },
    ];
    expect(ops).toHaveLength(50);
    const before = await counts();
    const rejected = await bulk({ ops });
    expect(rejected.status).toBe(400);
    expect(problemSchema.parse(await rejected.json())).toMatchObject({ code: 'validation', details: { errors: [{ clientItemId: 'bad', op: 'update', problem: { code: 'validation' } }] } });
    expect(await counts()).toEqual(before);

    const valid = ops.slice(0, 49);
    const preview = await bulk({ ops: valid }, '?dryRun=true', { 'Idempotency-Key': randomUUID() });
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ ok: true, data: { dryRun: true, result: { mode: 'atomic' } } });
    expect(await counts()).toEqual(before);

    const key = randomUUID();
    const applied = await bulk({ ops: valid }, '', { 'Idempotency-Key': key });
    expect(applied.status).toBe(200);
    const body = await applied.text();
    const result = taskBulkOutputSchema.parse(z.object({ data: z.unknown() }).parse(JSON.parse(body)).data);
    expect(result.results).toHaveLength(49);
    expect(result.results.every((r) => r.ok)).toBe(true);
    expect(result.results.find((r) => r.clientItemId === 'done')).toMatchObject({ ok: true, task: { id: existing.id, title: 'Bulk updated', statusCategory: 'completed' } });
    const afterApply = await counts();
    expect(afterApply).toEqual({ tasks: before.tasks + 47, audit: before.audit + 48, receipts: before.receipts + 1 });
    const replay = await bulk({ ops: valid }, '', { 'Idempotency-Key': key });
    expect(await replay.text()).toBe(body);
    expect(await counts()).toEqual(afterApply);
    expect((await eventsFor(existing.id)).map((event) => event.action)).toEqual(['task.create', 'task.completed']);

    const partial = await bulk({ mode: 'partial', ops: [
      { clientItemId: 'p1', op: 'create', input: { title: 'Partial one' } },
      { clientItemId: 'p2', op: 'update', id: 'INB-9999', input: { title: 'Missing' } },
      { clientItemId: 'p3', op: 'delete', id: existing.id },
    ] });
    expect(partial.status).toBe(200);
    const partialResult = await data(partial, taskBulkOutputSchema);
    expect(Object.fromEntries(partialResult.results.map((r) => [r.clientItemId, r.ok ? 'ok' : r.problem.code]))).toEqual({ p1: 'ok', p2: 'not_found', p3: 'ok' });
    expect(await counts()).toMatchObject({ tasks: afterApply.tasks + 1, audit: afterApply.audit + 2 });
    expect(await listIds()).not.toContain(existing.id);
  });

  it('refuses a bulk update that takes another task external ref', async () => {
    await task({ title: 'Owner', externalRefs: [{ source: 'gh', id: '7' }] });
    const other = await task({ title: 'Other' });
    const before = await counts();
    const response = await bulk({ ops: [{ clientItemId: 'steal', op: 'update', id: other.id, input: { externalRefs: [{ source: 'gh', id: '7' }] } }] });
    expect(response.status).toBe(409);
    expect(problemSchema.parse(await response.json())).toMatchObject({ code: 'conflict', details: { errors: [{ clientItemId: 'steal', problem: { code: 'conflict' } }] } });
    expect(await counts()).toEqual(before);
  });

  it('replays a bulk that changed nothing under its Idempotency-Key', async () => {
    const key = randomUUID();
    const ops = { mode: 'partial', ops: [{ clientItemId: 'late', op: 'complete', id: 'INB-1' }] };
    const first = await bulk(ops, '', { 'Idempotency-Key': key });
    expect(first.status).toBe(200);
    const body = await first.text();
    await task({ title: 'Now INB-1 exists' });
    const retry = await bulk(ops, '', { 'Idempotency-Key': key });
    expect(await retry.text()).toBe(body);
    expect(retry.headers.get('Idempotent-Replayed')).toBe('true');
  });

  it('rejects more than 50 ops, duplicate clientItemIds and an empty bulk with 400', async () => {
    const ops = Array.from({ length: 51 }, (_, i) => ({ clientItemId: 'x' + i, op: 'create', input: { title: 'Too many' } }));
    const before = await counts();
    expect((await bulk({ ops })).status).toBe(400);
    expect((await bulk({ ops: [ops[0], ops[0]] })).status).toBe(400);
    expect((await bulk({ ops: [] })).status).toBe(400);
    expect(await counts()).toEqual(before);
  });

  it('sequences ops on one task into one audit event and restores a task deleted earlier in the bulk', async () => {
    const target = await task({ title: 'Sequenced' });
    const result = await data(await bulk({ ops: [
      { clientItemId: 'a', op: 'update', id: target.id, input: { title: 'Step one' } },
      { clientItemId: 'b', op: 'delete', id: target.id },
      { clientItemId: 'c', op: 'restore', id: target.id },
    ] }), taskBulkOutputSchema);
    expect(result.results.map((r) => r.ok)).toEqual([true, true, true]);
    expect((await data(await request(at(API_ROUTES.taskGet, target.id)), taskCreateOutputSchema)).task).toMatchObject({ title: 'Step one', version: 4 });
    expect((await eventsFor(target.id)).map((event) => event.action)).toEqual(['task.create', 'task.update']);
  });

  it('reverts a bulk edit-and-delete but answers revert_unsupported for a bulk move-across-projects-and-delete', async () => {
    const away = await data(await request(API_ROUTES.projectCreate.path, 'POST', { key: 'AWY', name: 'Away' }), projectWireSchema);
    const edited = await task({ title: 'Edited' });
    const moved = await task({ title: 'Moved' });
    expect((await bulk({ ops: [
      { clientItemId: 'edit', op: 'update', id: edited.id, input: { title: 'Changed' } },
      { clientItemId: 'drop-edit', op: 'delete', id: edited.id },
      { clientItemId: 'move', op: 'update', id: moved.id, input: { projectId: away.id } },
      { clientItemId: 'drop-move', op: 'delete', id: moved.id },
    ] })).status).toBe(200);
    const unsupported = await revert((await lastEvent(moved.id)).id);
    expect(unsupported.status).toBe(409);
    expect(problemSchema.parse(await unsupported.json())).toMatchObject({ code: 'conflict', details: { reason: 'revert_unsupported' } });
    expect((await trash('?entityType=task')).items.map((item) => item.id)).toContain(moved.id);
    expect((await revert((await lastEvent(edited.id)).id)).status).toBe(200);
    expect((await data(await request(at(API_ROUTES.taskGet, edited.id)), taskCreateOutputSchema)).task).toMatchObject({ title: 'Edited' });
  });
});
