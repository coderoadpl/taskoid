import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { API_PATHS, API_ROUTES, envelopeSchema, taskCreateOutputSchema } from '@taskoid/contract';
import { encodePublicId, type PublicIdPrefix } from '@taskoid/domain';
import * as schema from '#adapters/db/schema.js';
import {
  actors, auditCounters, auditEvents, comments, projects, sections, statuses, taskRelations, tasks, tenantAdmins, tenants, workLogs, workLogTasks,
} from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { integrationTimeout } from '../../scripts/runner-speed.js';

const database = `taskoid_agent_feed_itest_${process.pid}`;
const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = `/${database}`;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const origin = 'http://localhost:46317';
const tenantId = 'agent-feed-fixture';
const outside = 'agent-feed-foreign';
const owner = { userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true };
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const pid = (prefix: PublicIdPrefix, id: string) => z.string().parse(encodePublicId(prefix, id));
const workspaceId = uuid(1);
const ownerActor = uuid(2);
const codexActor = uuid(3);
const claudeActor = uuid(4);
const project = (n: number) => uuid(100 + n);
const status = (n: number) => uuid(200 + n);
const task = (n: number) => uuid(300 + n);
const log = (n: number) => uuid(400 + n);
const event = (n: number) => uuid(500 + n);
const commentId = uuid(600);
const sectionId = uuid(700);
const relation = (n: number) => uuid(900 + n);
const at = (minute: number) => new Date(Date.UTC(2020, 11, 7, 10, minute));
const createdAt = at(0);
const endpoint = API_ROUTES.agentFeed;
const headers = { host: new URL(origin).host, 'x-tenant': tenantId };
const envelope = z.object({ ok: z.literal(true), data: endpoint.contract.output });
const readers = {
  'listed-feed-reader': { projectAccess: { mode: 'listed', projectIds: [project(0)] }, scopes: ['projects:read', 'tasks:read', 'comments:read', 'worklogs:read', 'audit:read'] },
  'redacted-feed-reader': { scopes: ['projects:read', 'tasks:read', 'comments:read', 'worklogs:read', 'audit:read'] },
  'taskless-feed-reader': { scopes: ['projects:read', 'worklogs:read', 'audit:read', 'sensitive:read'] },
  'narrow-feed-reader': { scopes: ['projects:read'] },
} as const;
const readerSchema = z.enum(['listed-feed-reader', 'redacted-feed-reader', 'taskless-feed-reader', 'narrow-feed-reader']);
const writer = 'codex-writer';
const apiEvents = { create: '', edit: '', note: '', link: '' };
let app: ReturnType<typeof buildApp>;
let databaseCreated = false;

