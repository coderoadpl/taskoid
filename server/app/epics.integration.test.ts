import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Hono } from 'hono';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { decodePublicId, encodePublicId, TASK_ESTIMATE_MAX, type Identity } from '@taskoid/domain';
import {
  API_ROUTES, auditPageSchema, auditRevertOutputSchema, epicsListOutputSchema, epicWireSchema, epicWriteResultSchema, projectWireSchema,
  taskBulkOutputSchema, taskCreateOutputSchema, tasksListOutputSchema, trashPageSchema,
} from '@taskoid/contract';
import { revertAudit } from '#core/index.js';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createEpicRepository } from '#adapters/db/epics-repository.js';
import { createSyncSnapshotReader } from '#adapters/db/sync-snapshot-repository.js';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createMaintenanceRepository, createTrashRepository } from '#adapters/db/trash-repository.js';
import { createTenantRepository, createTenantAccessReader, createTenantDomainRepository } from '#adapters/db/repositories.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import * as schema from '#adapters/db/schema.js';
import { baseDeps } from './testing.js';
import { buildApp } from './app.js';
import { registerEpicRoutes } from './epic-routes.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_epics_itest';
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const deps = baseDeps();
deps.ids = createUuidV7Generator();
deps.catalog = createProjectCatalog(db); deps.tasks = createTaskRepository(db); deps.epics = createEpicRepository(db); deps.workspaces = createWorkspaceRepository(db);
deps.audit = createAuditRepository(db); deps.trash = createTrashRepository(db); deps.maintenance = createMaintenanceRepository(db);
deps.tenants = createTenantRepository(db); deps.tenantAccess = createTenantAccessReader(db); deps.tenantDomains = createTenantDomainRepository(db);
deps.authPort = { getAuthenticatedUser: async () => ({ userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, sessionId: 'test-session' }) };
deps.clock = { nowIso: () => new Date().toISOString() };
const app = buildApp(deps);
const tenantId = 'epic-tests';
const otherTenant = 'epic-other';
const actorId = '019b0000-0000-7000-8000-0000000e0001';
const headers = { 'x-tenant': tenantId, 'content-type': 'application/json' };
const request = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) =>
  app.request(path, { method, headers: { ...headers, ...extra }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const at = (route: { path: string }, id: string) => route.path.replace(':id', id);
const json = async (response: Response): Promise<unknown> => response.json();
const data = async <T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> => {
  const body = await json(response);
  const parsed = z.object({ ok: z.literal(true), data: z.unknown() }).safeParse(body);
  if (!parsed.success) throw new Error(JSON.stringify(body));
  return schema.parse(parsed.data.data);
};
const project = async (key: string) => data(await request(API_ROUTES.projectCreate.path, 'POST', { key, name: key }), projectWireSchema);
const task = async (input: Record<string, unknown>) => (await data(await request(API_ROUTES.tasksCreate.path, 'POST', input), taskCreateOutputSchema)).task;
const patchTask = (id: string, body: unknown) => request(at(API_ROUTES.taskUpdate, id), 'PATCH', body);
const getTask = async (id: string) => (await data(await request(at(API_ROUTES.taskGet, id)), taskCreateOutputSchema.extend({ labels: z.array(z.unknown()) }))).task;
const epicOf = async (id: string) => (await getTask(id)).epicId;
const createEpic = async (input: Record<string, unknown> = { name: 'Launch hosted beta' }) => (await data(await request(API_ROUTES.epicCreate.path, 'POST', input), epicWriteResultSchema)).epic;
const epicWrite = (route: { path: string }, id: string, body: unknown = {}, extra: Record<string, string> = {}, method = 'POST') => request(at(route, id), method, body, extra);
const getEpic = async (id: string) => data(await request(at(API_ROUTES.epicGet, id)), epicWireSchema);
const events = async () => (await data(await request(API_ROUTES.audit.path + '?limit=200'), auditPageSchema)).items;
const eventsFor = async (id: string) => (await events()).filter((event) => event.entityId === id);
const lastEvent = async (id: string) => {
  const event = (await eventsFor(id)).at(-1);
  if (!event) throw new Error('Missing audit event for ' + id);
  return event;
};
const revert = (eventId: string, query = '') => request(at(API_ROUTES.auditRevert, eventId) + query, 'POST', {});
const listByEpic = async (epicId: string) => (await data(await request(API_ROUTES.tasks.path + '?epicId=' + epicId), tasksListOutputSchema)).items.map((t) => t.id).sort();
const counts = async () => z.object({ epics: z.number(), audit: z.number(), linked: z.number(), groups: z.number() }).parse((await pool.query(`SELECT
  (SELECT count(*)::int FROM epics WHERE tenant_id=$1) AS epics, (SELECT count(*)::int FROM audit_events WHERE tenant_id=$1) AS audit,
  (SELECT count(*)::int FROM tasks WHERE tenant_id=$1 AND epic_id IS NOT NULL) AS linked, (SELECT count(*)::int FROM epic_detachments WHERE tenant_id=$1) AS groups`, [tenantId])).rows[0]);

const identity = (patch: Partial<Identity> = {}): Identity => ({
  userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, tenantId, tenantSlug: tenantId, tenantName: 'Epic tests', staffRole: 'owner', memberId: null,
  actor: { id: actorId, tenantId, userId: 'writer', displayName: 'Writer', kind: 'human', agentKind: null, hostLabel: null, color: 'gray', disabledAt: null }, ...patch,
});
const restricted = (patch: Partial<Identity>) => {
  const scoped = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
  scoped.use('*', async (c, next) => { c.set('identity', identity(patch)); c.set('sessionId', 'test-session'); await next(); });
  registerEpicRoutes(scoped, deps);
  return (path: string, method = 'POST', body: unknown = {}) => scoped.request(path, { method, headers: { 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
};
const writeRequest = { requestId: 'revert', source: 'api' as const, host: null, sessionId: 'test-session', actorUserId: 'writer', principal: 'user:writer', idempotencyKey: null, requestHash: 'revert', dryRun: false };

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_epics_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_epics_itest');
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  await pool.query('DELETE FROM tenants WHERE id = ANY($1)', [[tenantId, otherTenant]]);
  for (const [id, actor] of [[tenantId, actorId], [otherTenant, '019b0000-0000-7000-8000-0000000e0002']] as const) {
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Epic tests',$2)", [id, '2026-07-01T00:00:00.000Z']);
    await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES($2,$1,'human','Writer','writer')", [id, actor]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1 || '-grant',$1,'writer','owner')", [id]);
  }
});
afterAll(async () => { await pool.end(); await admin.query('DROP DATABASE IF EXISTS taskoid_epics_itest'); await admin.end(); });

describe('US-092 epics API', () => {
  it('sums maximum root task estimates in epic progress and the sync snapshot', async () => {
    const points = await data(await request(API_ROUTES.projectCreate.path, 'POST', {
      key: 'PTS', name: 'Points', estimateScheme: 'points',
    }), projectWireSchema);
    const epic = await createEpic();
    const rootInput = { projectId: points.id, epicId: epic.id, estimate: TASK_ESTIMATE_MAX };
    const root = await task({ title: 'First root', ...rootInput });
    await task({ title: 'Second root', ...rootInput });
    await task({ title: 'Child', projectId: points.id, parentId: root.id, estimate: TASK_ESTIMATE_MAX });
    const bucket = {
      epicId: z.uuid().parse(decodePublicId('epc', epic.id)), root: true, pointsScheme: true, statusCategory: root.statusCategory,
      count: 2, estimate: 2 * TASK_ESTIMATE_MAX, unestimated: 0,
    };

    expect(await deps.epics.progress(tenantId, [bucket.epicId], null)).toEqual([bucket]);
    const snapshot = await createSyncSnapshotReader(db).read(tenantId, {
      projectIds: null, workspace: true, projects: true, statuses: true, sections: true, labels: true,
      tasks: true, epics: true, comments: true, sensitive: true,
    });
    expect(snapshot).toMatchObject({ epicBuckets: [bucket] });
    const list = await data(await request(API_ROUTES.epics.path), epicsListOutputSchema);
    expect(list.items).toMatchObject([{ id: epic.id, progress: { points: { total: bucket.estimate, completed: 0, unestimated: 0 } } }]);
  });

  it('creates E-1 with an ETag, replays an idempotent create once, refuses a stale If-Match and previews without writing', async () => {
    const created = await request(API_ROUTES.epicCreate.path, 'POST', { name: 'Launch hosted beta', targetOn: '2026-12-12' }, { 'Idempotency-Key': 'epic-create-1' });
    expect(created.status).toBe(200);
    expect(created.headers.get('etag')).toBe('"1"');
    const first = await data(created, epicWriteResultSchema);
    expect(first.epic).toMatchObject({ ref: 'E-1', name: 'Launch hosted beta', state: 'planned', color: 'gray', targetOn: '2026-12-12', version: 1,
      progress: { total: 0, notStarted: 0, started: 0, completed: 0, cancelled: 0, percent: null, points: null } });
    const replay = await request(API_ROUTES.epicCreate.path, 'POST', { name: 'Launch hosted beta', targetOn: '2026-12-12' }, { 'Idempotency-Key': 'epic-create-1' });
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect((await data(replay, epicWriteResultSchema)).epic.id).toBe(first.epic.id);
    expect((await counts()).epics).toBe(1);
    expect(await getEpic('e-1')).toMatchObject({ id: first.epic.id, ref: 'E-1' });
    for (const ref of ['E-2147483647', 'E-2147483648', 'E-' + '9'.repeat(30)]) expect(await json(await request(at(API_ROUTES.epicGet, ref)))).toMatchObject({ code: 'not_found' });
    expect((await request(at(API_ROUTES.epicGet, first.epic.id))).headers.get('etag')).toBe('"1"');

    const stale = await epicWrite(API_ROUTES.epicUpdate, first.epic.id, { name: 'Renamed' }, { 'If-Match': '"9"' }, 'PATCH');
    expect(stale.status).toBe(412);
    expect(await json(stale)).toMatchObject({ code: 'precondition_failed', details: { current: { id: first.epic.id, version: 1 } } });
    const renamed = await epicWrite(API_ROUTES.epicUpdate, 'E-1', { name: 'Renamed', description: '## Scope' }, { 'If-Match': '"1"' }, 'PATCH');
    expect(renamed.headers.get('etag')).toBe('"2"');
    expect((await data(renamed, epicWriteResultSchema)).epic).toMatchObject({ name: 'Renamed', description: '## Scope', version: 2 });
    expect(await json(await epicWrite(API_ROUTES.epicUpdate, first.epic.id, { startOn: '2026-12-13' }, {}, 'PATCH'))).toMatchObject({ code: 'validation' });

    const before = await counts();
    const preview = await request(API_ROUTES.epicCreate.path + '?dryRun=true', 'POST', { name: 'Preview' });
    expect(preview.headers.get('etag')).toBeNull();
    expect(await json(preview)).toMatchObject({ ok: true, data: { dryRun: true, result: { epic: { ref: 'E-2' } } } });
    expect(await counts()).toEqual(before);
    expect((await createEpic({ name: 'Second' })).ref).toBe('E-2');
    const list = await data(await request(API_ROUTES.epics.path + '?limit=1'), epicsListOutputSchema);
    expect(list.items.map((e) => e.ref)).toEqual(['E-1']);
    const next = await data(await request(API_ROUTES.epics.path + '?limit=1&cursor=' + (list.nextCursor ?? '')), epicsListOutputSchema);
    expect(next.items.map((e) => e.ref)).toEqual(['E-2']);
    expect((await data(await request(API_ROUTES.epics.path + '?state=active'), epicsListOutputSchema)).items).toEqual([]);
    expect(await json(await request(API_ROUTES.epicCreate.path, 'POST', { name: 'Dated', startOn: '2026-12-10', targetOn: '2026-12-01' }))).toMatchObject({ code: 'validation' });
    expect(await json(await request(API_ROUTES.epicCreate.path, 'POST', { name: 'Year zero', targetOn: '0000-01-01' }))).toMatchObject({ code: 'validation' });
    expect(await json(await epicWrite(API_ROUTES.epicUpdate, first.epic.id, { startOn: '0000-01-01' }, {}, 'PATCH'))).toMatchObject({ code: 'validation' });
    expect((await data(await request(API_ROUTES.epicCreate.path, 'POST', { name: 'Year one', startOn: '0001-01-01', targetOn: '9999-12-31' }), epicWriteResultSchema)).epic).toMatchObject({ startOn: '0001-01-01', targetOn: '9999-12-31' });
  });

  it('links tasks from two projects, rejects a subtask epicId and keeps the subtree on its root epic', async () => {
    const [tkd, web] = [await project('TKD'), await project('WEB')];
    const epic = await createEpic();
    const other = await createEpic({ name: 'Other' });
    const api = await task({ title: 'Billing API', projectId: tkd.id, epicId: epic.id });
    const page = await task({ title: 'Pricing page', projectId: web.id, epicId: epic.id });
    const sub = await task({ title: 'Webhook', projectId: tkd.id, parentId: api.id });
    const leaf = await task({ title: 'Retry', projectId: tkd.id, parentId: sub.id });
    expect(sub.epicId).toBe(epic.id);
    expect(leaf.epicId).toBe(epic.id);
    expect(await listByEpic(epic.id)).toEqual([api.id, page.id, sub.id, leaf.id].sort());
    expect(await json(await request(API_ROUTES.tasksCreate.path, 'POST', { title: 'Bad', projectId: tkd.id, parentId: api.id, epicId: epic.id }))).toMatchObject({ code: 'validation', details: { fieldErrors: { epicId: [expect.any(String)] } } });
    expect(await json(await request(API_ROUTES.tasksCreate.path, 'POST', { title: 'Null', projectId: tkd.id, parentId: api.id, epicId: null }))).toMatchObject({ code: 'validation', details: { fieldErrors: { epicId: [expect.any(String)] } } });
    const bulkNull = await data(await request(API_ROUTES.tasksBulk.path, 'POST', { mode: 'partial', ops: [{ clientItemId: 'child', op: 'create', input: { title: 'Null', projectId: tkd.id, parentId: api.id, epicId: null } }] }), taskBulkOutputSchema);
    expect(bulkNull.results).toMatchObject([{ ok: false, problem: { code: 'validation' } }]);
    expect(await json(await patchTask(sub.id, { epicId: other.id }))).toMatchObject({ code: 'validation' });
    expect(await json(await patchTask(sub.id, { epicId: null }))).toMatchObject({ code: 'validation' });
    expect(await json(await request(API_ROUTES.tasksCreate.path, 'POST', { title: 'Lost', epicId: encodePublicId('epc', '019b0000-0000-7000-8000-00000000dead') }))).toMatchObject({ code: 'not_found' });

    const subEvents = (await eventsFor(sub.id)).length;
    expect((await patchTask(api.id, { epicId: other.id })).status).toBe(200);
    expect([await epicOf(api.id), await epicOf(sub.id), await epicOf(leaf.id)]).toEqual([other.id, other.id, other.id]);
    const retag = (await eventsFor(sub.id)).slice(subEvents);
    expect(retag).toHaveLength(1);
    expect(retag[0]?.changes.find((c) => c.field === 'epicId')).toEqual({ field: 'epicId', before: epic.id, after: other.id });
    expect((await eventsFor(leaf.id)).filter((e) => e.action !== 'task.create' && e.changes.some((c) => c.field === 'epicId'))).toHaveLength(1);

    const page2 = await task({ title: 'Docs', projectId: tkd.id, epicId: epic.id });
    expect((await patchTask(sub.id, { parentId: page2.id })).status).toBe(200);
    expect([await epicOf(sub.id), await epicOf(leaf.id)]).toEqual([epic.id, epic.id]);
    expect((await patchTask(sub.id, { parentId: null })).status).toBe(200);
    expect(await epicOf(sub.id)).toBe(epic.id);

    const leafEvents = (await eventsFor(leaf.id)).length;
    expect((await patchTask(sub.id, { projectId: web.id })).status).toBe(200);
    expect((await getTask(sub.id)).projectId).toBe(web.id);
    expect([await epicOf(sub.id), await epicOf(leaf.id)]).toEqual([epic.id, epic.id]);
    const moved = (await eventsFor(leaf.id)).slice(leafEvents);
    expect(moved).toHaveLength(1);
    expect(moved[0]?.changes.some((c) => c.field === 'epicId')).toBe(false);
    expect((await getEpic(epic.id)).version).toBe(1);
  });

  it('refuses to complete with open tasks, refuses links into a closed epic and previews a detaching complete without writing', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const open = await task({ title: 'Open', projectId: tkd.id, epicId: epic.id });
    const closedSub = await task({ title: 'Closed subtask', projectId: tkd.id, parentId: open.id });
    expect((await request(at(API_ROUTES.taskComplete, closedSub.id), 'POST', {})).status).toBe(200);
    const done = await task({ title: 'Done root', projectId: tkd.id, epicId: epic.id });
    expect((await request(at(API_ROUTES.taskComplete, done.id), 'POST', {})).status).toBe(200);
    expect((await getEpic(epic.id)).progress).toMatchObject({ total: 2, completed: 1, notStarted: 1, percent: 50 });

    expect(await json(await epicWrite(API_ROUTES.epicComplete, epic.id))).toMatchObject({ code: 'conflict', details: { reason: 'open_epic_tasks', openCount: 1 } });
    const before = await counts();
    const preview = await request(at(API_ROUTES.epicComplete, epic.id) + '?dryRun=true', 'POST', { openTasks: 'detach' });
    expect(preview.headers.get('etag')).toBeNull();
    const body = z.object({ data: z.object({ dryRun: z.literal(true), changes: z.array(z.object({ entity: z.string(), id: z.string(), field: z.string() })) }) }).parse(await json(preview));
    expect(body.data.changes.filter((c) => c.field === 'epicId').map((c) => c.id).sort()).toEqual([open.id, closedSub.id].sort());
    expect(body.data.changes.some((c) => c.id === done.id)).toBe(false);
    expect(await counts()).toEqual(before);

    const kept = await data(await epicWrite(API_ROUTES.epicComplete, epic.id, { openTasks: 'keep' }), epicWriteResultSchema);
    expect(kept.epic).toMatchObject({ state: 'completed', completedAt: expect.any(String) });
    expect(await listByEpic(epic.id)).toEqual([open.id, closedSub.id, done.id].sort());
    expect(await json(await patchTask(done.id, { epicId: null }))).toMatchObject({ ok: true });
    expect(await json(await patchTask(done.id, { epicId: epic.id }))).toMatchObject({ code: 'conflict', details: { reason: 'epic_closed' } });
    expect(await json(await request(API_ROUTES.tasksCreate.path, 'POST', { title: 'Late', epicId: epic.id }))).toMatchObject({ code: 'conflict', details: { reason: 'epic_closed' } });
    const child = await task({ title: 'Inherits closed', projectId: tkd.id, parentId: open.id });
    expect(child.epicId).toBe(epic.id);
    expect(await json(await epicWrite(API_ROUTES.epicStart, epic.id))).toMatchObject({ code: 'conflict', details: { reason: 'invalid_transition' } });
    expect((await data(await epicWrite(API_ROUTES.epicReopen, epic.id), epicWriteResultSchema)).epic.state).toBe('planned');
  });

  it('leaves an open root in a trashed project out of the open-task check, exactly as progress does', async () => {
    const [tkd, ops] = [await project('TKD'), await project('OPS')];
    const epic = await createEpic();
    const hidden = await task({ title: 'Backups', projectId: ops.id, epicId: epic.id });
    const done = await task({ title: 'Done', projectId: tkd.id, epicId: epic.id });
    expect((await request(at(API_ROUTES.taskComplete, done.id), 'POST', {})).status).toBe(200);
    expect((await request(at(API_ROUTES.projectDelete, ops.id), 'DELETE', {})).status).toBe(200);
    expect((await getEpic(epic.id)).progress).toMatchObject({ total: 1, completed: 1, percent: 100 });
    const preview = z.object({ data: z.object({ changes: z.array(z.object({ id: z.string() })) }) }).parse(await json(await request(at(API_ROUTES.epicComplete, epic.id) + '?dryRun=true', 'POST', { openTasks: 'detach' })));
    expect(preview.data.changes.map((c) => c.id)).not.toContain(hidden.id);
    const completed = await data(await epicWrite(API_ROUTES.epicComplete, epic.id), epicWriteResultSchema);
    expect(completed.epic).toMatchObject({ state: 'completed', progress: { percent: 100 } });
    expect(completed.tasks).toEqual([]);
    expect((await pool.query('SELECT epic_id FROM tasks WHERE id=$1', [decodePublicId('tsk', hidden.id)])).rows[0]).toEqual({ epic_id: decodePublicId('epc', epic.id) });
  });

  it('unlinks a closed subtask with its open root, and Undo re-attaches the group but skips a root relinked and unlinked since', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const other = await createEpic({ name: 'Other' });
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const closedSub = await task({ title: 'Closed', projectId: tkd.id, parentId: root.id });
    expect((await request(at(API_ROUTES.taskComplete, closedSub.id), 'POST', {})).status).toBe(200);
    const moved = await task({ title: 'Moved away', projectId: tkd.id, epicId: epic.id });
    const closed = await data(await epicWrite(API_ROUTES.epicComplete, epic.id, { openTasks: 'detach' }), epicWriteResultSchema);
    expect(closed.tasks.map((t) => t.id).sort()).toEqual([root.id, closedSub.id, moved.id].sort());
    expect([await epicOf(root.id), await epicOf(closedSub.id), await epicOf(moved.id)]).toEqual([null, null, null]);
    expect((await patchTask(moved.id, { epicId: other.id })).status).toBe(200);
    expect((await patchTask(moved.id, { epicId: null })).status).toBe(200);

    const completed = (await eventsFor(epic.id)).find((e) => e.action === 'epic.completed');
    expect(completed?.changes.find((c) => c.field === 'detachGroupId')?.after).toEqual(expect.any(String));
    const undo = await data(await revert(completed?.id ?? ''), auditRevertOutputSchema);
    expect(undo.entity).toMatchObject({ id: epic.id, state: 'planned', completedAt: null });
    expect(undo.tasks?.map((t) => t.id).sort()).toEqual([root.id, closedSub.id].sort());
    expect([await epicOf(root.id), await epicOf(closedSub.id), await epicOf(moved.id)]).toEqual([epic.id, epic.id, null]);
    expect((await getEpic(epic.id)).progress).toMatchObject({ total: 1, notStarted: 1 });
  });

  it('delete detaches every live task, restore re-attaches per root subtree and a restored subtask takes its root epic', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const sub = await task({ title: 'Sub', projectId: tkd.id, parentId: root.id });
    const trashedRoot = await task({ title: 'Trashed', projectId: tkd.id, epicId: epic.id });
    expect((await request(at(API_ROUTES.taskDelete, trashedRoot.id), 'DELETE', {})).status).toBe(200);
    const relinked = await task({ title: 'Relinked', projectId: tkd.id, epicId: epic.id });

    const deleted = await data(await epicWrite(API_ROUTES.epicDelete, epic.id, {}, { 'If-Match': '"1"' }, 'DELETE'), epicWriteResultSchema);
    expect(deleted.tasks.map((t) => t.id).sort()).toEqual([root.id, sub.id, relinked.id].sort());
    expect(await listByEpic(epic.id)).toEqual([]);
    expect((await request(at(API_ROUTES.epicGet, epic.id))).status).toBe(404);
    expect((await data(await request(API_ROUTES.trash.path + '?entityType=epic'), trashPageSchema)).items).toMatchObject([{ entityType: 'epic', id: epic.id, ref: 'E-1', name: 'Launch hosted beta' }]);
    const other = await createEpic({ name: 'Other' });
    expect((await patchTask(relinked.id, { epicId: other.id })).status).toBe(200);
    expect((await patchTask(relinked.id, { epicId: null })).status).toBe(200);

    const restored = await data(await epicWrite(API_ROUTES.epicRestore, epic.id), epicWriteResultSchema);
    expect(restored.epic).toMatchObject({ id: epic.id, state: 'planned', version: 3 });
    expect(restored.tasks.map((t) => t.id).sort()).toEqual([root.id, sub.id].sort());
    expect([await epicOf(root.id), await epicOf(sub.id), await epicOf(relinked.id)]).toEqual([epic.id, epic.id, null]);
    expect(await json(await epicWrite(API_ROUTES.epicRestore, epic.id))).toMatchObject({ code: 'conflict', details: { reason: 'not_trashed' } });

    const restoredTask = await data(await request(at(API_ROUTES.taskRestore, trashedRoot.id), 'POST', {}), taskCreateOutputSchema);
    expect(restoredTask.task.epicId).toBe(epic.id);
    expect((await request(at(API_ROUTES.taskDelete, sub.id), 'DELETE', {})).status).toBe(200);
    expect((await patchTask(root.id, { epicId: other.id })).status).toBe(200);
    expect((await data(await request(at(API_ROUTES.taskRestore, sub.id), 'POST', {}), taskCreateOutputSchema)).task.epicId).toBe(other.id);
  });

  it('keeps a subtree unlinked on restore when a subtask was relinked elsewhere and back since the detach', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const other = await createEpic({ name: 'Other' });
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const sub = await task({ title: 'Sub', projectId: tkd.id, parentId: root.id });
    const plain = await task({ title: 'Plain', projectId: tkd.id, epicId: epic.id });
    expect((await epicWrite(API_ROUTES.epicDelete, epic.id, {}, {}, 'DELETE')).status).toBe(200);
    const elsewhere = await task({ title: 'Elsewhere', projectId: tkd.id, epicId: other.id });
    expect((await patchTask(sub.id, { parentId: elsewhere.id })).status).toBe(200);
    expect(await epicOf(sub.id)).toBe(other.id);
    expect((await patchTask(sub.id, { parentId: root.id })).status).toBe(200);
    expect(await epicOf(sub.id)).toBeNull();
    const fresh = await task({ title: 'Fresh child', projectId: tkd.id, parentId: plain.id });

    const restored = await data(await epicWrite(API_ROUTES.epicRestore, epic.id), epicWriteResultSchema);
    expect(restored.tasks.map((t) => t.id).sort()).toEqual([plain.id, fresh.id].sort());
    expect([await epicOf(root.id), await epicOf(sub.id), await epicOf(plain.id), await epicOf(fresh.id)]).toEqual([null, null, epic.id, epic.id]);
  });

  it('keeps a subtree unlinked on restore when an unlinked task was moved under its root since the detach', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const loose = await task({ title: 'Loose', projectId: tkd.id });
    expect((await epicWrite(API_ROUTES.epicDelete, epic.id, {}, {}, 'DELETE')).status).toBe(200);
    expect((await patchTask(loose.id, { parentId: root.id })).status).toBe(200);
    const restored = await data(await epicWrite(API_ROUTES.epicRestore, epic.id), epicWriteResultSchema);
    expect(restored.tasks).toEqual([]);
    expect([await epicOf(root.id), await epicOf(loose.id)]).toEqual([null, null]);
  });

  it('re-attaches a subtree whose subtask was trashed before the delete and restored since', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const kept = await task({ title: 'S1', projectId: tkd.id, parentId: root.id });
    const trashed = await task({ title: 'S2', projectId: tkd.id, parentId: root.id });
    expect((await request(at(API_ROUTES.taskDelete, trashed.id), 'DELETE', {})).status).toBe(200);
    expect((await epicWrite(API_ROUTES.epicDelete, epic.id, {}, {}, 'DELETE')).status).toBe(200);
    expect((await data(await request(at(API_ROUTES.taskRestore, trashed.id), 'POST', {}), taskCreateOutputSchema)).task.epicId).toBeNull();
    const restored = await data(await epicWrite(API_ROUTES.epicRestore, epic.id), epicWriteResultSchema);
    expect(restored.tasks.map((t) => t.id).sort()).toEqual([root.id, kept.id, trashed.id].sort());
    expect([await epicOf(root.id), await epicOf(kept.id), await epicOf(trashed.id)]).toEqual([epic.id, epic.id, epic.id]);
  });

  it('counts explicit relinks folded into a bulk restore as link changes, but not the restore itself', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const other = await createEpic({ name: 'Other' });
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const sub = await task({ title: 'Sub', projectId: tkd.id, parentId: root.id });
    const control = await task({ title: 'Control', projectId: tkd.id, epicId: epic.id });
    const trashedChild = await task({ title: 'Trashed child', projectId: tkd.id, parentId: control.id });
    expect((await request(at(API_ROUTES.taskDelete, trashedChild.id), 'DELETE', {})).status).toBe(200);
    expect((await epicWrite(API_ROUTES.epicDelete, epic.id, {}, {}, 'DELETE')).status).toBe(200);
    const bulk = async (ops: unknown[]) => (await data(await request(API_ROUTES.tasksBulk.path, 'POST', { mode: 'atomic', ops }), taskBulkOutputSchema)).results.every((r) => r.ok);
    const trashRoot = async () => expect((await request(at(API_ROUTES.taskDelete, root.id), 'DELETE', {})).status).toBe(200);
    await trashRoot();
    expect(await bulk([{ clientItemId: 'r', op: 'restore', id: root.id }, { clientItemId: 'u', op: 'update', id: root.id, input: { epicId: other.id } }])).toBe(true);
    expect([await epicOf(root.id), await epicOf(sub.id)]).toEqual([other.id, other.id]);
    await trashRoot();
    expect(await bulk([{ clientItemId: 'r', op: 'restore', id: root.id }, { clientItemId: 'u', op: 'update', id: root.id, input: { epicId: null } }])).toBe(true);
    expect(await bulk([{ clientItemId: 'r', op: 'restore', id: trashedChild.id }, { clientItemId: 'u', op: 'update', id: trashedChild.id, input: { title: 'Renamed' } }])).toBe(true);
    expect(await epicOf(trashedChild.id)).toBeNull();

    const restored = await data(await epicWrite(API_ROUTES.epicRestore, epic.id), epicWriteResultSchema);
    expect(restored.tasks.map((t) => t.id).sort()).toEqual([control.id, trashedChild.id].sort());
    expect([await epicOf(root.id), await epicOf(sub.id), await epicOf(control.id), await epicOf(trashedChild.id)]).toEqual([null, null, epic.id, epic.id]);
  });

  it('counts a relink a bulk changes back as a link change, for a restored and for a live root', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const other = await createEpic({ name: 'Other' });
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const sub = await task({ title: 'Sub', projectId: tkd.id, parentId: root.id });
    const live = await task({ title: 'Live', projectId: tkd.id, epicId: epic.id });
    expect((await epicWrite(API_ROUTES.epicDelete, epic.id, {}, {}, 'DELETE')).status).toBe(200);
    expect((await request(at(API_ROUTES.taskDelete, root.id), 'DELETE', {})).status).toBe(200);
    const relinkAndBack = (id: string) => [{ clientItemId: `${id}-b`, op: 'update', id, input: { epicId: other.id } }, { clientItemId: `${id}-n`, op: 'update', id, input: { epicId: null } }];
    const ops = [{ clientItemId: 'r', op: 'restore', id: root.id }, ...relinkAndBack(root.id), ...relinkAndBack(live.id)];
    expect((await data(await request(API_ROUTES.tasksBulk.path, 'POST', { mode: 'atomic', ops }), taskBulkOutputSchema)).results.every((r) => r.ok)).toBe(true);

    const restored = await data(await epicWrite(API_ROUTES.epicRestore, epic.id), epicWriteResultSchema);
    expect(restored.tasks).toEqual([]);
    expect([await epicOf(root.id), await epicOf(sub.id), await epicOf(live.id)]).toEqual([null, null, null]);
  });

  it('refuses restore and Undo with 403 when a subtree lies outside the update permission, and filters responses by read permission', async () => {
    const [tkd, web] = [await project('TKD'), await project('WEB')];
    const epic = await createEpic();
    const a = await task({ title: 'A', projectId: tkd.id, epicId: epic.id });
    const b = await task({ title: 'B', projectId: web.id, epicId: epic.id });
    const listed = { mode: 'listed' as const, projectIds: [decodePublicId('prj', tkd.id) ?? ''] };
    const scoped = restricted({ projectAccess: listed });
    expect(await json(await scoped(at(API_ROUTES.epicDelete, epic.id), 'DELETE'))).toMatchObject({ code: 'forbidden' });
    expect(await json(await scoped(at(API_ROUTES.epicGet, epic.id), 'GET'))).toMatchObject({ ok: true, data: { progress: { total: 1 } } });
    expect((await epicWrite(API_ROUTES.epicDelete, epic.id, {}, {}, 'DELETE')).status).toBe(200);
    const before = await counts();
    const refused = await scoped(at(API_ROUTES.epicRestore, epic.id));
    expect(refused.status).toBe(403);
    const problem = z.object({ code: z.string(), details: z.unknown().optional() }).parse(await json(refused));
    expect(problem.code).toBe('forbidden');
    expect(problem.details).toBeUndefined();
    expect(await counts()).toEqual(before);

    const updateOnly = restricted({ scopes: ['epics:write', 'tasks:update'] });
    const preview = await json(await updateOnly(at(API_ROUTES.epicRestore, epic.id) + '?dryRun=true'));
    expect(preview).toMatchObject({ ok: true, data: { dryRun: true, result: { tasks: [] } } });
    expect(JSON.stringify(preview)).not.toContain(a.id);
    const blind = await data(await updateOnly(at(API_ROUTES.epicRestore, epic.id)), epicWriteResultSchema);
    expect(blind.tasks).toEqual([]);
    expect(blind.epic.progress.total).toBe(0);
    expect([await epicOf(a.id), await epicOf(b.id)]).toEqual([epic.id, epic.id]);

    const close = await data(await epicWrite(API_ROUTES.epicCancel, epic.id, { openTasks: 'detach' }), epicWriteResultSchema);
    expect(close.tasks.map((t) => t.id).sort()).toEqual([a.id, b.id].sort());
    const cancelled = (await eventsFor(epic.id)).find((e) => e.action === 'epic.cancelled');
    const ctx = { identity: identity({ projectAccess: listed }), tenantCreationMode: 'open' as const };
    const undo = await revertAudit(ctx, cancelled?.id ?? '', {}, deps, writeRequest, () => ({ status: 200, headers: {}, body: '{}' }));
    expect(undo).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect([await epicOf(a.id), await epicOf(b.id)]).toEqual([null, null]);
    expect((await getEpic(epic.id)).state).toBe('cancelled');
  });

  it('answers an Undo and its dryRun under update-only scopes without any task it re-attached', async () => {
    const [tkd, web] = [await project('TKD'), await project('WEB')];
    const epic = await createEpic();
    const a = await task({ title: 'A', projectId: tkd.id, epicId: epic.id });
    const b = await task({ title: 'B', projectId: web.id, epicId: epic.id });
    expect((await epicWrite(API_ROUTES.epicCancel, epic.id, { openTasks: 'detach' })).status).toBe(200);
    const cancelled = (await eventsFor(epic.id)).find((e) => e.action === 'epic.cancelled');
    const ctx = { identity: identity({ scopes: ['epics:write', 'tasks:update'] }), tenantCreationMode: 'open' as const };
    const serialize = (value: unknown) => ({ status: 200, headers: {}, body: JSON.stringify({ ok: true, data: value }) });
    const before = await counts();
    const preview = await revertAudit(ctx, cancelled?.id ?? '', {}, deps, { ...writeRequest, requestId: 'undo-preview', dryRun: true }, serialize);
    if (!preview.ok || !('dryRun' in preview.value)) throw new Error(JSON.stringify(preview));
    expect(preview.value.result).toMatchObject({ entityType: 'epic', tasks: [] });
    expect(preview.value.changes.every((c) => c.entity === 'epic')).toBe(true);
    expect(JSON.stringify(preview.value)).not.toMatch(new RegExp(`${a.id}|${b.id}`));
    expect(await counts()).toEqual(before);

    const undo = await revertAudit(ctx, cancelled?.id ?? '', {}, deps, { ...writeRequest, requestId: 'undo-real' }, serialize);
    if (!undo.ok || 'dryRun' in undo.value) throw new Error(JSON.stringify(undo));
    const body = auditRevertOutputSchema.parse(z.object({ data: z.unknown() }).parse(JSON.parse(undo.value.response.body)).data);
    expect(body.tasks).toEqual([]);
    expect(undo.value.response.body).not.toMatch(new RegExp(`${a.id}|${b.id}`));
    expect([await epicOf(a.id), await epicOf(b.id)]).toEqual([epic.id, epic.id]);
    expect(await json(await restricted({ scopes: ['epics:read', 'epics:write', 'tasks:update'] })(at(API_ROUTES.epicGet, epic.id), 'GET'))).toMatchObject({ ok: true, data: { state: 'planned', progress: { total: 0 } } });
    expect((await getEpic(epic.id)).progress.total).toBe(2);
  });

  it('refuses to revert a cascade task event alone, pointing at the event that owns it, also inside a bulk and for a moved subtask', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const other = await createEpic({ name: 'Other' });
    const root = await task({ title: 'Root', projectId: tkd.id, epicId: epic.id });
    const sub = await task({ title: 'Sub', projectId: tkd.id, parentId: root.id });
    const leaf = await task({ title: 'Leaf', projectId: tkd.id, parentId: root.id });

    const bulk = await data(await request(API_ROUTES.tasksBulk.path, 'POST', { ops: [
      { clientItemId: 'relink', op: 'update', id: root.id, input: { epicId: other.id } },
      { clientItemId: 'rename', op: 'update', id: sub.id, input: { title: 'Sub renamed' } },
    ] }), taskBulkOutputSchema);
    expect(bulk.results.every((r) => r.ok)).toBe(true);
    const rootEvent = await lastEvent(root.id);
    const subEvent = await lastEvent(sub.id);
    const leafEvent = await lastEvent(leaf.id);
    expect(subEvent.changes.map((c) => c.field)).toEqual(expect.arrayContaining(['title', 'epicId']));
    expect(subEvent.causeEventId).toBeNull();
    expect(leafEvent.causeEventId).toBe(rootEvent.id);
    expect(await json(await revert(leafEvent.id))).toMatchObject({ code: 'conflict', details: { reason: 'revert_unsupported', revertEventId: rootEvent.id } });
    expect((await revert(subEvent.id)).status).toBe(200);
    expect(await getTask(sub.id)).toMatchObject({ title: 'Sub', epicId: other.id });

    const wholeRoot = await lastEvent(root.id);
    expect(wholeRoot.id).toBe(rootEvent.id);
    expect((await revert(rootEvent.id)).status).toBe(200);
    expect([await epicOf(root.id), await epicOf(sub.id), await epicOf(leaf.id)]).toEqual([epic.id, epic.id, epic.id]);

    const target = await task({ title: 'Target', projectId: tkd.id, epicId: other.id });
    expect((await patchTask(sub.id, { parentId: target.id })).status).toBe(200);
    const grand = await task({ title: 'Grandchild', projectId: tkd.id, parentId: sub.id });
    expect((await patchTask(sub.id, { parentId: root.id })).status).toBe(200);
    const moveEvent = await lastEvent(sub.id);
    const grandEvent = await lastEvent(grand.id);
    expect(moveEvent.causeEventId).toBeNull();
    expect(grandEvent.causeEventId).toBe(moveEvent.id);
    expect(await json(await revert(grandEvent.id))).toMatchObject({ code: 'conflict', details: { reason: 'revert_unsupported', revertEventId: moveEvent.id } });
    expect((await revert(moveEvent.id)).status).toBe(200);
    expect([await epicOf(sub.id), await epicOf(grand.id)]).toEqual([other.id, other.id]);

    expect((await epicWrite(API_ROUTES.epicDelete, other.id, {}, {}, 'DELETE')).status).toBe(200);
    const detach = await lastEvent(target.id);
    expect(detach.causeEventId).toBe((await lastEvent(other.id)).id);
    expect(await json(await revert(detach.id))).toMatchObject({ code: 'conflict', details: { reason: 'revert_unsupported', revertEventId: (await lastEvent(other.id)).id } });
    const relinkEvent = (await eventsFor(root.id)).find((e) => e.action === 'task.revert');
    expect(relinkEvent).toBeDefined();
  });

  it('points a cascade event inside a bulk at the last op that rewrote it', async () => {
    const tkd = await project('TKD');
    const [epic, other] = [await createEpic(), await createEpic({ name: 'Other' })];
    const a = await task({ title: 'A', projectId: tkd.id, epicId: epic.id });
    const sub = await task({ title: 'S', projectId: tkd.id, parentId: a.id });
    const grand = await task({ title: 'G', projectId: tkd.id, parentId: sub.id });
    const b = await task({ title: 'B', projectId: tkd.id });
    const bulk = await data(await request(API_ROUTES.tasksBulk.path, 'POST', { ops: [
      { clientItemId: 'relink', op: 'update', id: a.id, input: { epicId: other.id } },
      { clientItemId: 'move', op: 'update', id: sub.id, input: { parentId: b.id } },
    ] }), taskBulkOutputSchema);
    expect(bulk.results.every((r) => r.ok)).toBe(true);
    expect([await epicOf(a.id), await epicOf(sub.id), await epicOf(grand.id)]).toEqual([other.id, null, null]);
    const move = await lastEvent(sub.id);
    const grandEvent = await lastEvent(grand.id);
    expect(move.causeEventId).toBeNull();
    expect(grandEvent.causeEventId).toBe(move.id);
    expect(await json(await revert(grandEvent.id))).toMatchObject({ code: 'conflict', details: { reason: 'revert_unsupported', revertEventId: move.id } });
  });

  it('purges a trashed epic with its detach groups, and a trashed task that still points at it loses the link', async () => {
    const tkd = await project('TKD');
    const epic = await createEpic();
    const live = await task({ title: 'Live', projectId: tkd.id, epicId: epic.id });
    const aged = await task({ title: 'Aged', projectId: tkd.id, epicId: epic.id });
    const recent = await task({ title: 'Recent', projectId: tkd.id, epicId: epic.id });
    for (const t of [aged, recent]) expect((await request(at(API_ROUTES.taskDelete, t.id), 'DELETE', {})).status).toBe(200);
    expect((await epicWrite(API_ROUTES.epicDelete, epic.id, {}, {}, 'DELETE')).status).toBe(200);
    expect((await counts()).groups).toBe(1);
    const uuid = (id: string) => decodePublicId('tsk', id);
    await pool.query("UPDATE epics SET deleted_at = now() - interval '31 days' WHERE id = $1", [decodePublicId('epc', epic.id)]);
    await pool.query("UPDATE tasks SET deleted_at = now() - interval '31 days' WHERE id = $1", [uuid(aged.id)]);
    expect(await deps.maintenance.purgeTrash(new Date(Date.now() - 30 * 86_400_000).toISOString())).toEqual({ tasks: 1, projects: 0, labels: 0, epics: 1, comments: 0 });
    expect(await counts()).toMatchObject({ epics: 0, groups: 0, linked: 0 });
    const rows = await pool.query('SELECT id, epic_id, deleted_at IS NOT NULL AS trashed FROM tasks WHERE id = ANY($1) ORDER BY title', [[uuid(live.id), uuid(aged.id), uuid(recent.id)]]);
    expect(rows.rows).toEqual([{ id: uuid(live.id), epic_id: null, trashed: false }, { id: uuid(recent.id), epic_id: null, trashed: true }]);
    expect((await data(await request(at(API_ROUTES.taskRestore, recent.id), 'POST', {}), taskCreateOutputSchema)).task.epicId).toBeNull();
  });

  it('isolates epics per workspace and records one audit event per entity', async () => {
    const epic = await createEpic();
    const foreign = { ...headers, 'x-tenant': otherTenant };
    expect((await app.request(at(API_ROUTES.epicGet, epic.id), { headers: foreign })).status).toBe(404);
    expect((await app.request(at(API_ROUTES.epicUpdate, epic.id), { method: 'PATCH', headers: foreign, body: JSON.stringify({ name: 'Stolen' }) })).status).toBe(404);
    expect((await app.request(API_ROUTES.tasksCreate.path, { method: 'POST', headers: foreign, body: JSON.stringify({ title: 'Foreign', epicId: epic.id }) })).status).toBe(404);
    expect(await json(await app.request(API_ROUTES.epics.path, { headers: foreign }))).toMatchObject({ ok: true, data: { items: [] } });
    expect((await getEpic(epic.id)).name).toBe('Launch hosted beta');
    const t = await task({ title: 'Linked', epicId: epic.id });
    expect((await data(await epicWrite(API_ROUTES.epicStart, epic.id), epicWriteResultSchema)).epic).toMatchObject({ state: 'active', startedAt: expect.any(String), progress: { total: 1, notStarted: 1 } });
    const epicEvents = await eventsFor(epic.id);
    expect(epicEvents.map((e) => e.action)).toEqual(['epic.create', 'epic.started']);
    expect(epicEvents.map((e) => e.entityType)).toEqual(['epic', 'epic']);
    expect((await eventsFor(t.id)).map((e) => e.action)).toEqual(['task.create']);
    expect(encodePublicId('epc', decodePublicId('epc', epic.id) ?? '')).toBe(epic.id);
  });
});
