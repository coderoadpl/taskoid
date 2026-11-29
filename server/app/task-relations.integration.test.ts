import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Hono } from 'hono';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_ROUTES, auditPageSchema, auditRevertOutputSchema, envelopeSchema, projectWireSchema, taskCreateOutputSchema,
  taskGetOutputSchema, taskRelationsOutputSchema, taskRelationWriteResultSchema, tasksListOutputSchema } from '@taskoid/contract';
import { decodePublicId, type Identity } from '@taskoid/domain';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createTenantAccessReader, createTenantDomainRepository, createTenantRepository } from '#adapters/db/repositories.js';
import * as schema from '#adapters/db/schema.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createMaintenanceRepository } from '#adapters/db/trash-repository.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { getTask, listTasks } from '#core/index.js';
import { buildApp } from './app.js';
import { registerTaskRelationRoutes } from './task-relation-routes.js';
import { baseDeps } from './testing.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_relations_itest';
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const tenantId = 'relations-tests';
const otherTenant = 'relations-other';
const actorId = '019b0000-0000-7000-8000-0000000a0001';
const user = { userId: 'writer', email: 'writer@example.test', name: 'Writer', emailVerified: true, sessionId: 'test-session' };
const deps = { ...baseDeps(), ids: createUuidV7Generator(), catalog: createProjectCatalog(db), tasks: createTaskRepository(db),
  workspaces: createWorkspaceRepository(db), audit: createAuditRepository(db), maintenance: createMaintenanceRepository(db),
  tenants: createTenantRepository(db), tenantAccess: createTenantAccessReader(db), tenantDomains: createTenantDomainRepository(db),
  authPort: { getAuthenticatedUser: async () => user }, clock: { nowIso: () => new Date().toISOString() } };
const app = buildApp(deps);
const request = (path: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}) => app.request(path, {
  method, headers: { 'x-tenant': tenantId, 'content-type': 'application/json', ...extra },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const success = async <T>(response: Response, parser: { parse(input: unknown): { ok: true; data: T } | { ok: false } }) => {
  const body: unknown = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  const result = parser.parse(body);
  if (!result.ok) throw new Error(JSON.stringify(body));
  return result.data;
};
const create = async (title: string, projectId?: string, tenant = tenantId) => (await success(
  await request(API_ROUTES.tasks.path, 'POST', { title, projectId }, { 'x-tenant': tenant }), envelopeSchema(taskCreateOutputSchema))).task;
const project = async () => success(await request(API_ROUTES.projects.path, 'POST', { name: 'Other project', key: 'OTHER' }), envelopeSchema(projectWireSchema));
const taskPath = (id: string) => '/api/v1/tasks/' + id;
const relationPath = (id: string) => taskPath(id) + '/relations';
const add = (id: string, target: string, kind = 'blocks') => request(relationPath(id), 'POST', { kind, taskId: target });
const link = async (id: string, target: string, kind?: string) => (await success(await add(id, target, kind), envelopeSchema(taskRelationWriteResultSchema))).relation;
const unlink = (id: string, relationId: string) => request(relationPath(id) + '/' + relationId, 'DELETE');
const list = async (id: string) => (await success(await request(relationPath(id)), envelopeSchema(taskRelationsOutputSchema))).relations;
const show = async (id: string) => success(await request(taskPath(id)), envelopeSchema(taskGetOutputSchema));
const audit = async () => (await success(await request(API_ROUTES.audit.path + '?limit=200'), envelopeSchema(auditPageSchema))).items.filter((event) => event.entityType === 'task_relation');
const event = async (id: string, action: string) => {
  const found = (await audit()).find((item) => item.entityId === id && item.action === 'task_relation.' + action);
  if (!found) throw new Error('Missing relation audit event');
  return found.id;
};
const revert = (id: string, headers?: Record<string, string>) => request('/api/v1/audit/' + id + '/revert', 'POST', {}, headers);

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_relations_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_relations_itest');
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  await pool.query('DELETE FROM tenants');
  for (const [tenant, actor] of [[tenantId, actorId], [otherTenant, '019b0000-0000-7000-8000-0000000a0002']] as const) {
    await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Relation tests',now())", [tenant]);
    await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES($2,$1,'human','Writer','writer')", [tenant, actor]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1 || '-grant',$1,'writer','owner')", [tenant]);
  }
});
afterAll(async () => { await pool.end(); await admin.query('DROP DATABASE IF EXISTS taskoid_relations_itest'); await admin.end(); });