vi.mock(import('#core/index.js'), async (load) => {
  const core = await load();
  const resolveIdentity: typeof core.resolveIdentity = async (...args) => {
    const result = await core.resolveIdentity(...args);
    if (!result.ok) return result;
    if (result.value.userId === writer) return { ok: true, value: { ...result.value, actor: {
      id: codexActor, tenantId, kind: 'agent', displayName: 'Codex', userId: null, agentKind: 'codex', hostLabel: 'mac', color: '#0ea5e9', disabledAt: null,
    } } };
    const reader = readerSchema.safeParse(result.value.userId);
    if (!reader.success) return result;
    const grant = readers[reader.data];
    return { ok: true, value: {
      ...result.value, ...('projectAccess' in grant ? { projectAccess: { mode: 'listed', projectIds: [...grant.projectAccess.projectIds] } } : {}),
      scopes: [...grant.scopes],
    } };
  };
  return { ...core, resolveIdentity };
});

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const env = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: origin });
  if (!env.success) throw new Error(env.error.message);
  const deps = createDeps({ ...env.data, APP_BASE_URL: origin }, { db, email: { sendMail: async () => {} } });
  app = buildApp({ ...deps, clock: { nowIso: () => at(30).toISOString() }, authPort: { getAuthenticatedUser: async (requestHeaders) => {
    const authorization = requestHeaders.get('authorization');
    const reader = readerSchema.safeParse(authorization);
    if (reader.success) return { ...owner, userId: reader.data };
    if (authorization === writer) return { ...owner, userId: writer };
    return authorization === 'fixture' ? owner : null;
  } } });
  await db.insert(tenants).values([
    { id: tenantId, slug: tenantId, publicId: workspaceId, name: 'Agent feed', createdAt: createdAt.toISOString() },
    { id: outside, slug: outside, name: 'Other workspace', createdAt: createdAt.toISOString() },
  ]);
  await db.insert(tenantAdmins).values([
    { id: 'grant-owner', role: 'owner', userId: owner.userId, tenantId },
    ...[...readerSchema.options, writer].map((userId): typeof tenantAdmins.$inferInsert => ({ id: `grant-${userId}`, role: 'admin', userId, tenantId })),
  ]);
  await db.insert(actors).values([
    { id: ownerActor, tenantId, kind: 'human', displayName: owner.name, userId: owner.userId },
    ...[...readerSchema.options, writer].map((userId, n): typeof actors.$inferInsert => ({ id: uuid(10 + n), tenantId, kind: 'human', displayName: userId, userId })),
    { id: codexActor, tenantId, kind: 'agent', displayName: 'Codex', agentKind: 'codex', hostLabel: 'mac' },
    { id: claudeActor, tenantId, kind: 'agent', displayName: 'Claude', agentKind: 'claude-code', hostLabel: 'linux' },
  ]);
  await db.insert(projects).values([
    { id: project(0), tenantId, key: 'PA', name: 'Normal', createdAt, updatedAt: createdAt },
    { id: project(1), tenantId, key: 'PB', name: 'Sensitive', createdAt, updatedAt: createdAt, sensitivity: 'sensitive' },
    { id: project(2), tenantId: outside, key: 'OUT', name: 'Other project' },
    { id: project(3), tenantId, key: 'PC', name: 'Unlisted', createdAt, updatedAt: createdAt },
  ]);
  await db.insert(statuses).values([0, 1, 3].map((n): typeof statuses.$inferInsert => ({ id: status(n), tenantId, projectId: project(n), name: 'Doing', rank: 'a1', category: 'started' })));
  await db.insert(sections).values({ id: sectionId, tenantId, projectId: project(1), name: 'Private', rank: 'a1', createdAt, updatedAt: createdAt });
  await db.insert(tasks).values([[0, 0], [1, 1], [2, 0], [3, 3], [4, 1]].map(([n = 0, p = 0]): typeof tasks.$inferInsert => ({
    id: task(n), tenantId, workspaceId, projectId: project(p), statusId: status(p), statusCategory: 'started', ref: `T-${n + 1}`, title: `Task ${n}`,
    rank: `a${n + 1}`, createdAt, updatedAt: createdAt, createdBy: owner.userId, createdByActorId: ownerActor, updatedByActorId: ownerActor,
    ...(n === 4 ? { deletedAt: createdAt } : {}),
  })));
  await db.insert(comments).values({ id: commentId, tenantId, taskId: task(0), kind: 'note', body: 'Agent note', authorActorId: codexActor, createdAt });
  const workLog = (n: number, projectId: string | null, minute: number): typeof workLogs.$inferInsert => ({
    id: log(n), tenantId, projectId, agentKind: 'codex', state: 'active', startedAt: createdAt, lastActivityAt: at(minute), host: 'mac',
    nativeSessionId: `session-${n}`, summary: `Summary ${n}`,
  });
  await db.insert(workLogs).values([
    workLog(0, project(0), 10), { ...workLog(1, project(1), 11), state: 'ended' },
    { ...workLog(2, null, 12), agentKind: 'claude-code', host: 'linux', repoRoot: '/repo' },
    { ...workLog(3, null, 13), tenantId: outside }, workLog(4, project(0), 26), workLog(5, project(0), 8),
  ]);
  await db.insert(workLogTasks).values([
    { tenantId, workLogId: log(2), taskId: task(0) }, { tenantId, workLogId: log(4), taskId: task(1) }, { tenantId, workLogId: log(5), taskId: task(4) },
  ]);
  const audit = (n: number, minute: number, actorId: string, entityType: string, entityId: string, action: string,
    changes: typeof auditEvents.$inferInsert.changes = []): typeof auditEvents.$inferInsert => ({
    id: event(n), tenantId, seq: BigInt(n), at: at(minute), actorUserId: owner.userId, actorId, source: 'hook', requestId: `event-${n}`,
    entityType, entityId, action, changes,
  });
  await db.insert(auditEvents).values([
    audit(1, 20, codexActor, 'task', pid('tsk', task(0)), 'task.update', [{ field: 'title', before: 'Old', after: 'Task 0' }]),
    audit(2, 21, ownerActor, 'task', pid('tsk', task(0)), 'task.update', [{ field: 'title', before: 'Task 0', after: 'Human edit' }]),
    audit(3, 22, claudeActor, 'task', pid('tsk', task(1)), 'task.update'),
    audit(4, 23, codexActor, 'task', pid('tsk', task(2)), 'task.update', [{ field: 'projectId', before: pid('prj', project(1)), after: pid('prj', project(0)) }]),
    audit(5, 24, codexActor, 'comment', pid('cmt', commentId), 'comment.create'),
    audit(6, 25, codexActor, 'status', pid('sts', status(0)), 'status.update'),
    audit(7, 26, claudeActor, 'work_log', pid('wl', log(2)), 'work_log.update'),
    audit(8, 19, codexActor, 'section', pid('sec', sectionId), 'section.update'),
    audit(9, 15, codexActor, 'task_relation', pid('rel', relation(0)), 'task_relation.create', relationChanges(0, 2)),
    audit(10, 16, codexActor, 'task_relation', pid('rel', relation(1)), 'task_relation.create', relationChanges(0, 3)),
    audit(11, 17, codexActor, 'project', pid('prj', project(0)), 'project.update', [nameChange, parentChange]),
    audit(12, 14, codexActor, 'work_log', wl(0), 'work_log.update', [parentWorkLogChange]),
    audit(13, 13, codexActor, 'status', pid('sts', status(9)), 'status.delete', [{ field: 'projectId', before: pid('prj', project(0)), after: null }]),
    audit(14, 18, codexActor, 'section', pid('sec', uuid(701)), 'section.delete', [{ field: 'projectId', before: pid('prj', project(3)), after: null }]),
    audit(15, 9, codexActor, 'task_relation', pid('rel', relation(2)), 'task_relation.create', relationChanges(0, 1)),
  ]);
  await db.insert(auditCounters).values({ id: uuid(800), tenantId, seq: 15n });
  const created = envelopeSchema(taskCreateOutputSchema).parse(await write(API_PATHS.tasks, 'POST', {
    title: 'Agent task', projectId: pid('prj', project(0)), statusId: pid('sts', status(0)),
  }));
  if (!created.ok) throw new Error('Expected a created task');
  const createdTask = created.data.task.id;
  await write(API_PATHS.taskUpdate.replace(':id', createdTask), 'PATCH', { title: 'Agent edit' });
  await write(API_PATHS.commentCreate.replace(':id', createdTask), 'POST', { body: 'Agent comment' });
  await write(API_PATHS.workLogLinkTask.replace(':id', wl(0)).replace(':taskId', pid('tsk', task(3))), 'PUT', { relation: 'supporting' });
  const recorded = z.object({ rows: z.array(z.object({ id: z.uuid(), action: z.string(), actor_id: z.uuid() })) })
    .parse(await pool.query('SELECT id, action, actor_id FROM audit_events WHERE tenant_id = $1 AND seq > 15 ORDER BY seq', [tenantId])).rows;
  expect(recorded.map(({ action, actor_id }) => [action, actor_id])).toEqual(
    ['task.create', 'task.update', 'comment.create', 'work_log.link_task'].map((action) => [action, codexActor]),
  );
  for (const [n, name] of (['create', 'edit', 'note', 'link'] as const).entries()) {
    const row = recorded[n];
    if (row === undefined) throw new Error('Missing audit event');
    apiEvents[name] = pid('aud', row.id);
  }
  await pool.query('UPDATE work_logs SET last_activity_at = $1 WHERE id = $2', [at(10), log(0)]);
  await seedHistory();
}, integrationTimeout(30_000));

