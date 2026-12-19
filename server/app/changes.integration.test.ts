import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  API_PATHS, API_ROUTES, changesPageSchema, commentWriteResultSchema, envelopeSchema, epicWriteResultSchema,
  labelWireSchema, projectWireSchema, sectionWireSchema, syncSnapshotSchema, taskCreateOutputSchema, taskRelationWriteResultSchema,
  type SyncSnapshot,
} from '@taskoid/contract';
import { decodePublicId, encodePublicId, type Actor } from '@taskoid/domain';
import { exerciseReceiptWindowElapsed, exerciseStaleWriteRejection, exerciseSyncReplay } from '../../scripts/sync-replay-test-driver.js';
import { createAuditRepository } from '#adapters/db/audit-repository.js';
import { createChangeFeed } from '#adapters/db/change-feed-repository.js';
import { createCommentRepository } from '#adapters/db/comments-repository.js';
import { createProjectCatalog } from '#adapters/db/projects-repository.js';
import { createTenantAccessReader, createTenantDomainRepository, createTenantRepository } from '#adapters/db/repositories.js';
import * as schema from '#adapters/db/schema.js';
import { createTaskRepository } from '#adapters/db/tasks-repository.js';
import { createSyncSnapshotReader } from '#adapters/db/sync-snapshot-repository.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import { createWorkspaceRepository } from '#adapters/db/workspace-repository.js';
import { listChanges, readSyncSnapshot, type Ctx } from '#core/index.js';
import { buildApp } from './app.js';
import { baseDeps } from './testing.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
const dbName = 'taskoid_changes_itest';
url.pathname = '/' + dbName;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const tenant = 'changes-main';
const other = 'changes-other';
const owner = '019b0000-0000-7000-8000-0000000d0001';
const foreignOwner = '019b0000-0000-7000-8000-0000000d0002';
const agent = '019b0000-0000-7000-8000-0000000d0003';
const agentActor: Actor = { id: agent, tenantId: tenant, kind: 'agent', displayName: 'Claude', userId: null,
  agentKind: 'claude-code', hostLabel: 'dev-box', color: 'amber', disabledAt: null };
const now = '2026-12-03T10:00:00.000Z';
const cutoff = '2026-09-04T10:00:00.000Z';
const expiredAt = '2026-09-04T09:59:59.999999Z';
let clockNow = now;
const deps = { ...baseDeps(), ids: createUuidV7Generator(), catalog: createProjectCatalog(db), tasks: createTaskRepository(db), comments: createCommentRepository(db),
  workspaces: createWorkspaceRepository(db),
  audit: createAuditRepository(db), changes: createChangeFeed(db), syncSnapshots: createSyncSnapshotReader(db),
  liveStream: { pollMs: 20, heartbeatMs: 60_000, retryMs: 3000, maxPerIdentity: 6, recheckMs: 0, maxQueuedBytes: 1024 * 1024 },
  tenants: createTenantRepository(db), tenantAccess: createTenantAccessReader(db), tenantDomains: createTenantDomainRepository(db),
  authPort: { getAuthenticatedUser: async (headers: Headers) => {
    const authorization = headers.get('authorization');
    const userId = authorization === 'Bearer fixture-sync-agent' ? 'sync-agent'
      : authorization === 'Bearer fixture-owner' ? 'owner' : headers.get('x-test-user');
    return userId === null ? null : { userId, email: `${userId}@example.test`, name: userId, emailVerified: true, sessionId: 'changes-test-session' };
  } }, clock: { nowIso: () => clockNow } };
