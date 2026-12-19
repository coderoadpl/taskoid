import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Hono } from 'hono';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_PATHS, auditPageSchema, auditRevertOutputSchema, commentsPageSchema, commentWriteResultSchema, envelopeSchema, projectWireSchema, taskCreateOutputSchema, trashPageSchema } from '@taskoid/contract';
import { encodePublicId, decodePublicId, type Identity } from '@taskoid/domain';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createCommentRepository } from '#adapters/db/comments-repository.js';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createTenantAccessReader, createTenantDomainRepository, createTenantRepository } from '#adapters/db/repositories.js';
import * as schema from '#adapters/db/schema.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createMaintenanceRepository, createTrashRepository } from '#adapters/db/trash-repository.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { listAudit } from '#core/index.js';
import { buildApp } from './app.js';
import { registerCommentRoutes } from './comment-routes.js';
import { baseDeps } from './testing.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
const dbName = 'taskoid_comments_itest';
url.pathname = '/' + dbName;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const tenant = 'comments-main';
const other = 'comments-other';
const actors = { owner: '019b0000-0000-7000-8000-0000000c0001', member: '019b0000-0000-7000-8000-0000000c0002',
  admin: '019b0000-0000-7000-8000-0000000c0003', foreignOwner: '019b0000-0000-7000-8000-0000000c0004' };
const now = '2026-11-30T00:00:00.000Z';
let clock = now;
const deps = { ...baseDeps(), ids: createUuidV7Generator(), catalog: createProjectCatalog(db), tasks: createTaskRepository(db), comments: createCommentRepository(db),
  workspaces: createWorkspaceRepository(db), audit: createAuditRepository(db), maintenance: createMaintenanceRepository(db), trash: createTrashRepository(db),
  tenants: createTenantRepository(db), tenantAccess: createTenantAccessReader(db), tenantDomains: createTenantDomainRepository(db),
  authPort: { getAuthenticatedUser: async (headers: Headers) => {
    const userId = headers.get('x-test-user');
    return userId === null ? null : { userId, email: `${userId}@example.test`, name: userId, emailVerified: true, sessionId: 'comment-test-session' };
  } }, clock: { nowIso: () => clock } };