const history = 'agent-feed-history';
const hp = (n: number) => uuid(2100 + n);
const hs = (n: number) => uuid(2200 + n);
const ht = (n: number) => uuid(2300 + n);
const hl = (n: number) => uuid(2400 + n);
const he = (n: number) => pid('aud', uuid(2500 + n));
const hr = (n: number) => uuid(2900 + n);
const historyOwner = uuid(2002);
const historyCodex = uuid(2003);
const historySection = uuid(2709);
const historyTask = (n: number, p: number, extra: Partial<typeof tasks.$inferInsert> = {}): typeof tasks.$inferInsert => ({
  id: ht(n), tenantId: history, workspaceId: uuid(2001), projectId: hp(p), statusId: hs(p), statusCategory: 'started', ref: `H-${n + 1}`,
  title: `History ${n}`, rank: `a${n + 1}`, createdAt, updatedAt: createdAt, createdBy: owner.userId, createdByActorId: historyOwner,
  updatedByActorId: historyOwner, ...extra,
});
const historyLog = (n: number, p: number, minute: number): typeof workLogs.$inferInsert => ({
  id: hl(n), tenantId: history, projectId: hp(p), agentKind: 'codex', state: 'active', startedAt: createdAt, lastActivityAt: at(minute),
  host: 'mac', nativeSessionId: `history-${n}`,
});
const taintOf = async (id: string) => z.object({ rows: z.array(z.object({ sensitive_tainted: z.boolean() })) })
  .parse(await pool.query('SELECT sensitive_tainted FROM work_logs WHERE id = $1', [id])).rows[0]?.sensitive_tainted;