const app = buildApp(deps);
const replayTenant = { id: tenant, slug: tenant, name: 'Change tests' };
const replayApp = buildApp({ ...deps,
  tenantDomains: { ...deps.tenantDomains, findByDomain: async () => null },
  tenants: { ...deps.tenants, findBySlug: async (slug) => slug === tenant ? replayTenant : null },
  tenantAccess: { ...deps.tenantAccess, findMember: async () => null,
    findStaffGrant: async (userId, lookup) => (userId === 'owner' || userId === 'sync-agent') && 'tenantId' in lookup && lookup.tenantId === tenant
      ? { tenant: replayTenant, staffRole: 'owner' } : null },
  workspaces: { ...deps.workspaces, findActor: async (tenantId, userId) => tenantId !== tenant ? null : userId === 'sync-agent'
    ? agentActor : userId === 'owner' ? { ...agentActor, id: owner, kind: 'human', userId, displayName: 'Owner', agentKind: null, hostLabel: null, color: 'gray' } : null },
});
const send = (route: string, method = 'GET', body?: unknown, extra: Record<string, string> = {}, signal?: AbortSignal) => app.request(route, {
  method, headers: { 'x-tenant': tenant, 'x-test-user': 'owner', 'content-type': 'application/json', ...extra },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal === undefined ? {} : { signal }),
});
const success = async <T>(res: Response, parser: { parse(raw: unknown): { ok: true; data: T } | { ok: false } }) => {
  const raw: unknown = await res.json();
  expect(res.status, JSON.stringify(raw)).toBe(200);
  const parsed = parser.parse(raw);
  if (!parsed.ok) throw new Error('Expected success');
  return parsed.data;
};
const createTask = async (title: string, extra: Record<string, string> = {}) => (await success(
  await send(API_PATHS.tasks, 'POST', { title }, extra), envelopeSchema(taskCreateOutputSchema))).task;
const changes = async (query = '', extra: Record<string, string> = {}) =>
  success(await send(API_PATHS.changes + query, 'GET', undefined, extra), envelopeSchema(changesPageSchema));

const getSnapshot = async (extra: Record<string, string> = {}): Promise<SyncSnapshot> =>
  success(await send(API_PATHS.syncSnapshot, 'GET', undefined, extra), envelopeSchema(syncSnapshotSchema));

const insertEvent = async (entityType: string, entityId: string, action: string, recorded: readonly { field: string; before: unknown; after: unknown }[] = [], at = now) => {
  const counter = await pool.query<{ seq: string }>('UPDATE audit_counters SET seq = seq + 1 WHERE tenant_id = $1 RETURNING seq::text AS seq', [tenant]);
  const seq = counter.rows[0]?.seq;
  if (seq === undefined) throw new Error('Missing audit counter');
  await pool.query(`INSERT INTO audit_events(id,tenant_id,seq,at,actor_user_id,actor_id,source,request_id,entity_type,entity_id,action,changes)
    VALUES($1,$2,$3,$10::timestamptz,'agent:claude',$4,'mcp',$5,$6,$7,$8,$9::jsonb)`, [randomUUID(), tenant, seq, agent, randomUUID(), entityType, entityId, action, JSON.stringify(recorded), at]);
  return seq;
};
const insertAgentEvent = (entityId: string) => insertEvent('task', entityId, 'task.update');
const internal = (prefix: 'prj' | 'tsk', publicId: string) => {
  const id = decodePublicId(prefix, publicId);
  if (id === null) throw new Error(`Not a ${prefix} id: ${publicId}`);
  return id;
};
const readerOf = (projectIds: string[]): Ctx => ({ tenantCreationMode: 'open', identity: {
  userId: 'owner', email: 'owner@example.test', name: 'owner', emailVerified: true, tenantId: tenant, tenantSlug: tenant, tenantName: 'Change tests',
  staffRole: null, memberId: 'reader', projectAccess: { mode: 'listed', projectIds },
} });