const app = buildApp(deps);
const path = (route: string, id: string) => route.replace(':id', id);
const commentPath = (task: string) => path(API_PATHS.taskComments, task);
const commentAccess = (commentProjectIds: string[]) => ({ projectIds: undefined, taskProjectIds: undefined, commentProjectIds, workLogs: null, includeSensitive: true });
const send = (route: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) => app.request(route, {
  method, headers: { 'x-tenant': tenant, 'x-test-user': 'owner', 'content-type': 'application/json', ...extra },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const success = async <T>(res: Response, parser: { parse(raw: unknown): { ok: true; data: T } | { ok: false } }) => {
  const raw: unknown = await res.json();
  expect(res.status, JSON.stringify(raw)).toBe(200);
  const parsed = parser.parse(raw);
  if (!parsed.ok) throw new Error('Expected success');
  return parsed.data;
};
const problem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(await res.json()).toMatchObject({ code });
  expect(res.headers.get('etag')).toBeNull();
};
const createTask = async (headers: Record<string, string> = {}) => (await success(
  await send(API_PATHS.tasks, 'POST', { title: 'Task with comments' }, headers), envelopeSchema(taskCreateOutputSchema))).task;
const readComment = (response: Response) => success(response, envelopeSchema(commentWriteResultSchema));
const note = async (task: string, body: string, headers: Record<string, string> = {}) => (await readComment(
  await send(commentPath(task), 'POST', { body }, headers))).comment;
const list = async (task: string, query = '') => success(await send(commentPath(task) + query), envelopeSchema(commentsPageSchema));
const trash = () => send(API_PATHS.trash + '?entityType=comment');
const audit = async () => (await success(await send(API_PATHS.audit), envelopeSchema(auditPageSchema))).items.filter((event) => event.entityType === 'comment');

beforeAll(async () => {
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  clock = now;
  await pool.query('DELETE FROM tenants');
  for (const id of [tenant, other]) await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Comment tests',now())", [id]);
  for (const [user, actorId, id] of [['owner', actors.owner, tenant], ['member', actors.member, tenant], ['admin', actors.admin, tenant], ['owner', actors.foreignOwner, other]]) {
    await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES($1,$2,'human',$3,$3)", [actorId, id, user]);
    if (user === 'member') {
      await pool.query("INSERT INTO members(id,tenant_id,user_id,email,display_name,created_at) VALUES('comment-member',$1,$2,$2 || '@example.test',$2,now())", [id, user]);
    } else {
      await pool.query('INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1 || $2,$1,$2,$2)', [id, user]);
    }
  }
});
afterAll(async () => { await pool.end(); await admin.query(`DROP DATABASE IF EXISTS ${dbName}`); await admin.end(); });

describe('task comments with Postgres', () => {
  it('lists chronologically, breaks timestamp ties by ID, and reads only the selected live task', async () => {
    const task = await createTask();
    const secondTask = await createTask();
    const a = await note(task.ref.toLowerCase(), '**Markdown**\nFirst');
    const b = await note(task.id, 'Second at same instant');
    clock = '2026-12-01T00:00:00.000Z';
    const c = await note(task.id, 'Third');
    await note(secondTask.id, 'Other task');
    const first = await list(task.id, '?limit=1');
    expect(first.items).toEqual([a]);
    const next = await list(task.id, `?limit=1&cursor=${first.nextCursor}`);
    expect(next.items).toEqual([b]);
    expect(await list(task.id, `?limit=1&cursor=${next.nextCursor}`)).toEqual({ items: [c], nextCursor: null });
    await problem(await send(commentPath(task.id) + '?cursor=bad'), 400, 'validation');
    expect((await send(commentPath(task.id))).headers.get('etag')).toBeNull();
    await problem(await send(commentPath(task.id), 'POST', { kind: 'system', body: 'Reserved' }), 400, 'validation');
    const boundaries = await note(task.id, '𐐀'.repeat(15_000));
    expect([...boundaries.body]).toHaveLength(15_000);
  });

  it('checks author or owner and conceals foreign tenants and deleted tasks on every route', async () => {
    const task = await createTask();
    const comment = await note(task.id, 'By a member', { 'x-test-user': 'member' });
    const commentRoute = path(API_PATHS.commentUpdate, comment.id);
    const restore = path(API_PATHS.commentRestore, comment.id);
    for (const [method, body] of [['PATCH', { body: 'Cannot edit' }], ['DELETE', {}]] as const) {
      await problem(await send(commentRoute, method, body, { 'x-test-user': 'admin', 'If-Match': '"2"' }), 403, 'forbidden');
      await problem(await send(commentRoute, method, body, { 'x-tenant': other }), 404, 'not_found');
    }
    await problem(await send(restore, 'POST', {}, { 'x-tenant': other }), 404, 'not_found');
    await problem(await send(commentPath(task.id), 'GET', undefined, { 'x-tenant': other }), 404, 'not_found');
    await problem(await send(commentPath(task.id), 'POST', { body: 'Foreign' }, { 'x-tenant': other }), 404, 'not_found');
    expect((await readComment(await send(commentRoute, 'PATCH', { body: 'Owner can edit' }))).comment.body).toBe('Owner can edit');
    expect((await send(path(API_PATHS.taskDelete, task.id), 'DELETE')).status).toBe(200);
    await problem(await send(commentPath(task.id)), 404, 'not_found');
    await problem(await send(commentPath(task.id), 'POST', { body: 'Deleted task' }), 404, 'not_found');
    await problem(await send(commentRoute, 'PATCH', { body: 'Deleted task' }), 404, 'not_found');
    await problem(await send(commentRoute, 'DELETE'), 404, 'not_found');
    await problem(await send(restore, 'POST'), 404, 'not_found');
    expect((await send(path(API_PATHS.taskRestore, task.id), 'POST')).status).toBe(200);
    expect((await list(task.id)).items.map((row) => row.id)).toEqual([comment.id]);
  });

  it('checks explicit token scopes and the parent project without allowing a token to author system comments', async () => {
    const task = await createTask();
    const comment = await note(task.id, 'Initial');
    const actor = await deps.workspaces.findActor(tenant, 'owner');
    if (!actor) throw new Error('Missing owner actor');
    const restricted = (scopes: readonly string[], allowed: boolean) => {
      const identity: Identity = { userId: 'owner', name: 'Owner', email: 'owner@example.test', emailVerified: true, tenantId: tenant,
        tenantName: tenant, tenantSlug: tenant, staffRole: 'owner', memberId: null, actor, scopes,
        projectAccess: { mode: 'listed', projectIds: allowed ? [decodePublicId('prj', task.projectId) ?? ''] : [] } };
      const scoped = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
      scoped.use('*', async (c, next) => { c.set('identity', identity); c.set('sessionId', null); await next(); });
      registerCommentRoutes(scoped, deps);
      return (route: string, method = 'GET', body?: unknown) => scoped.request(route, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    };
    await problem(await restricted(['tasks:read'], true)(commentPath(task.id)), 403, 'forbidden');
    await problem(await restricted(['tasks:read', 'comments:read'], false)(commentPath(task.id)), 404, 'not_found');
    await problem(await restricted(['tasks:read', 'comments:create'], true)(commentPath(task.id), 'POST', { kind: 'system', body: 'Reserved' }), 400, 'validation');
    await problem(await restricted(['tasks:read', 'comments:create'], false)(commentPath(task.id), 'POST', { body: 'Hidden' }), 404, 'not_found');
    await problem(await restricted(['tasks:read', 'comments:read'], true)(path(API_PATHS.commentUpdate, comment.id), 'PATCH', { body: 'No edit scope' }), 403, 'forbidden');
    await problem(await restricted(['tasks:read', 'comments:update'], true)(path(API_PATHS.commentDelete, comment.id), 'DELETE'), 403, 'forbidden');
    expect((await readComment(await restricted(['tasks:read', 'comments:update'], true)(path(API_PATHS.commentUpdate, comment.id), 'PATCH', { body: 'Allowed' }))).comment.body).toBe('Allowed');
  });

  it('filters comment audit bodies by task visibility and token scopes before applying the limit', async () => {
    const visibleTask = await createTask();
    const hiddenProject = await success(await send(API_PATHS.projects, 'POST', { name: 'Hidden project', key: 'HID' }), envelopeSchema(projectWireSchema));
    const hiddenTask = (await success(await send(API_PATHS.tasks, 'POST', { title: 'Hidden task', projectId: hiddenProject.id }), envelopeSchema(taskCreateOutputSchema))).task;
    const visibleComment = await note(visibleTask.id, 'Visible body');
    const hiddenComment = await note(hiddenTask.id, 'Hidden body');
    expect((await send(path(API_PATHS.commentDelete, visibleComment.id), 'DELETE')).status).toBe(200);
    expect((await send(path(API_PATHS.projectUpdate, visibleTask.projectId), 'PATCH', { name: 'Visible project' })).status).toBe(200);
    const projectId = decodePublicId('prj', visibleTask.projectId);
    if (!projectId) throw new Error('Expected visible project UUID');
    const admin: Identity = { userId: 'admin', name: 'Admin', email: 'admin@example.test', emailVerified: true,
      tenantId: tenant, tenantName: tenant, tenantSlug: tenant, staffRole: 'admin', memberId: null,
      projectAccess: { mode: 'listed', projectIds: [projectId] } };
    const read = async (identity: Identity, after = '0', limit = 100) => {
      const result = await listAudit({ identity, tenantCreationMode: 'closed' }, after, limit, deps);
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    };
    const allowed = { ...admin, scopes: ['audit:read', 'tasks:read', 'comments:read'] };
    const [created, removed] = (await read(allowed)).filter((event) => event.entityType === 'comment');
    if (!created || !removed) throw new Error('Expected visible comment creation and deletion');
    expect(created).toMatchObject({ entityId: visibleComment.id, action: 'comment.create', changes: expect.arrayContaining([{ field: 'body', before: null, after: 'Visible body' }]) });
    expect((await read(allowed, created.seq, 1)).map(({ entityId, action }) => ({ entityId, action }))).toEqual([{ entityId: visibleComment.id, action: 'comment.delete' }]);
    expect((await read(allowed)).some(({ entityId }) => entityId === hiddenComment.id)).toBe(false);
    for (const scopes of [['audit:read', 'tasks:read'], ['audit:read', 'comments:read']]) {
      const rows = await read({ ...admin, scopes });
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every(({ entityType }) => entityType !== 'comment')).toBe(true);
      expect(rows.some(({ entityId }) => entityId === hiddenProject.id)).toBe(false);
    }
    expect((await send(path(API_PATHS.taskDelete, visibleTask.id), 'DELETE')).status).toBe(200);
    expect((await read(allowed)).every(({ entityType }) => entityType !== 'comment')).toBe(true);
  });

  it('reads one bounded audit page in one query across 10,000 hidden comment events', async () => {
    const visibleTask = await createTask();
    const hiddenProject = await success(await send(API_PATHS.projects, 'POST', { name: 'Hidden project', key: 'HID' }), envelopeSchema(projectWireSchema));
    const hiddenTask = (await success(await send(API_PATHS.tasks, 'POST', { title: 'Hidden task', projectId: hiddenProject.id }), envelopeSchema(taskCreateOutputSchema))).task;
    const visibleComment = await note(visibleTask.id, 'Visible body');
    const hiddenComment = await note(hiddenTask.id, 'Hidden body');
    const seed = (await audit()).find((event) => event.entityId === hiddenComment.id);
    const visibleProjectId = decodePublicId('prj', visibleTask.projectId);
    if (!seed || !visibleProjectId) throw new Error('Missing audit seed');
    const first = BigInt(seed.seq);
    await pool.query(`INSERT INTO audit_events (id, tenant_id, seq, at, actor_user_id, source, request_id, entity_type, entity_id, action, changes)
      SELECT gen_random_uuid(), $1, $2::bigint + offset_seq, now(), 'owner', 'api', 'audit-page', 'comment',
        CASE offset_seq WHEN 10001 THEN 'invalid-comment-id' WHEN 10002 THEN $3 ELSE $4 END,
        'comment.update', '[]'::jsonb
      FROM generate_series(1, 10002) AS offset_seq`, [tenant, first, visibleComment.id, hiddenComment.id]);
    const queries: string[] = [];
    const repository = createAuditRepository(drizzle(pool, { schema, logger: { logQuery: (query) => { queries.push(query); } } }));
    const page = await repository.list(tenant, seed.seq, 1, commentAccess([visibleProjectId]));
    expect(queries).toHaveLength(1);
    expect(page).toMatchObject([{ seq: String(first + 10002n), entityId: visibleComment.id }]);
    expect(await repository.list(tenant, String(first + 10002n), 1, commentAccess([visibleProjectId]))).toEqual([]);
  });

  it('serializes competing If-Match writes, replays the exact ETag and adds no duplicate audit', async () => {
    const task = await createTask();
    const created = await send(commentPath(task.id), 'POST', { body: 'Initial', kind: 'question' });
    expect(created.headers.get('etag')).toBe('"1"');
    expect(created.headers.get('cache-control')).toBe('no-store');
    expect(await created.clone().json()).not.toHaveProperty('data.comment.tenantId');
    const event = (await audit()).at(-1);
    expect(event?.changes.map(({ field }) => field)).not.toContain('tenantId');
    const comment = (await readComment(created)).comment;
    const edit = path(API_PATHS.commentUpdate, comment.id);
    await problem(await send(edit, 'PATCH', { body: 'Weak validator' }, { 'If-Match': 'W/"1"' }), 400, 'validation');
    const candidates = ['First revision', 'Second revision'].map((body) => ({ input: { body }, headers: { 'If-Match': '"1"', 'Idempotency-Key': randomUUID() } }));
    const results = await Promise.all(candidates.map(({ input, headers }) => send(edit, 'PATCH', input, headers)));
    expect(results.map(({ status }) => status).sort()).toEqual([200, 412]);
    const index = results.findIndex(({ status }) => status === 200);
    const winner = results[index]; const stale = results[1 - index]; const attempt = candidates[index];
    if (!winner || !stale || !attempt) throw new Error('Missing concurrent write result');
    expect(winner.headers.get('etag')).toBe('"2"');
    const bytes = await winner.text();
    expect(JSON.parse(bytes)).toMatchObject({ data: { comment: { version: 2, editedAt: now, ...attempt.input } } });
    expect(await stale.json()).toMatchObject({ code: 'precondition_failed', details: { current: { id: comment.id, version: 2, ...attempt.input } } });
    expect((await send(edit, 'PATCH', { body: 'Version three' })).headers.get('etag')).toBe('"3"');
    const replay = await send(edit, 'PATCH', attempt.input, attempt.headers);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(replay.headers.get('etag')).toBe('"2"');
    expect(await replay.text()).toBe(bytes);
    expect((await audit()).map((e) => e.action)).toEqual(['comment.create', 'comment.update', 'comment.update']);
  });

  it('lists trash, reverts audited deletion and edits, restores within 30 days, and purges expired rows', async () => {
    const task = await createTask();
    const comment = await note(task.id, 'Original');
    const edit = path(API_PATHS.commentUpdate, comment.id);
    const restore = path(API_PATHS.commentRestore, comment.id);
    const revert = (id: string) => send(path(API_PATHS.auditRevert, id), 'POST', {});
    expect((await send(edit, 'PATCH', { body: 'Updated' })).headers.get('etag')).toBe('"2"');
    const [createEvent, updateEvent] = await audit();
    if (!createEvent || !updateEvent) throw new Error('Expected comment audit records');
    await problem(await revert(createEvent.id), 409, 'conflict');
    expect(await success(await revert(updateEvent.id), envelopeSchema(auditRevertOutputSchema))).toMatchObject({ entityType: 'comment', entity: { body: 'Original', version: 3 } });
    const removed = await send(edit, 'DELETE', {}, { 'If-Match': '"3"' });
    expect(removed.headers.get('etag')).toBe('"4"');
    expect((await readComment(removed)).comment.deletedAt).toBe(now);
    expect((await list(task.id)).items).toEqual([]);
    expect(await success(await trash(), envelopeSchema(trashPageSchema))).toMatchObject({ items: [{ entityType: 'comment', id: comment.id, ref: task.ref,
      name: `Comment on ${task.ref}`, deletedByActorId: encodePublicId('act', actors.owner), version: 4 }] });
    const deletion = (await audit()).at(-1);
    if (!deletion) throw new Error('Expected comment deletion audit record');
    expect(deletion.action).toBe('comment.delete');
    expect(await success(await revert(deletion.id), envelopeSchema(auditRevertOutputSchema))).toMatchObject({ entityType: 'comment', entity: { id: comment.id, deletedAt: null, version: 5 } });
    expect((await send(edit, 'DELETE')).status).toBe(200);
    clock = '2026-12-29T00:00:00.000Z';
    expect((await send(restore, 'POST', {}, { 'If-Match': '"6"' })).headers.get('etag')).toBe('"7"');
    expect(await success(await trash(), envelopeSchema(trashPageSchema))).toEqual({ items: [], nextCursor: null });
    clock = now;
    expect((await send(edit, 'DELETE')).status).toBe(200);
    clock = '2026-12-31T00:00:00.000Z';
    await problem(await send(restore, 'POST'), 404, 'not_found');
    expect(await deps.maintenance.purgeTrash('2026-12-01T00:00:00.000Z')).toMatchObject({ comments: 1 });
    expect(await success(await trash(), envelopeSchema(trashPageSchema))).toEqual({ items: [], nextCursor: null });
    expect((await pool.query('SELECT id FROM comments WHERE id = $1', [decodePublicId('cmt', comment.id)])).rowCount).toBe(0);
  });
});