const taint = (n: number) => taintOf(hl(n));
const htsk = (n: number) => pid('tsk', ht(n));
const hwl = (n: number) => pid('wl', hl(n));
const hprj = (n: number) => pid('prj', hp(n));
const historyRelation = (from: number, to: number) => [
  { field: 'fromTaskId', before: null, after: htsk(from) }, { field: 'toTaskId', before: null, after: htsk(to) },
];
const hiddenProjectParent = { field: 'parentId', before: hprj(1), after: hprj(2) };
const hiddenLogParent = { field: 'parentWorkLogId', before: hwl(3), after: hwl(1) };
const movedLogParent = { field: 'parentWorkLogId', before: null, after: hwl(2) };
const movedTaskLink = { field: 'tasks', before: null, after: { taskId: htsk(2), relation: 'primary' } };

const seedHistory = async () => {
  await db.insert(tenants).values({ id: history, slug: history, publicId: uuid(2001), name: 'Agent feed history', createdAt: createdAt.toISOString() });
  await db.insert(tenantAdmins).values([
    { id: 'grant-history-owner', role: 'owner', userId: owner.userId, tenantId: history },
    { id: 'grant-history-redacted', role: 'admin', userId: 'redacted-feed-reader', tenantId: history },
  ]);
  await db.insert(actors).values([
    { id: historyOwner, tenantId: history, kind: 'human', displayName: owner.name, userId: owner.userId },
    { id: uuid(2004), tenantId: history, kind: 'human', displayName: 'redacted-feed-reader', userId: 'redacted-feed-reader' },
    { id: historyCodex, tenantId: history, kind: 'agent', displayName: 'Codex', agentKind: 'codex', hostLabel: 'mac' },
  ]);
  await db.insert(projects).values([
    { id: hp(0), tenantId: history, key: 'HA', name: 'Normal', createdAt, updatedAt: createdAt },
    { id: hp(1), tenantId: history, key: 'HB', name: 'Sensitive', createdAt, updatedAt: createdAt, sensitivity: 'sensitive' },
    { id: hp(2), tenantId: history, key: 'HC', name: 'Other normal', createdAt, updatedAt: createdAt },
    { id: hp(3), tenantId: history, key: 'HD', name: 'Turns sensitive', createdAt, updatedAt: createdAt },
  ]);
  await db.insert(statuses).values([0, 1, 2, 3].map((n): typeof statuses.$inferInsert => ({ id: hs(n), tenantId: history, projectId: hp(n), name: 'Doing', rank: 'a1', category: 'started' })));
  await db.insert(tasks).values([historyTask(0, 0), historyTask(1, 0), historyTask(2, 0), historyTask(3, 1), historyTask(4, 2)]);
  await db.insert(workLogs).values([historyLog(0, 0, 20), historyLog(1, 0, 21), historyLog(2, 0, 22), historyLog(3, 1, 23), historyLog(4, 0, 24)]);
  await db.insert(workLogTasks).values({ tenantId: history, workLogId: hl(0), taskId: ht(3) });
  await db.insert(taskRelations).values({
    id: hr(0), tenantId: history, workspaceId: uuid(2001), kind: 'blocks', fromTaskId: ht(0), toTaskId: ht(1), createdByActorId: historyCodex, createdAt,
  });
  const audit = (n: number, minute: number, actorId: string, entityType: string, entityId: string, action: string,
    changes: typeof auditEvents.$inferInsert.changes = []): typeof auditEvents.$inferInsert => ({
    id: uuid(2500 + n), tenantId: history, seq: BigInt(n), at: at(minute), actorUserId: owner.userId, actorId, source: 'hook',
    requestId: `history-${n}`, entityType, entityId, action, changes,
  });
  await db.insert(auditEvents).values([
    audit(1, 1, historyOwner, 'task', htsk(2), 'task.update', [{ field: 'projectId', before: hprj(1), after: hprj(0) }]),
    audit(2, 1, historyOwner, 'work_log', hwl(2), 'work_log.update', [{ field: 'projectId', before: hprj(1), after: hprj(0) }]),
    audit(3, 2, historyCodex, 'task_relation', pid('rel', hr(0)), 'task_relation.create'),
    audit(4, 3, historyCodex, 'task_relation', pid('rel', hr(1)), 'task_relation.create', historyRelation(0, 4)),
    audit(5, 4, historyCodex, 'task_relation', pid('rel', hr(2)), 'task_relation.create', historyRelation(0, 2)),
    audit(6, 5, historyCodex, 'task_relation', pid('rel', hr(3)), 'task_relation.delete', [{ field: 'toTaskId', before: htsk(1), after: null }]),
    audit(7, 6, historyCodex, 'task_relation', pid('rel', hr(4)), 'task_relation.create', historyRelation(0, 1)),
    audit(8, 7, historyCodex, 'task_relation', pid('rel', hr(4)), 'task_relation.delete'),
    audit(9, 8, historyCodex, 'project', hprj(0), 'project.update', [hiddenProjectParent]),
    audit(10, 9, historyCodex, 'work_log', hwl(4), 'work_log.update', [hiddenLogParent]),
    audit(11, 10, historyCodex, 'work_log', hwl(4), 'work_log.update', [movedLogParent]),
    audit(12, 11, historyCodex, 'work_log', hwl(4), 'work_log.link_task', [movedTaskLink]),
    audit(13, 12, historyCodex, 'work_log', hwl(0), 'work_log.update', [{ field: 'title', before: 'Old', after: 'New' }]),
    audit(14, 13, historyCodex, 'status', pid('sts', hs(9)), 'status.update', [{ field: 'name', before: 'Old', after: 'New' }]),
    audit(15, 14, historyCodex, 'status', pid('sts', hs(9)), 'status.delete', [{ field: 'projectId', before: hprj(0), after: null }]),
    audit(16, 15, historyCodex, 'section', pid('sec', historySection), 'section.update', [{ field: 'name', before: 'Old', after: 'New' }]),
    audit(17, 16, historyCodex, 'section', pid('sec', historySection), 'section.delete', [{ field: 'projectId', before: hprj(0), after: null }]),
  ]);
  await pool.query('DELETE FROM tasks WHERE id = $1', [ht(3)]);
};