const sse = (response: Response) => {
  const body = response.body;
  if (body === null) throw new Error('stream has no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const until = async (predicate: (text: string) => boolean) => {
    while (!predicate(text)) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      text += decoder.decode(chunk.value);
    }
    return true;
  };
  return { until, text: () => text };
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${dbName}`);
  await migrate(db, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => {
  clockNow = now;
  await pool.query('DELETE FROM tenants');
  for (const id of [tenant, other]) await pool.query("INSERT INTO tenants(id,slug,name,created_at) VALUES($1,$1,'Change tests',$2)", [id, now]);
  for (const [actorId, id] of [[owner, tenant], [foreignOwner, other]] as const) {
    await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,user_id) VALUES($1,$2,'human','owner','owner')", [actorId, id]);
    await pool.query("INSERT INTO tenant_admins(id,tenant_id,user_id,role) VALUES($1 || '-owner',$1,'owner','owner')", [id]);
  }
  await pool.query("INSERT INTO actors(id,tenant_id,kind,display_name,agent_kind,host_label,color) VALUES($1,$2,'agent','Claude','claude-code','dev-box','amber')", [agent, tenant]);
});
afterAll(async () => { await pool.end(); await admin.query(`DROP DATABASE IF EXISTS ${dbName}`); await admin.end(); });

describe('the sync snapshot with Postgres', () => {
  it.each([0x13579bdf, 0x2468ace1, 0xd15c0])('converges after randomized disconnects and a stale cursor (seed %i)', async (seed) => {
    const task = await createTask('Sync fixture');
    const { start, keys } = await exerciseSyncReplay({
      seed, workspace: tenant, taskId: task.id, taskVersion: task.version,
      ownerActorId: encodePublicId('act', owner) ?? '', agentActorId: encodePublicId('act', agent) ?? '',
      serve: async (input, init) => replayApp.request(input, init),
      expireCursor: async () => { await insertEvent('task', task.id, 'task.update', [], expiredAt); },
      authoritative: getSnapshot,
    });
    const effects = await pool.query<{ key: string; count: number }>(`SELECT idempotency_key AS key, count(*)::int AS count
      FROM audit_events WHERE tenant_id = $1 AND seq > $2 AND idempotency_key IS NOT NULL GROUP BY idempotency_key ORDER BY idempotency_key`, [tenant, start]);
    expect(effects.rows).toEqual(keys.sort().map((key) => ({ key, count: 1 })));
  }, 30_000);

  it.each([
    { scenario: 'rejects a stale queued edit after an agent edit and keeps the next write queued', seed: 0xc0f11c7, run: exerciseStaleWriteRejection },
    { scenario: 'blocks an attempted write after the receipt window elapses', seed: 0xe7a1, run: exerciseReceiptWindowElapsed },
  ])('$scenario (seed $seed)', async ({ seed, run }) => {
    const task = await createTask('Sync fixture');
    await run({ seed, workspace: tenant, taskId: task.id, taskVersion: task.version,
      serve: async (input, init) => replayApp.request(input, init), authoritative: getSnapshot,
    });
  });

  it('returns the authoritative scoped catalog with the workspace head', async () => {
    const home = await success(await send(API_ROUTES.projectCreate.path, 'POST', { key: 'SHOW', name: 'Visible' }), envelopeSchema(projectWireSchema));
    const hidden = await success(await send(API_ROUTES.projectCreate.path, 'POST', { key: 'HIDE', name: 'Hidden', sensitivity: 'sensitive', description: 'Private project notes' }), envelopeSchema(projectWireSchema));
    const trashed = await success(await send(API_ROUTES.projectCreate.path, 'POST', { key: 'OLD', name: 'Trashed' }), envelopeSchema(projectWireSchema));
    const section = await success(await send(API_ROUTES.sectionCreate.path, 'POST', { projectId: home.id, name: 'Personal queue' }), envelopeSchema(sectionWireSchema));
    const label = await success(await send(API_ROUTES.labelCreate.path, 'POST', { name: 'Sync label' }), envelopeSchema(labelWireSchema));
    const { epic } = await success(await send(API_ROUTES.epicCreate.path, 'POST', { name: 'Cross-project epic' }), envelopeSchema(epicWriteResultSchema));
    const task = async (projectId: string, title: string, extra: Record<string, unknown> = {}) => (await success(
      await send(API_PATHS.tasks, 'POST', { projectId, title, ...extra }), envelopeSchema(taskCreateOutputSchema))).task;
    const first = await task(home.id, 'First', { description: 'Full task body', epicId: epic.id, sectionId: section.id, labelIds: [label.id] });
    const second = await task(home.id, 'Second');
    const third = await task(hidden.id, 'Hidden task', { epicId: epic.id, description: 'Private task notes',
      blocked: true, blockedReason: 'Private blocker notes', externalRefs: [{ source: 'fixture', id: 'private-ref' }] });
    const deleted = await task(home.id, 'Deleted');
    const orphan = await task(trashed.id, 'Task in trashed project', { epicId: epic.id });
    const foreign = await createTask('Other workspace', { 'x-tenant': other });
    const addComment = async (taskId: string) => (await success(await send(API_PATHS.taskComments.replace(':id', taskId), 'POST', { body: 'A comment' }),
      envelopeSchema(commentWriteResultSchema))).comment;
    const visibleComment = await addComment(first.id);
    const hiddenComment = await addComment(third.id);
    await addComment(orphan.id);
    const addRelation = async (taskId: string) => (await success(await send(API_PATHS.taskRelations.replace(':id', first.id), 'POST', { kind: 'blocks', taskId }),
      envelopeSchema(taskRelationWriteResultSchema))).relation;
    const inside = await addRelation(second.id);
    const across = await addRelation(third.id);
    await addRelation(orphan.id);
    expect((await send(API_PATHS.taskDelete.replace(':id', deleted.id), 'DELETE')).status).toBe(200);
    expect((await send(API_ROUTES.projectArchive.path.replace(':id', hidden.id), 'POST', {})).status).toBe(200);
    await pool.query('UPDATE projects SET deleted_at = $1 WHERE tenant_id = $2 AND id = $3', [now, tenant, internal('prj', trashed.id)]);

    const full = await getSnapshot();
    expect(full.seq).toBe((await changes()).nextSeq);
    expect(full.snapshot.workspace).toMatchObject({ slug: tenant, createdAt: now });
    expect(full.snapshot.projects).toEqual(expect.arrayContaining([home, expect.objectContaining({ id: hidden.id, archivedAt: now, description: 'Private project notes' })]));
    expect(full.snapshot.projects.some(({ id }) => id === trashed.id)).toBe(false);
    expect(full.snapshot.tasks.map((item) => item.id).sort()).toEqual([first.id, second.id, third.id].sort());
    expect(full.snapshot.tasks.find((item) => item.id === first.id)).toMatchObject({ description: 'Full task body', sectionId: section.id, labelIds: [label.id] });
    expect(full.snapshot.tasks.find(({ id }) => id === third.id)).toMatchObject({ description: 'Private task notes',
      blockedReason: 'Private blocker notes', externalRefs: [{ source: 'fixture', id: 'private-ref' }] });
    expect(full.snapshot.tasks.some((item) => item.id === foreign.id)).toBe(false);
    expect(full.snapshot.labels).toEqual([label]);
    expect(full.snapshot.sections).toEqual([section]);
    expect(full.snapshot.comments.map(({ id }) => id).sort()).toEqual([visibleComment.id, hiddenComment.id].sort());
    expect(full.snapshot.taskRelations.map(({ id }) => id).sort()).toEqual([inside.id, across.id].sort());
    expect(full.snapshot.epics).toMatchObject([{ id: epic.id, progress: { total: 2 } }]);

    const scoped = readerOf([internal('prj', home.id)]);
    const read = async (scopes: string[], projectAccess = scoped.identity.projectAccess) => {
      const result = await readSyncSnapshot({ ...scoped, identity: { ...scoped.identity, scopes, ...(projectAccess === undefined ? {} : { projectAccess }) } }, deps);
      if (!result.ok) throw new Error(result.error.code);
      return result.value;
    };
    const grants = ['changes:read', 'projects:read', 'epics:read', 'tasks:read', 'comments:read'];
    const allowed = await read(grants);
    expect(allowed.seq).toBe(full.seq);
    expect(allowed.snapshot.projects.map(({ id }) => id)).toEqual([home.id]);
    expect(allowed.snapshot.statuses.length).toBeGreaterThan(0);
    expect(allowed.snapshot.statuses.every(({ projectId }) => projectId === home.id)).toBe(true);
    expect(allowed.snapshot.sections).toEqual([section]);
    expect(allowed.snapshot.tasks.map(({ id }) => id).sort()).toEqual([first.id, second.id].sort());
    expect(allowed.snapshot.comments).toEqual([visibleComment]);
    expect(allowed.snapshot.taskRelations).toEqual([inside]);
    expect(allowed.snapshot.epics).toMatchObject([{ id: epic.id, progress: { total: 1 } }]);
    expect(allowed.snapshot).toMatchObject({ workspace: null, labels: [] });
    expect((await read(['changes:read', 'tasks:read'])).snapshot).toMatchObject({ projects: [], statuses: [], sections: [], comments: [] });
    expect((await read(['changes:read', 'epics:read', 'comments:read'])).snapshot).toMatchObject({
      tasks: [], comments: [], taskRelations: [], epics: [{ id: epic.id, progress: { total: 0 } }],
    });

    const allProjects = { mode: 'all_including_future' } as const;
    const redacted = (await read(grants, allProjects)).snapshot;
    expect(redacted.projects.find(({ id }) => id === hidden.id)).toMatchObject({ name: 'Hidden', description: '[sensitive]' });
    expect(redacted.tasks.find(({ id }) => id === third.id)).toMatchObject({ title: 'Hidden task', description: '[sensitive]',
      blockedReason: '[sensitive]', externalRefs: [] });
    expect(redacted.comments).toEqual([visibleComment]);
    expect(redacted.taskRelations).toEqual(full.snapshot.taskRelations);
    expect(redacted.epics).toEqual(full.snapshot.epics);
    expect((await read([...grants, 'sensitive:read', 'workspace:read', 'labels:read'], allProjects)).snapshot).toEqual(full.snapshot);

    const everything: Parameters<ReturnType<typeof createSyncSnapshotReader>['read']>[1] = { projectIds: null, workspace: true,
      projects: true, statuses: true, sections: true, labels: true, tasks: true, epics: true, comments: true, sensitive: true };
    const measure = async (access = everything) => {
      const probe = await createSyncSnapshotReader(db, { maxRows: -1, maxBytes: -1 }).read(tenant, access);
      if (!('overBudget' in probe)) throw new Error('A negative budget must refuse');
      return probe.overBudget;
    };
    const unbounded = await createSyncSnapshotReader(db).read(tenant, everything);
    if ('overBudget' in unbounded) throw new Error('The default budget must serve a small workspace');
    const { rows, bytes } = await measure();
    expect(rows).toBe(unbounded.projects.length + unbounded.statuses.length + unbounded.sections.length + unbounded.labels.length
      + unbounded.tasks.length + unbounded.epics.length + unbounded.comments.length + unbounded.taskRelations.length);
    expect(await createSyncSnapshotReader(db, { maxRows: rows, maxBytes: bytes }).read(tenant, everything)).toEqual(unbounded);
    expect(await createSyncSnapshotReader(db, { maxRows: rows - 1, maxBytes: bytes }).read(tenant, everything))
      .toEqual({ overBudget: { rows, bytes, maxRows: rows - 1, maxBytes: bytes } });
    expect(await createSyncSnapshotReader(db, { maxRows: rows, maxBytes: bytes - 1 }).read(tenant, everything))
      .toEqual({ overBudget: { rows, bytes, maxRows: rows, maxBytes: bytes - 1 } });
    const narrowed = await measure({ ...everything, projectIds: [internal('prj', home.id)] });
    expect(narrowed.rows).toBeLessThan(rows);
    expect(narrowed.bytes).toBeLessThan(bytes);
    expect((await measure({ ...everything, comments: false })).rows).toBe(rows - unbounded.comments.length);
    const tight = buildApp({ ...deps, syncSnapshots: createSyncSnapshotReader(db, { maxRows: rows - 1, maxBytes: bytes }) });
    const refused = await tight.request(API_PATHS.syncSnapshot, { headers: { 'x-tenant': tenant, 'x-test-user': 'owner' } });
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ ok: false, code: 'payload_too_large', details: { rows, maxRows: rows - 1 } });
    await task(home.id, 'Large', { description: 'x'.repeat(32_768) });
    const grown = await measure();
    expect(grown.rows).toBe(rows + 1);
    expect(grown.bytes - bytes).toBeGreaterThan(32_768);
    expect((await app.request(API_PATHS.syncSnapshot, { headers: { 'x-tenant': tenant } })).status).toBe(401);
    const noAccess = await send(API_PATHS.syncSnapshot, 'GET', undefined, { 'x-test-user': 'unaffiliated' });
    expect(noAccess.status).toBe(404);
    expect(await noAccess.json()).toMatchObject({ code: 'workspace_not_found' });
  });

  it('does not expose a task update or cursor advance before their transaction commits', async () => {
    const task = await createTask('Before');
    const before = await getSnapshot();
    const writer = await pool.connect();
    try {
      await writer.query('BEGIN');
      await writer.query('UPDATE tasks SET title = $1 WHERE tenant_id = $2 AND id = $3', ['After', tenant, internal('tsk', task.id)]);
      await writer.query('UPDATE audit_counters SET seq = seq + 1 WHERE tenant_id = $1', [tenant]);
      await writer.query(`INSERT INTO audit_events (id, tenant_id, seq, at, actor_user_id, source, request_id, entity_type, entity_id, action, changes)
        SELECT $1, tenant_id, seq, $2::timestamptz, 'owner', 'api', $3, 'task', $4, 'task.update', '[]'::jsonb FROM audit_counters WHERE tenant_id = $5`,
      [randomUUID(), now, randomUUID(), task.id, tenant]);
      expect(await getSnapshot()).toEqual(before);
      await writer.query('COMMIT');
    } finally {
      await writer.query('ROLLBACK');
      writer.release();
    }
    const after = await getSnapshot();
    expect(after.seq).toBe(String(BigInt(before.seq) + 1n));
    expect(after.snapshot.tasks).toMatchObject([{ id: task.id, title: 'After' }]);
    expect((await changes(`?since=${before.seq}`)).items).toMatchObject([{ seq: after.seq, entityId: task.id }]);
  });
});

describe('the change feed with Postgres', () => {
  it('expires only cursors with missed expired rows, including beyond the first page', async () => {
    const empty = await getSnapshot();
    expect(empty.seq).toBe('0');
    expect(await changes('?since=0')).toEqual({ items: [], nextSeq: '0', hasMore: false });
    await createTask('Retained state');
    const cursor = (await changes()).nextSeq;
    await insertEvent('label', 'first', 'label.update');
    await insertEvent('label', 'second', 'label.update');
    const expired = await insertEvent('label', 'expired', 'label.update', [], expiredAt);
    const boundary = await insertEvent('label', 'boundary', 'label.update', [], cutoff);
    const recent = await insertEvent('label', 'recent', 'label.update');
    const stale = await send(`${API_PATHS.changes}?since=${cursor}&limit=1`);
    expect(stale.status).toBe(410);
    expect(await stale.json()).toMatchObject({ code: 'cursor_expired', details: { nextSeq: recent } });
    const page = await changes(`?since=${expired}&limit=1`);
    expect(page.items.map(({ seq }) => seq)).toEqual([boundary]);
    expect(page).toMatchObject({ nextSeq: boundary, hasMore: true });
    expect((await changes(`?since=${boundary}`)).items.map(({ seq }) => seq)).toEqual([recent]);

    clockNow = '2027-03-04T10:00:00.000Z';
    expect((await send(`${API_PATHS.changes}?since=${boundary}`)).status).toBe(410);
    const quiet = await getSnapshot();
    expect(quiet.seq).toBe(recent);
    expect(await changes(`?since=${quiet.seq}`)).toEqual({ items: [], nextSeq: quiet.seq, hasMore: false });
    expect((await changes('')).nextSeq).toBe(quiet.seq);
    const activity = await pool.query<{ seq: string }>('SELECT seq::text AS seq FROM audit_events WHERE tenant_id = $1 AND seq = $2', [tenant, expired]);
    expect(activity.rows).toEqual([{ seq: expired }]);
  });
  it('pages one workspace in sequence order, resolves projects and names the actor kind', async () => {
    const start = await changes();
    expect(start.items).toEqual([]);
    const created = await send(API_PATHS.tasks, 'POST', { title: 'Watched task' });
    const requestId = created.headers.get('x-request-id');
    const task = (await success(created, envelopeSchema(taskCreateOutputSchema))).task;
    const comment = (await success(await send(API_PATHS.taskComments.replace(':id', task.id), 'POST', { body: 'Hello' }),
      envelopeSchema(commentWriteResultSchema))).comment;
    const foreignTask = await createTask('Foreign task', { 'x-tenant': other });
    const agentSeq = await insertAgentEvent(task.id);

    const page = await changes(`?since=${start.nextSeq}`);
    expect(page.hasMore).toBe(false);
    expect(page.nextSeq).toBe(agentSeq);
    expect(page.items.map((item) => BigInt(item.seq))).toEqual([...page.items.map((item) => BigInt(item.seq))].sort((a, b) => (a < b ? -1 : 1)));
    const taskCreate = page.items.find((item) => item.entityId === task.id && item.actorKind === 'human');
    expect(taskCreate).toMatchObject({ entityType: 'task', actorId: encodePublicId('act', owner), requestId, projectId: task.projectId });
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(page.items.find((item) => item.entityId === comment.id)).toMatchObject({ entityType: 'comment', projectId: task.projectId });
    expect(page.items.at(-1)).toMatchObject({ seq: agentSeq, entityId: task.id, actorKind: 'agent', actorId: encodePublicId('act', agent), requestId: null, projectId: task.projectId });
    expect(page.items.some((item) => item.entityId === foreignTask.id)).toBe(false);
    const foreign = await changes('?since=0', { 'x-tenant': other });
    expect(foreign.items.some((item) => item.entityId === task.id)).toBe(false);
    expect(foreign.items.some((item) => item.entityId === foreignTask.id)).toBe(true);

    const first = await changes(`?since=${start.nextSeq}&limit=1`);
    expect(first.items).toHaveLength(1);
    expect(first.hasMore).toBe(true);
    const ahead = await send(`${API_PATHS.changes}?since=${BigInt(agentSeq) + 5n}`);
    expect(ahead.status).toBe(410);
    expect(await ahead.json()).toMatchObject({ code: 'cursor_expired', details: { nextSeq: agentSeq } });

    expect((await send(API_PATHS.taskDelete.replace(':id', task.id), 'DELETE')).status).toBe(200);
    const afterDelete = await changes(`?since=${agentSeq}`);
    const trashed = afterDelete.items.filter((item) => item.entityId === task.id);
    expect(trashed.length).toBeGreaterThan(0);
    expect(trashed.every((item) => item.projectId === task.projectId)).toBe(true);
  });

  it('streams another write within a poll tick after ready', async () => {
    const stop = new AbortController();
    const stream = sse(await send(API_PATHS.eventsStream, 'GET', undefined, {}, stop.signal));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    const task = await createTask('Live task');
    expect(await stream.until((text) => text.includes(`"entityId":"${task.id}"`))).toBe(true);
    expect(stream.text()).toMatch(/event: change\nid: \d+\ndata: /);
    stop.abort();
  });

  it('resolves every change to the projects it had when it was written, through consecutive moves and an unlink before an endpoint move', async () => {
    const first = await createTask('First in A');
    const second = await createTask('Second in A');
    const moved = await createTask('Travels A to B to C to A');
    const projectA = internal('prj', first.projectId);
    const [projectB, projectC] = [randomUUID(), randomUUID()];
    await pool.query("INSERT INTO projects(id,tenant_id,key,name) VALUES($1,$3,'BEE','Project B'),($2,$3,'CEE','Project C')", [projectB, projectC, tenant]);
    const moveTo = async (from: string, to: string) => {
      await pool.query('UPDATE tasks SET project_id = $1 WHERE id = $2', [to, internal('tsk', moved.id)]);
      return insertEvent('task', moved.id, 'task.update', [{ field: 'projectId', before: encodePublicId('prj', from), after: encodePublicId('prj', to) }]);
    };
    const relation = (action: 'create' | 'delete', from: string, to: string) => insertEvent('task_relation', encodePublicId('rel', randomUUID()) ?? '', `task_relation.${action}`,
      action === 'create'
        ? [{ field: 'fromTaskId', before: null, after: from }, { field: 'toTaskId', before: null, after: to }]
        : [{ field: 'fromTaskId', before: from, after: null }, { field: 'toTaskId', before: to, after: null }]);
    const start = await changes();

    const toB = await moveTo(projectA, projectB);
    const across = await relation('create', first.id, moved.id);
    const deletedInA = await relation('delete', first.id, second.id);
    const toC = await moveTo(projectB, projectC);
    const unlinked = await relation('delete', first.id, moved.id);
    const backToA = await moveTo(projectC, projectA);

    const { rows: records } = await deps.changes.replay(tenant, start.nextSeq, 50, cutoff);
    expect(records.map(({ seq, projectIds, projectMatch, taskIds }) => ({ seq, projectIds, projectMatch, taskIds }))).toEqual([
      { seq: toB, projectIds: [projectB, projectA], projectMatch: 'any', taskIds: [] },
      { seq: across, projectIds: [projectA, projectB], projectMatch: 'all', taskIds: [first.id, moved.id] },
      { seq: deletedInA, projectIds: [projectA], projectMatch: 'all', taskIds: [first.id, second.id] },
      { seq: toC, projectIds: [projectC, projectB], projectMatch: 'any', taskIds: [] },
      { seq: unlinked, projectIds: [projectA, projectC], projectMatch: 'all', taskIds: [first.id, moved.id] },
      { seq: backToA, projectIds: [projectA, projectC], projectMatch: 'any', taskIds: [] },
    ]);

    const seen = async (projectIds: string[]) => {
      const result = await listChanges(readerOf(projectIds), start.nextSeq, 50, deps);
      if (!result.ok) throw new Error(result.error.code);
      return result.value.items.map(({ seq, projectId }) => ({ seq, projectId }));
    };
    expect(await seen([projectA])).toEqual([{ seq: toB, projectId: projectA }, { seq: deletedInA, projectId: projectA }, { seq: backToA, projectId: projectA }]);
    expect(await seen([projectB])).toEqual([{ seq: toB, projectId: projectB }, { seq: toC, projectId: projectB }]);
    expect(await seen([projectC])).toEqual([{ seq: toC, projectId: projectC }, { seq: backToA, projectId: projectC }]);
    expect(await seen([projectA, projectB])).toEqual([
      { seq: toB, projectId: projectB }, { seq: across, projectId: projectA }, { seq: deletedInA, projectId: projectA }, { seq: toC, projectId: projectB },
      { seq: backToA, projectId: projectA }]);
    expect(await seen([projectA, projectC])).toEqual([
      { seq: toB, projectId: projectA }, { seq: deletedInA, projectId: projectA }, { seq: toC, projectId: projectC },
      { seq: unlinked, projectId: projectA }, { seq: backToA, projectId: projectA }]);
  });
});