describe('US-093 task relations API', () => {
  it('reads the same cross-project edge from both ends, deduplicates it and leaves the task ETag and manual block untouched', async () => {
    const a = await create('Review design');
    const b = await create('Ship design', (await project()).id);
    const initial = await request(taskPath(b.ref));
    expect(initial.headers.get('etag')).toBe('"1"');
    const edge = await link(a.ref.toLowerCase(), b.id);
    expect(edge).toMatchObject({ id: expect.stringMatching(/^rel_/), kind: 'blocks', fromTaskId: a.id, toTaskId: b.id, workspaceId: a.workspaceId });
    expect(await link(b.id, a.id, 'blocked_by')).toEqual(edge);
    expect(await list(a.id)).toEqual([{ id: edge.id, kind: 'blocks', direction: 'outgoing', task: { id: b.id, title: b.title, ref: b.ref, statusCategory: b.statusCategory } }]);
    const blocked = [{ id: edge.id, kind: 'blocked_by', direction: 'incoming', task: { id: a.id, title: a.title, ref: a.ref, statusCategory: a.statusCategory } }];
    const current = await request(taskPath(b.id));
    expect(current.headers.get('etag')).toBe(initial.headers.get('etag'));
    expect(await success(current, envelopeSchema(taskGetOutputSchema))).toMatchObject({ task: { blocked: false, blockedReason: null, openBlockerCount: 1, openBlockerRef: a.ref }, relations: blocked });
    const tasks = async () => (await success(await request(API_ROUTES.tasks.path), envelopeSchema(tasksListOutputSchema))).items;
    expect(await tasks()).toContainEqual(expect.objectContaining({ id: b.id, openBlockerCount: 1, openBlockerRef: a.ref }));
    expect((await request(taskPath(a.id) + '/complete', 'POST', {})).status).toBe(200);
    expect(await show(b.id)).toMatchObject({ task: { blocked: false, openBlockerCount: 0, openBlockerRef: null, version: 1 }, relations: [{ task: { statusCategory: 'completed' } }] });
    expect(await tasks()).toContainEqual(expect.objectContaining({ id: b.id, openBlockerCount: 0, openBlockerRef: null }));
    expect((await unlink(b.id, edge.id)).status).toBe(200);
    expect(await list(b.id)).toEqual([]);
    expect((await request(taskPath(b.id))).headers.get('etag')).toBe('"1"');
    expect((await audit()).map((item) => item.action)).toEqual(['task_relation.create', 'task_relation.delete']);
  });

  it('keeps relates_to symmetric and duplicate_of directed and returns validation or not_found without auditing failures', async () => {
    const a = await create('A');
    const b = await create('B');
    const foreign = await create('Foreign', undefined, otherTenant);
    const symmetric = await link(b.id, a.id, 'relates_to');
    expect([symmetric.fromTaskId, symmetric.toTaskId]).toEqual([a.id, b.id].sort());
    expect(await link(a.id, b.id, 'relates_to')).toEqual(symmetric);
    const copy = await link(a.id, b.id, 'duplicate_of');
    expect((await link(b.id, a.id, 'duplicate_of')).id).not.toBe(copy.id);
    expect(await list(b.id)).toContainEqual(expect.objectContaining({ id: copy.id, direction: 'incoming', kind: 'duplicate_of' }));
    expect(await list(a.id)).toContainEqual(expect.objectContaining({ id: symmetric.id, direction: 'symmetric', kind: 'relates_to' }));
    expect(await list(b.id)).toContainEqual(expect.objectContaining({ id: symmetric.id, direction: 'symmetric', kind: 'relates_to' }));
    expect(await (await add(a.id, a.id)).json()).toMatchObject({ code: 'validation' });
    expect(await (await add(a.id, foreign.id)).json()).toMatchObject({ code: 'not_found' });
    expect(await (await request(relationPath(foreign.id))).json()).toMatchObject({ code: 'not_found' });
    expect(await (await unlink(foreign.id, symmetric.id)).json()).toMatchObject({ code: 'not_found' });
    expect(await audit()).toHaveLength(3);
  });

  it('serializes competing block writes so opposite directions cannot both commit', async () => {
    const a = await create('A');
    const b = await create('B');
    const writes = await Promise.all([add(a.id, b.id), add(b.id, a.id)]);
    expect(writes.map((response) => response.status).sort()).toEqual([200, 409]);
    const conflict = writes.find((response) => response.status === 409);
    expect(await conflict?.json()).toMatchObject({ code: 'conflict', details: { reason: 'relation_cycle' } });
    expect(await audit()).toHaveLength(1);
  });

  it('revalidates deletion reverts for cycles, equal re-adds and trashed targets; reverts a live create once', async () => {
    const a = await create('A');
    const b = await create('B');
    const ab = await link(a.id, b.id);
    expect((await unlink(a.id, ab.id)).status).toBe(200);
    const deletion = await event(ab.id, 'delete');
    const ba = await link(b.id, a.id);
    const before = await audit();
    expect(await (await revert(deletion)).json()).toMatchObject({ code: 'conflict', details: { reason: 'relation_cycle' } });
    expect(await audit()).toEqual(before);
    const creation = await event(ba.id, 'create');
    expect((await revert(creation)).status).toBe(200);
    expect(await (await revert(creation)).json()).toMatchObject({ details: { reason: 'stale_revert' } });
    expect((await request(taskPath(b.id), 'DELETE')).status).toBe(200);
    expect(await (await revert(deletion)).json()).toMatchObject({ details: { reason: 'stale_revert' } });
    expect((await request(taskPath(b.id) + '/restore', 'POST', {})).status).toBe(200);
    const restored = await success(await revert(deletion), envelopeSchema(auditRevertOutputSchema));
    expect(restored).toMatchObject({ revertedEventId: deletion, entityType: 'task_relation', entity: { fromTaskId: a.id, toTaskId: b.id } });
    expect(restored.entity.id).toBe(ab.id);
    expect(await (await revert(deletion)).json()).toMatchObject({ details: { reason: 'stale_revert' } });
  });

  it('replays a concurrent keyed deletion revert committed after the initial receipt lookup', async () => {
    const a = await create('A');
    const b = await create('B');
    const edge = await link(a.id, b.id);
    expect((await unlink(a.id, edge.id)).status).toBe(200);
    const deletion = await event(edge.id, 'delete');
    const keyedRevert = () => revert(deletion, { 'Idempotency-Key': 'concurrent-relation-revert' });
    const latestFor = deps.audit.latestFor;
    let committedBody = '';
    const latest = vi.spyOn(deps.audit, 'latestFor').mockImplementationOnce(async (...args) => {
      const committed = await keyedRevert();
      expect(committed.status).toBe(200);
      expect(committed.headers.get('Idempotent-Replayed')).toBeNull();
      committedBody = await committed.text();
      return latestFor(...args);
    });
    try {
      const replayed = await keyedRevert();
      expect(replayed.status).toBe(200);
      expect(replayed.headers.get('Idempotent-Replayed')).toBe('true');
      expect(await replayed.text()).toBe(committedBody);
      expect(await list(a.id)).toEqual([expect.objectContaining({ id: edge.id })]);
      expect((await audit()).map((item) => item.action)).toEqual(['task_relation.create', 'task_relation.delete', 'task_relation.revert']);
    } finally { latest.mockRestore(); }
  });

  it('preserves the edge identity and refuses to revert an older deletion after undoing the original creation', async () => {
    const a = await create('A');
    const b = await create('B');
    const edge = await link(a.id, b.id, 'relates_to');
    const creation = await event(edge.id, 'create');
    expect((await unlink(a.id, edge.id)).status).toBe(200);
    const deletion = await event(edge.id, 'delete');
    expect(await success(await revert(deletion), envelopeSchema(auditRevertOutputSchema))).toMatchObject({ entity: { id: edge.id } });
    expect(await list(a.id)).toContainEqual(expect.objectContaining({ id: edge.id }));
    const restored = await event(edge.id, 'revert');
    expect(await (await revert(restored)).json()).toMatchObject({ code: 'conflict', details: { reason: 'revert_unsupported' } });
    expect(await success(await revert(creation), envelopeSchema(auditRevertOutputSchema))).toMatchObject({ entity: { id: edge.id } });
    expect(await list(a.id)).toEqual([]);
    const before = await audit();
    expect(before.map(({ action, entityId }) => [action, entityId])).toEqual(
      ['create', 'delete', 'revert', 'revert'].map((action) => ['task_relation.' + action, edge.id]),
    );
    const stale = await revert(deletion);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'conflict', details: { reason: 'stale_revert' } });
    expect(await list(a.id)).toEqual([]);
    expect(await audit()).toEqual(before);
  });

  it('hides a trashed task’s edges, includes them in cycle checks until purge, and restores the original edge', async () => {
    const a = await create('A');
    const b = await create('B');
    const c = await create('C');
    const ab = await link(a.id, b.id);
    await link(b.id, c.id);
    expect((await request(taskPath(b.id), 'DELETE')).status).toBe(200);
    expect(await list(a.id)).toEqual([]);
    expect(await show(c.id)).toMatchObject({ task: { openBlockerCount: 0 }, relations: [] });
    expect(await (await add(c.id, a.id)).json()).toMatchObject({ details: { reason: 'relation_cycle' } });
    expect((await request(taskPath(b.id) + '/restore', 'POST', {})).status).toBe(200);
    expect(await list(a.id)).toContainEqual(expect.objectContaining({ id: ab.id }));
    expect((await request(taskPath(b.id), 'DELETE')).status).toBe(200);
    expect(await deps.maintenance.purgeTrash('2100-01-01T00:00:00Z')).toMatchObject({ tasks: 1 });
    expect((await pool.query('SELECT count(*)::int AS total FROM task_relations')).rows).toEqual([{ total: 0 }]);
    expect(await (await revert(await event(ab.id, 'create'))).json()).toMatchObject({ details: { reason: 'stale_revert' } });
    expect((await add(c.id, a.id)).status).toBe(200);
  });

  it('does not expose unreadable tasks or their blocker counts and lets agents with task scopes edit edges directly', async () => {
    const hidden = await create('Hidden blocker', (await project()).id);
    const target = await create('Visible target');
    const edge = await link(hidden.id, target.id);
    const visibleProjectId = decodePublicId('prj', target.projectId);
    if (!visibleProjectId) throw new Error('Invalid fixture project');
    const identity: Identity = { ...user, tenantId, tenantSlug: tenantId, tenantName: 'Relations', memberId: null, staffRole: 'owner',
      scopes: ['tasks:read', 'tasks:update'], projectAccess: { mode: 'listed', projectIds: [visibleProjectId] },
      actor: { id: actorId, tenantId, kind: 'agent', userId: user.userId, displayName: 'Agent', agentKind: 'other', hostLabel: null, color: 'gray', disabledAt: null } };
    const scoped = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
    scoped.use('*', async (context, next) => { context.set('identity', identity); context.set('sessionId', null); await next(); });
    registerTaskRelationRoutes(scoped, deps);
    const local = (path: string, method: string, body?: unknown) => scoped.request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    expect(await (await local(relationPath(target.id), 'GET')).json()).toMatchObject({ data: { relations: [] } });
    expect(await (await local(relationPath(target.id), 'POST', { kind: 'blocked_by', taskId: hidden.id })).json()).toMatchObject({ code: 'not_found' });
    expect(await (await local(relationPath(target.id) + '/' + edge.id, 'DELETE')).json()).toMatchObject({ code: 'not_found' });
    expect(await getTask({ identity, tenantCreationMode: 'open' }, target.id, deps)).toMatchObject({ ok: true, value: { task: { openBlockerCount: 0 }, relations: [] } });
    const scopedList = await listTasks({ identity, tenantCreationMode: 'open' }, { limit: '1' }, deps);
    expect(scopedList).toMatchObject({ ok: true, value: { items: [{ id: target.id, openBlockerCount: 0 }], nextCursor: null } });
    const other = await create('Another visible task');
    const added = await success(await local(relationPath(target.id), 'POST', { kind: 'relates_to', taskId: other.id }), envelopeSchema(taskRelationWriteResultSchema));
    expect((await local(relationPath(target.id) + '/' + added.relation.id, 'DELETE')).status).toBe(200);
    identity.scopes = ['tasks:read'];
    expect((await local(relationPath(target.id), 'POST', { kind: 'blocks', taskId: other.id })).status).toBe(403);
  });
});