afterAll(async () => {
  await pool.end();
  if (databaseCreated) await admin.query(`DROP DATABASE ${database}`);
  await admin.end();
});

const write = async (path: string, method: string, body: unknown): Promise<unknown> => {
  const response = await app.request(path, { method, headers: { ...headers, authorization: writer, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const raw: unknown = await response.json();
  expect(response.status, JSON.stringify(raw)).toBe(200);
  return raw;
};
const feed = async (authorization: string, query = '', tenant = tenantId) => {
  const response = await app.request(`${endpoint.path}${query}`, { headers: { ...headers, 'x-tenant': tenant, authorization } });
  expect(response.status).toBe(200);
  return envelope.parse(await response.json()).data;
};
const ids = (page: Awaited<ReturnType<typeof feed>>) => page.items.map(({ id }) => id);
const aud = (n: number) => pid('aud', event(n));
const wl = (n: number) => pid('wl', log(n));

const pages = async (authorization: string, limit: number, cursor: string | null = null, seen: string[] = []): Promise<string[]> => {
  const page = await feed(authorization, `?limit=${limit}${cursor === null ? '' : `&cursor=${cursor}`}`);
  const all = [...seen, ...ids(page)];
  return page.nextCursor === null ? all : pages(authorization, limit, page.nextCursor, all);
};
const linkChange = { field: 'tasks', before: null, after: { taskId: pid('tsk', task(3)), relation: 'supporting' } };
const relationChanges = (from: number, to: number) => [
  { field: 'fromTaskId', before: null, after: pid('tsk', task(from)) }, { field: 'toTaskId', before: null, after: pid('tsk', task(to)) },
];
const nameChange = { field: 'name', before: 'Old', after: 'Normal' };
const parentChange = { field: 'parentId', before: pid('prj', project(3)), after: pid('prj', project(1)) };
const parentWorkLogChange = { field: 'parentWorkLogId', before: null, after: pid('wl', log(1)) };
const changesOf = (page: Awaited<ReturnType<typeof feed>>, id: string) => {
  const item = page.items.find((candidate) => candidate.id === id);
  return item?.kind === 'audit' ? item.changes : undefined;
};

it('merges agent audit events and work logs newest first and leaves out human events and other workspaces', async () => {
  const page = await feed('fixture');
  expect(ids(page)).toEqual([
    apiEvents.link, apiEvents.note, apiEvents.edit, apiEvents.create, wl(4),
    aud(7), aud(6), aud(5), aud(4), aud(3), aud(1), aud(8), aud(14), aud(11), aud(10), aud(9), aud(12), aud(13), wl(2), wl(1), wl(0), aud(15), wl(5),
  ]);
  expect(page.nextCursor).toBeNull();
  expect(page.items.find(({ id }) => id === wl(1))).toMatchObject({ summary: 'Summary 1', state: 'ended', displayState: 'ended' });
  expect(page.items.find(({ id }) => id === wl(2))).toMatchObject({ projectId: null, taskIds: [pid('tsk', task(0))], agentKind: 'claude-code' });
  expect(page.items.find(({ id }) => id === wl(5))).toMatchObject({ projectId: pid('prj', project(0)), taskIds: [] });
  expect(page.items.find(({ id }) => id === aud(5))).toMatchObject({ projectId: pid('prj', project(0)), actorId: pid('act', codexActor), host: 'mac' });
  expect(page.items.find(({ id }) => id === aud(6))).toMatchObject({ projectId: pid('prj', project(0)) });
  expect(page.items.find(({ id }) => id === aud(8))).toMatchObject({ projectId: pid('prj', project(1)) });
  expect(page.items.find(({ id }) => id === aud(13))).toMatchObject({ projectId: pid('prj', project(0)) });
  expect(page.items.find(({ id }) => id === aud(14))).toMatchObject({ projectId: pid('prj', project(3)) });
  expect(page.items.find(({ id }) => id === apiEvents.link)).toMatchObject({ projectId: pid('prj', project(0)), changes: [linkChange] });
  expect(changesOf(page, aud(11))).toEqual([nameChange, parentChange]);
  expect(changesOf(page, aud(12))).toEqual([parentWorkLogChange]);
});

it('applies the kind, agent, host, action, project and unrouted filters', async () => {
  expect(ids(await feed('fixture', '?kind=worklog&unrouted=true'))).toEqual([wl(2)]);
  expect(ids(await feed('fixture', '?agentKind=claude-code'))).toEqual([aud(7), aud(3), wl(2)]);
  expect(ids(await feed('fixture', '?host=linux'))).toEqual([aud(7), aud(3), wl(2)]);
  expect(ids(await feed('fixture', '?action=task.update'))).toEqual([apiEvents.edit, aud(4), aud(3), aud(1)]);
  expect(ids(await feed('fixture', `?projectId=${pid('prj', project(0))}`))).toEqual([
    apiEvents.link, apiEvents.note, apiEvents.edit, apiEvents.create, wl(4), aud(6), aud(5), aud(4), aud(1), aud(11), aud(9), aud(12), aud(13), wl(0), wl(5),
  ]);
  expect(ids(await feed('fixture', '?unrouted=true'))).toEqual([aud(7), wl(2)]);
});

it('pages through the merged feed with the cursor without gaps or repeats, across a work log and an event at the same instant', async () => {
  const all = ids(await feed('fixture'));
  for (const limit of [1, 2, 4]) expect(await pages('fixture', limit)).toEqual(all);
  expect(await pages('listed-feed-reader', 1)).toEqual(ids(await feed('listed-feed-reader')));
}, integrationTimeout(15_000));

it('scopes a listed token to its projects, with tasks created there, without unrouted logs or events whose history left them', async () => {
  const page = await feed('listed-feed-reader');
  expect(ids(page)).toEqual([
    apiEvents.link, apiEvents.note, apiEvents.edit, apiEvents.create, aud(6), aud(5), aud(1), aud(11), aud(12), aud(13), wl(0),
  ]);
  expect(page.items.find(({ id }) => id === apiEvents.link)).toMatchObject({ changes: [] });
  expect(changesOf(page, aud(11))).toEqual([nameChange]);
  expect(changesOf(page, aud(12))).toEqual([]);
});

it('hides unrouted and sensitive work logs and events tied to sensitive projects without sensitive:read', async () => {
  const page = await feed('redacted-feed-reader');
  expect(ids(page)).toEqual([
    apiEvents.link, apiEvents.note, apiEvents.edit, apiEvents.create, aud(6), aud(5), aud(1), aud(14), aud(11), aud(10), aud(12), aud(13), wl(0),
  ]);
  expect(page.items.find(({ id }) => id === wl(0))).toMatchObject({ summary: 'Summary 0' });
  expect(page.items.find(({ id }) => id === apiEvents.link)).toMatchObject({ changes: [linkChange] });
  expect(changesOf(page, aud(11))).toEqual([nameChange]);
  expect(changesOf(page, aud(12))).toEqual([]);
  expect(ids(await feed('redacted-feed-reader', '?unrouted=true'))).toEqual([]);
});

it('drops linked task changes and task relation events for a token without tasks:read', async () => {
  const page = await feed('taskless-feed-reader');
  expect(ids(page)).toEqual(expect.arrayContaining([wl(4), wl(5), aud(11), aud(12)]));
  for (const relationEvent of [aud(9), aud(10), aud(15)]) expect(ids(page)).not.toContain(relationEvent);
  expect(page.items.find(({ id }) => id === apiEvents.link)).toMatchObject({ changes: [] });
});

it('requires identity, a work log or audit scope and the same workspace', async () => {
  expect((await app.request(endpoint.path, { headers })).status).toBe(401);
  expect((await app.request(endpoint.path, { headers: { ...headers, authorization: 'narrow-feed-reader' } })).status).toBe(403);
  expect((await app.request(endpoint.path, { headers: { ...headers, authorization: 'fixture', 'x-tenant': outside } })).status).toBe(404);
});

it('resolves relation endpoints from the live row, the event and the earlier create, and attributes same-project relations', async () => {
  const page = await feed('fixture', '', history);
  expect(ids(page)).toEqual([
    hwl(4), hwl(3), hwl(2), hwl(1), hwl(0), he(17), he(16), he(15), he(14), he(13), he(12), he(11), he(10), he(9), he(8), he(7), he(6), he(5), he(4), he(3),
  ]);
  for (const [event, projectId] of [[3, hprj(0)], [8, hprj(0)], [5, hprj(0)], [4, null], [6, null], [14, hprj(0)], [16, hprj(0)]] as const) {
    expect(page.items.find(({ id }) => id === he(event))).toMatchObject({ projectId });
  }
  const routed = [hwl(4), hwl(3), hwl(2), hwl(1), hwl(0), he(17), he(16), he(15), he(14), he(13), he(12), he(11), he(10), he(9), he(8), he(7), he(5), he(3)];
  expect(ids(await feed('fixture', '?unrouted=false', history))).toEqual(routed);
  expect(ids(await feed('fixture', `?projectId=${hprj(0)}`, history))).toEqual(routed.filter((id) => id !== hwl(3)));
  expect(changesOf(page, he(9))).toEqual([hiddenProjectParent]);
  expect(changesOf(page, he(10))).toEqual([hiddenLogParent]);
  expect(changesOf(page, he(11))).toEqual([movedLogParent]);
  expect(changesOf(page, he(12))).toEqual([movedTaskLink]);
});

it('keeps relations, parents and linked tasks hidden when one side is unknown, sensitive or moved out of a sensitive project', async () => {
  const page = await feed('redacted-feed-reader', '', history);
  expect(ids(page)).toEqual([hwl(4), hwl(2), hwl(1), he(17), he(16), he(15), he(14), he(12), he(11), he(10), he(9), he(8), he(7), he(4), he(3)]);
  for (const event of [9, 10, 11, 12]) expect(changesOf(page, he(event))).toEqual([]);
  expect(ids(await feed('redacted-feed-reader', `?projectId=${hprj(0)}`, history))).toEqual([
    hwl(4), hwl(2), hwl(1), he(17), he(16), he(15), he(14), he(12), he(11), he(10), he(9), he(8), he(7), he(3),
  ]);
});

it('keeps a WorkLog redacted after the sensitive task it was linked to is purged', async () => {
  expect(z.object({ rows: z.array(z.unknown()) }).parse(await pool.query('SELECT 1 FROM worklog_tasks WHERE work_log_id = $1', [hl(0)])).rows).toEqual([]);
  expect(await taint(0)).toBe(true);
  const page = await feed('redacted-feed-reader', '?kind=worklog', history);
  expect(ids(page)).not.toContain(hwl(0));
  expect(ids(await feed('fixture', '?kind=worklog', history))).toContain(hwl(0));
});

it('latches the sensitive taint on links, moves and sensitivity changes and never clears it', async () => {
  await db.insert(tasks).values([historyTask(5, 0), historyTask(6, 1)]);
  await db.insert(workLogs).values([historyLog(5, 3, 0), historyLog(6, 0, 0), historyLog(7, 0, 0), historyLog(8, 1, 0)]);
  await db.insert(workLogTasks).values({ tenantId: history, workLogId: hl(6), taskId: ht(5) });
  expect([await taint(5), await taint(6), await taint(7), await taint(8)]).toEqual([false, false, false, true]);
  await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [hp(3)]);
  await pool.query('UPDATE tasks SET project_id = $1, status_id = $2 WHERE id = $3', [hp(1), hs(1), ht(5)]);
  await db.insert(workLogTasks).values({ tenantId: history, workLogId: hl(7), taskId: ht(6) });
  expect([await taint(5), await taint(6), await taint(7)]).toEqual([true, true, true]);
  await pool.query("UPDATE projects SET sensitivity = 'normal' WHERE id = $1", [hp(3)]);
  await pool.query('UPDATE work_logs SET sensitive_tainted = false, project_id = $1 WHERE id = $2', [hp(0), hl(5)]);
  expect(await taint(5)).toBe(true);
});

const readAs = async <T>(authorization: string, path: string, schema: z.ZodType<T>, tenant = tenantId) => {
  const response = await app.request(path, { headers: { ...headers, 'x-tenant': tenant, authorization } });
  const raw: unknown = await response.json();
  expect(response.status, JSON.stringify(raw)).toBe(200);
  return z.object({ ok: z.literal(true), data: schema }).parse(raw).data;
};
const auditIds = async (authorization: string) =>
  (await readAs(authorization, `${API_PATHS.audit}?limit=100`, API_ROUTES.audit.contract.output, history)).items.map(({ id }) => id);

it('hides audit events of a normal-project WorkLog linked to a sensitive task, before and after the task is purged', async () => {
  await db.insert(tasks).values(historyTask(9, 1, { rank: 'a9' }));
  await db.insert(workLogs).values(historyLog(9, 0, 25));
  await db.insert(workLogTasks).values({ tenantId: history, workLogId: hl(9), taskId: ht(9) });
  await db.insert(auditEvents).values({
    id: uuid(2540), tenantId: history, seq: 40n, at: at(25), actorUserId: owner.userId, actorId: historyCodex, source: 'hook', requestId: 'history-40',
    entityType: 'work_log', entityId: hwl(9), action: 'work_log.update', changes: [{ field: 'title', before: 'Old', after: 'New' }],
  });
  expect(await auditIds('redacted-feed-reader')).not.toContain(he(40));
  expect(await auditIds('fixture')).toContain(he(40));
  await pool.query('DELETE FROM tasks WHERE id = $1', [ht(9)]);
  expect(await auditIds('redacted-feed-reader')).not.toContain(he(40));
  expect(await auditIds('fixture')).toContain(he(40));
});

it('hides audit events of a WorkLog whose live sensitive task link outlived a cleared taint latch', async () => {
  await db.insert(tasks).values(historyTask(10, 1));
  await db.insert(workLogs).values(historyLog(10, 0, 26));
  await db.insert(workLogTasks).values({ tenantId: history, workLogId: hl(10), taskId: ht(10) });
  await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL session_replication_role = 'replica'`);
    await tx.update(workLogs).set({ sensitiveTainted: false }).where(eq(workLogs.id, hl(10)));
  });
  await db.insert(auditEvents).values({
    id: uuid(2541), tenantId: history, seq: 41n, at: at(26), actorUserId: owner.userId, actorId: historyCodex, source: 'hook', requestId: 'history-41',
    entityType: 'work_log', entityId: hwl(10), action: 'work_log.update', changes: [{ field: 'title', before: 'Old', after: 'New' }],
  });
  expect(await taint(10)).toBe(false);
  expect(await auditIds('redacted-feed-reader')).not.toContain(he(41));
  expect(await auditIds('fixture')).toContain(he(41));
});

it('redacts a tainted normal-project WorkLog without sensitive:read and keeps agent writes to it free of project conflicts', async () => {
  expect(await taintOf(log(4))).toBe(true);
  await write(API_PATHS.workLogEvent.replace(':id', wl(4)), 'POST', {
    sourceEventId: 'tainted-1', eventName: 'activity', data: { note: 'secret' }, summary: 'Secret summary', artifacts: [{ kind: 'file', value: 'secret.ts' }],
  });
  await write(API_PATHS.workLogUpsert.replace(':agentKind', 'codex').replace(':id', 'session-4'), 'PUT', { host: 'mac', summary: 'Upserted secret' });
  const detailPath = API_PATHS.workLogGet.replace(':id', wl(4));
  const listed = async (authorization: string) =>
    (await readAs(authorization, `${API_PATHS.workLogs}?limit=100`, API_ROUTES.workLogs.contract.output)).items.find(({ id }) => id === wl(4));
  expect(await listed('redacted-feed-reader')).toMatchObject({ summary: '[sensitive]', artifacts: [] });
  expect(await readAs('redacted-feed-reader', detailPath, API_ROUTES.workLogGet.contract.output)).toMatchObject({ summary: '[sensitive]', artifacts: [], events: [] });
  expect(await listed('taskless-feed-reader')).toMatchObject({ summary: 'Upserted secret', artifacts: [{ kind: 'file', value: 'secret.ts' }] });
  const full = await readAs('taskless-feed-reader', detailPath, API_ROUTES.workLogGet.contract.output);
  expect(full).toMatchObject({ summary: 'Upserted secret', artifacts: [{ kind: 'file', value: 'secret.ts' }] });
  expect(full.events).toEqual([expect.objectContaining({ data: { note: 'secret' } })]);
});
