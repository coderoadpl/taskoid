import { and, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_PATHS, overviewSchema, portfolioSchema, t3HostMappingsSchema, t3HostMappingWriteResultSchema, workLogDetailSchema, workLogEventResultSchema, workLogLinkResultSchema, workLogsPageSchema, workLogWriteResultSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import * as schema from '#adapters/db/schema.js';
import { actors, auditEvents, projects, statuses, t3HostMappings, tasks, tenantAdmins, tenants, workLogEvents, workLogs, workLogTasks } from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

const database = `taskoid_worklogs_itest_${process.pid}`;
const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = `/${database}`;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const origin = 'http://localhost:46317';
const tenantId = 'worklogs-fixture';
const outside = 'worklogs-foreign';
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const projectId = uuid(100);
const secondProjectId = uuid(101);
const foreignProjectId = uuid(102);
const statusId = uuid(200);
const taskId = uuid(300);
const createdAt = new Date('2026-12-01T10:00:00Z');
const publicId = (prefix: 'prj' | 'tsk', id: string) => encodePublicId(prefix, id) ?? id;
const wire = { project: publicId('prj', projectId), second: publicId('prj', secondProjectId),
  foreignProject: publicId('prj', foreignProjectId), task: publicId('tsk', taskId), missingTask: publicId('tsk', uuid(999)) };
let app: ReturnType<typeof buildApp>;
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const users = { fixture: 'worklog-owner', foreign: 'worklog-foreign-owner' } as const;
const send = (path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; tenant?: string; user?: keyof typeof users } = {}) => app.request(path, {
  method: init.method ?? 'GET',
  headers: { host: new URL(origin).host, 'x-tenant': init.tenant ?? tenantId, authorization: init.user ?? 'fixture', 'content-type': 'application/json', ...init.headers },
  ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
});
const data = async <T>(response: Response, parser: z.ZodType<T>, status = 200) => {
  const raw: unknown = await response.json();
  expect(response.status, JSON.stringify(raw)).toBe(status);
  return z.object({ ok: z.literal(true), data: parser }).parse(raw).data;
};
const problem = async (response: Response, status: number, code: string) => {
  const raw: unknown = await response.json();
  expect(response.status, JSON.stringify(raw)).toBe(status);
  expect(raw).toMatchObject({ ok: false, code });
  return raw;
};
const sessionPath = (session: string) => API_PATHS.workLogUpsert.replace(':agentKind', 'codex').replace(':id', session);
const at = (path: string, id: string) => path.replace(':id', id);
const upsert = (session: string, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  send(sessionPath(session), { method: 'PUT', body: { host: 'macbook', ...body }, headers });
const rowsFor = (session: string) => db.select().from(workLogs).where(and(eq(workLogs.tenantId, tenantId), eq(workLogs.nativeSessionId, session)));

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const env = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: origin });
  if (!env.success) throw new Error(env.error.message);
  const deps = createDeps({ ...env.data, APP_BASE_URL: origin }, { db, email: { sendMail: async () => {} } });
  app = buildApp({ ...deps, authPort: { getAuthenticatedUser: async (requestHeaders) => {
    const authorization = requestHeaders.get('authorization');
    if (authorization !== 'fixture' && authorization !== 'foreign') return null;
    const userId = users[authorization];
    return { userId, email: `${userId}@example.test`, name: userId, emailVerified: true };
  } } });
  await db.insert(tenants).values([
    { id: tenantId, slug: tenantId, publicId: uuid(10), name: 'Work logs', createdAt: createdAt.toISOString() },
    { id: outside, slug: outside, name: 'Foreign', createdAt: createdAt.toISOString() },
  ]);
  await db.insert(tenantAdmins).values([
    { id: 'grant-worklog-owner', role: 'owner', userId: users.fixture, tenantId },
    { id: 'grant-worklog-foreign', role: 'owner', userId: users.foreign, tenantId: outside },
  ]);
  await db.insert(actors).values([
    { id: uuid(1), tenantId, kind: 'human', displayName: 'Owner', userId: users.fixture },
    { id: uuid(2), tenantId: outside, kind: 'human', displayName: 'Foreign owner', userId: users.foreign },
  ]);
  await db.insert(projects).values([
    { id: projectId, tenantId, key: 'WL', name: 'Work logs', createdAt, updatedAt: createdAt },
    { id: secondProjectId, tenantId, key: 'WM', name: 'More work logs', createdAt, updatedAt: createdAt },
    { id: foreignProjectId, tenantId: outside, key: 'FW', name: 'Foreign', createdAt, updatedAt: createdAt },
  ]);
  await db.insert(statuses).values({ id: statusId, tenantId, projectId, name: 'Doing', rank: 'a1', category: 'started' });
  await db.insert(tasks).values({
    id: taskId, tenantId, workspaceId: uuid(10), projectId, statusId, statusCategory: 'started', ref: 'WL-1', title: 'Linked task', rank: 'a00001x',
    createdAt, updatedAt: createdAt, createdBy: users.fixture, createdByActorId: uuid(1), updatedByActorId: uuid(1),
  });
}, 60_000);

afterAll(async () => {
  try {
    closing = true;
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

describe('WorkLog API', () => {
  it('upserts one row per session and replays an Idempotency-Key', async () => {
    const first = await data(await upsert('s-double', { title: 'First pass', localSequence: 1 }), workLogWriteResultSchema);
    const second = await data(await upsert('s-double', { title: 'First pass', localSequence: 1 }), workLogWriteResultSchema);
    expect(second.workLog.id).toBe(first.workLog.id);
    expect(second.workLog.version).toBe(first.workLog.version);
    expect(await rowsFor('s-double')).toHaveLength(1);
    const keyed = await upsert('s-double', { title: 'Second pass', localSequence: 2 }, { 'Idempotency-Key': 'wl-double-2' });
    const changed = await data(keyed, workLogWriteResultSchema);
    expect(changed.workLog).toMatchObject({ title: 'Second pass', version: first.workLog.version + 1, localSequence: 2 });
    expect(keyed.headers.get('etag')).toBe(`"${changed.workLog.version}"`);
    const replay = await upsert('s-double', { title: 'Second pass', localSequence: 2 }, { 'Idempotency-Key': 'wl-double-2' });
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect((await data(replay, workLogWriteResultSchema)).workLog.version).toBe(changed.workLog.version);
    expect(await rowsFor('s-double')).toHaveLength(1);
  });

  it('rejects a stale localSequence and leaves the row untouched', async () => {
    const created = await data(await upsert('s-stale', { title: 'Newest', localSequence: 5 }), workLogWriteResultSchema);
    const stale = await problem(await upsert('s-stale', { title: 'Older', localSequence: 4 }), 409, 'conflict');
    expect(stale).toMatchObject({ details: { reason: 'stale_local_sequence' } });
    const [row] = await rowsFor('s-stale');
    expect(row).toMatchObject({ title: 'Newest', version: created.workLog.version });
  });

  it('settles concurrent upserts of one session on a single row with the newest sequence', async () => {
    const responses = await Promise.all([1, 2, 3, 4, 5].map((sequence) => upsert('s-race', { title: `Race ${sequence}`, localSequence: sequence })));
    expect(responses.map((response) => response.status).every((status) => status === 200 || status === 409)).toBe(true);
    expect(responses[4]?.status).toBe(200);
    const rows = await rowsFor('s-race');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ title: 'Race 5', localSequence: 5 });
  });

  it('stores one event when the same sourceEventId arrives concurrently', async () => {
    const { workLog } = await data(await upsert('s-event-race'), workLogWriteResultSchema);
    const event = { sourceEventId: 'evt-race', eventName: 'turn.completed', localSequence: 1, data: {} };
    const results = await Promise.all([1, 2, 3, 4].map(async () =>
      data(await send(at(API_PATHS.workLogEvent, workLog.id), { method: 'POST', body: event }), workLogEventResultSchema)));
    expect(results.filter((result) => !result.duplicate)).toHaveLength(1);
    expect(await db.select().from(workLogEvents).where(eq(workLogEvents.sourceEventId, 'evt-race'))).toHaveLength(1);
  });

  it('previews an upsert with dryRun without writing', async () => {
    const response = await send(`${sessionPath('s-dry')}?dryRun=true`, { method: 'PUT', body: { host: 'macbook', title: 'Preview' } });
    expect(response.status).toBe(200);
    expect(await rowsFor('s-dry')).toHaveLength(0);
  });

  it('dedupes events on sourceEventId and applies their state fields', async () => {
    const { workLog } = await data(await upsert('s-events'), workLogWriteResultSchema);
    const event = { sourceEventId: 'evt-1', eventName: 'turn.completed', occurredAt: '2026-12-02T10:00:00.000Z', localSequence: 1, data: { turns: 1 }, state: 'idle', summary: 'Done a turn' };
    const first = await data(await send(at(API_PATHS.workLogEvent, workLog.id), { method: 'POST', body: event }), workLogEventResultSchema);
    expect(first).toMatchObject({ duplicate: false, workLog: { state: 'idle', summary: 'Done a turn', version: workLog.version + 1 } });
    const again = await data(await send(at(API_PATHS.workLogEvent, workLog.id), { method: 'POST', body: event }), workLogEventResultSchema);
    expect(again).toMatchObject({ duplicate: true, workLog: { version: first.workLog.version } });
    const stored = await db.select().from(workLogEvents).where(eq(workLogEvents.sourceEventId, 'evt-1'));
    expect(stored).toHaveLength(1);
    const detail = await data(await send(at(API_PATHS.workLogGet, workLog.id)), workLogDetailSchema);
    expect(detail.events.map((e) => e.sourceEventId)).toEqual(['evt-1']);
  });

  it('links a task idempotently without touching its status', async () => {
    const { workLog } = await data(await upsert('s-link'), workLogWriteResultSchema);
    const [before] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    const path = at(API_PATHS.workLogLinkTask, workLog.id).replace(':taskId', wire.task);
    const linked = await data(await send(path, { method: 'PUT', body: { relation: 'supporting' } }), workLogLinkResultSchema);
    expect(linked.link).toEqual({ taskId: wire.task, relation: 'supporting' });
    const repeated = await data(await send(path, { method: 'PUT', body: { relation: 'supporting' } }), workLogLinkResultSchema);
    expect(repeated.workLog.version).toBe(linked.workLog.version);
    const [after] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    expect(after).toMatchObject({ statusId: before?.statusId, statusCategory: before?.statusCategory, version: before?.version });
    const [row] = await rowsFor('s-link');
    expect(await db.select().from(workLogTasks).where(eq(workLogTasks.workLogId, row?.id ?? ''))).toHaveLength(1);
    const detail = await data(await send(at(API_PATHS.workLogGet, workLog.id)), workLogDetailSchema);
    expect(detail.tasks).toEqual([{ taskId: wire.task, relation: 'supporting' }]);
    const filtered = await data(await send(`${API_PATHS.workLogs}?taskId=${wire.task}`), workLogsPageSchema);
    expect(filtered.items.map((item) => item.id)).toEqual([workLog.id]);
    await problem(await send(at(API_PATHS.workLogLinkTask, workLog.id).replace(':taskId', wire.missingTask), { method: 'PUT', body: {} }), 404, 'not_found');
  });

  it('routes and unroutes a work log with an audit entry', async () => {
    const { workLog } = await data(await upsert('s-route'), workLogWriteResultSchema);
    expect(workLog.projectId).toBeNull();
    const routed = await data(await send(at(API_PATHS.workLogRoute, workLog.id), { method: 'POST', body: { projectId: wire.project } }), workLogWriteResultSchema);
    expect(routed.workLog.projectId).toBe(wire.project);
    const inProject = await data(await send(`${API_PATHS.workLogs}?projectId=${wire.project}`), workLogsPageSchema);
    expect(inProject.items.map((item) => item.id)).toContain(workLog.id);
    const unrouted = await data(await send(at(API_PATHS.workLogRoute, workLog.id), { method: 'POST', body: { projectId: null } }), workLogWriteResultSchema);
    expect(unrouted.workLog.projectId).toBeNull();
    const pending = await data(await send(`${API_PATHS.workLogs}?unrouted=true`), workLogsPageSchema);
    expect(pending.items.map((item) => item.id)).toContain(workLog.id);
    await problem(await send(at(API_PATHS.workLogRoute, workLog.id), { method: 'POST', body: { projectId: wire.foreignProject } }), 404, 'not_found');
    const audit = await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityId, workLog.id), eq(auditEvents.action, 'work_log.route')));
    expect(audit).toHaveLength(2);
  });

  it('guards PATCH with If-Match and serves the ETag on GET', async () => {
    const { workLog } = await data(await upsert('s-etag', { projectId: wire.second }), workLogWriteResultSchema);
    const detail = await send(at(API_PATHS.workLogGet, workLog.id));
    expect(detail.headers.get('etag')).toBe(`"${workLog.version}"`);
    await data(detail, workLogDetailSchema);
    const path = at(API_PATHS.workLogUpdate, workLog.id);
    await problem(await send(path, { method: 'PATCH', body: { title: 'Wrong' }, headers: { 'If-Match': `"${workLog.version + 7}"` } }), 412, 'precondition_failed');
    await problem(await send(path, { method: 'PATCH', body: { title: 'Weak' }, headers: { 'If-Match': `W/"${workLog.version}"` } }), 400, 'validation');
    const updated = await send(path, { method: 'PATCH', body: { title: 'Right', state: 'ended' }, headers: { 'If-Match': `"${workLog.version}"` } });
    const body = await data(updated, workLogWriteResultSchema);
    expect(body.workLog).toMatchObject({ title: 'Right', state: 'ended', version: workLog.version + 1 });
    expect(updated.headers.get('etag')).toBe(`"${workLog.version + 1}"`);
    const audit = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, workLog.id), eq(auditEvents.action, 'work_log.update')));
    expect(audit).toHaveLength(1);
  });

  it('keeps work logs inside their tenant', async () => {
    const { workLog } = await data(await upsert('s-isolated', { projectId: wire.project }), workLogWriteResultSchema);
    await problem(await send(at(API_PATHS.workLogGet, workLog.id), { tenant: outside, user: 'foreign' }), 404, 'not_found');
    await problem(await send(at(API_PATHS.workLogUpdate, workLog.id), { method: 'PATCH', body: { title: 'Hijack' }, tenant: outside, user: 'foreign' }), 404, 'not_found');
    const foreignList = await data(await send(API_PATHS.workLogs, { tenant: outside, user: 'foreign' }), workLogsPageSchema);
    expect(foreignList.items).toEqual([]);
    const sameSession = await data(await send(sessionPath('s-isolated'), { method: 'PUT', body: { host: 'macbook' }, tenant: outside, user: 'foreign' }), workLogWriteResultSchema);
    expect(sameSession.workLog.id).not.toBe(workLog.id);
    expect(await rowsFor('s-isolated')).toHaveLength(1);
  });

  it('pages the list by startedAt', async () => {
    const page = await data(await send(`${API_PATHS.workLogs}?limit=2`), workLogsPageSchema);
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).not.toBeNull();
    const rest = await data(await send(`${API_PATHS.workLogs}?limit=100&cursor=${page.nextCursor ?? ''}`), workLogsPageSchema);
    const ids = [...page.items, ...rest.items].map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(rest.nextCursor).toBeNull();
  });

  it('keeps the overview and portfolio answering with work logs present', async () => {
    expect((await send('/api/v1/overview')).status).toBe(200);
    expect((await send('/api/v1/portfolio?from=2026-11-01&to=2026-12-31')).status).toBe(200);
  });
});

describe('T3 thread links', () => {
  const t3Path = (session: string) => API_PATHS.workLogUpsert.replace(':agentKind', 't3-code').replace(':id', session);
  const mappingPath = (host: string) => at(API_PATHS.t3HostMappingPut, host);
  const thread = (env: string, id: string) => `https://app.t3.codes/threads/${env}/${id}`;
  const mappingAudit = () => db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityType, 't3_host_mapping')));

  it('stores host mappings per tenant and flips a legacy T3 log from copy to url', async () => {
    const { workLog } = await data(await send(t3Path('s-legacy-t3'), { method: 'PUT', body: { host: 'studio', t3ThreadId: 'thread-legacy' } }), workLogWriteResultSchema);
    expect(workLog.open).toMatchObject({ kind: 'copy', text: 'thread-legacy' });
    const put = await send(mappingPath('studio'), { method: 'PUT', body: { environmentId: 'env-studio' } });
    expect(put.headers.get('etag')).toBe('"1"');
    expect((await data(put, t3HostMappingWriteResultSchema)).mapping).toMatchObject({ host: 'studio', environmentId: 'env-studio', version: 1 });
    const detail = await data(await send(at(API_PATHS.workLogGet, workLog.id)), workLogDetailSchema);
    expect(detail.open).toEqual({ kind: 'url', url: thread('env-studio', 'thread-legacy') });
    expect((await data(await send(API_PATHS.t3HostMappings), t3HostMappingsSchema)).items).toMatchObject([{ host: 'studio', environmentId: 'env-studio' }]);
    expect((await data(await send(API_PATHS.t3HostMappings, { tenant: outside, user: 'foreign' }), t3HostMappingsSchema)).items).toEqual([]);
    await data(await send(mappingPath('studio'), { method: 'PUT', body: { environmentId: 'env-foreign' }, tenant: outside, user: 'foreign' }), t3HostMappingWriteResultSchema);
    await problem(await send(mappingPath('studio'), { method: 'PUT', body: { environmentId: 'env-stale' }, headers: { 'If-Match': '"2"' } }), 412, 'precondition_failed');
    const moved = await data(await send(mappingPath('studio'), { method: 'PUT', body: { environmentId: 'env-moved' }, headers: { 'If-Match': '"1"' } }), t3HostMappingWriteResultSchema);
    expect(moved.mapping).toMatchObject({ environmentId: 'env-moved', version: 2 });
    await data(await send(mappingPath('studio'), { method: 'PUT', body: { environmentId: 'env-moved' } }), t3HostMappingWriteResultSchema);
    await problem(await send(at(API_PATHS.t3HostMappingDelete, 'studio'), { method: 'DELETE', body: {}, headers: { 'If-Match': '"1"' } }), 412, 'precondition_failed');
    expect((await mappingAudit()).map((event) => event.action)).toEqual(['t3_host_mapping.upsert', 't3_host_mapping.upsert']);
    await data(await send(at(API_PATHS.t3HostMappingDelete, 'studio'), { method: 'DELETE', body: {} }), t3HostMappingWriteResultSchema);
    expect(await db.select().from(t3HostMappings).where(and(eq(t3HostMappings.host, 'studio'), isNull(t3HostMappings.deletedAt))))
      .toEqual([expect.objectContaining({ tenantId: outside, environmentId: 'env-foreign' })]);
    expect(await db.select().from(t3HostMappings).where(and(eq(t3HostMappings.tenantId, tenantId), eq(t3HostMappings.host, 'studio'))))
      .toEqual([expect.objectContaining({ environmentId: 'env-moved', version: 3, deletedAt: expect.any(Date) })]);
    expect(await mappingAudit()).toHaveLength(3);
    await problem(await send(at(API_PATHS.t3HostMappingDelete, 'studio'), { method: 'DELETE', body: {} }), 404, 'not_found');
    const after = await data(await send(at(API_PATHS.workLogGet, workLog.id)), workLogDetailSchema);
    expect(after.open).toMatchObject({ kind: 'copy', text: 'thread-legacy' });
    await problem(await send(mappingPath('-oProxyCommand=x'), { method: 'PUT', body: { environmentId: 'env' } }), 400, 'validation');
    await problem(await send(mappingPath('studio'), { method: 'PUT', body: { environmentId: 'env/1' } }), 400, 'validation');
  });

  it('links a thread idempotently under If-Match and previews it with dryRun', async () => {
    const { workLog } = await data(await upsert('s-link-thread'), workLogWriteResultSchema);
    const path = at(API_PATHS.workLogLinkThread, workLog.id);
    const url = thread('env-1', 'thread-1');
    const preview = await send(`${path}?dryRun=true`, { method: 'POST', body: { url } });
    expect(await preview.json()).toMatchObject({ ok: true, data: { dryRun: true } });
    expect((await rowsFor('s-link-thread'))[0]?.t3ThreadId).toBeNull();
    await problem(await send(path, { method: 'POST', body: { url }, headers: { 'If-Match': `"${workLog.version + 3}"` } }), 412, 'precondition_failed');
    await problem(await send(path, { method: 'POST', body: { url: 't3-thread://env-1/thread-1' } }), 400, 'validation');
    const linked = await send(path, { method: 'POST', body: { url }, headers: { 'If-Match': `"${workLog.version}"` } });
    expect(linked.headers.get('etag')).toBe(`"${workLog.version + 1}"`);
    const body = await data(linked, workLogWriteResultSchema);
    expect(body.workLog).toMatchObject({ t3EnvironmentId: 'env-1', t3ThreadId: 'thread-1', threadUrl: url, open: { kind: 'url', url }, lastActivityAt: workLog.lastActivityAt });
    const repeated = await data(await send(path, { method: 'POST', body: { url } }), workLogWriteResultSchema);
    expect(repeated.workLog.version).toBe(body.workLog.version);
    const audit = await db.select().from(auditEvents).where(and(eq(auditEvents.entityId, workLog.id), eq(auditEvents.action, 'work_log.link_thread')));
    expect(audit).toHaveLength(1);
    await problem(await send(path, { method: 'POST', body: { url }, tenant: outside, user: 'foreign' }), 404, 'not_found');
  });

  it('serves the open action on overview work logs', async () => {
    await data(await send(t3Path('s-overview-t3'), { method: 'PUT', body: { host: 'overview-host', t3ThreadId: 'thread-ov' } }), workLogWriteResultSchema);
    await data(await send(mappingPath('overview-host'), { method: 'PUT', body: { environmentId: 'env-ov' } }), t3HostMappingWriteResultSchema);
    await data(await upsert('s-overview-codex', { host: 'overview-codex', cwd: '/work/repo' }), workLogWriteResultSchema);
    const overview = await data(await send('/api/v1/overview'), overviewSchema);
    const byHost = new Map(overview.activeWorkLogs.map((log) => [log.host, log.open]));
    expect(byHost.get('overview-host')).toEqual({ kind: 'url', url: thread('env-ov', 'thread-ov') });
    expect(byHost.get('overview-codex')).toMatchObject({ kind: 'terminal', host: 'overview-codex', cwd: '/work/repo', argv: ['codex', 'resume', 's-overview-codex'] });
  });

  it('tombstones a deleted mapping and keeps its version monotonic so a stale If-Match fails after recreate', async () => {
    const host = 'tomb-host';
    const session = 's-tomb-t3';
    const { workLog } = await data(await send(t3Path(session), { method: 'PUT', body: { host, t3ThreadId: 'thread-tomb' } }), workLogWriteResultSchema);
    await data(await send(at(API_PATHS.workLogLinkTask, workLog.id).replace(':taskId', wire.task), { method: 'PUT', body: {} }), workLogLinkResultSchema);
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const opens = async () => {
      const detail = await data(await send(at(API_PATHS.workLogGet, workLog.id)), workLogDetailSchema);
      const overview = await data(await send('/api/v1/overview'), overviewSchema);
      const portfolio = await data(await send(`/api/v1/portfolio?from=${day(-3)}&to=${day(3)}`), portfolioSchema);
      const ticks = portfolio.projects.flatMap((project) => [...project.epics.flatMap((epic) => epic.ticks), ...(project.unplanned?.ticks ?? [])]);
      return {
        detail: detail.open,
        overview: overview.activeWorkLogs.find((log) => log.host === host)?.open,
        portfolio: ticks.find((tick) => tick.nativeSessionId === session)?.open,
      };
    };
    const url = (env: string) => ({ kind: 'url', url: thread(env, 'thread-tomb') });
    const copy = { kind: 'copy', text: 'thread-tomb' };
    const mapping = () => db.select().from(t3HostMappings).where(and(eq(t3HostMappings.tenantId, tenantId), eq(t3HostMappings.host, host)));

    const created = await send(mappingPath(host), { method: 'PUT', body: { environmentId: 'env-tomb' } });
    expect(created.headers.get('etag')).toBe('"1"');
    await data(created, t3HostMappingWriteResultSchema);
    expect(await opens()).toMatchObject({ detail: url('env-tomb'), overview: url('env-tomb'), portfolio: url('env-tomb') });

    await data(await send(at(API_PATHS.t3HostMappingDelete, host), { method: 'DELETE', body: {}, headers: { 'If-Match': '"1"' } }), t3HostMappingWriteResultSchema);
    expect(await mapping()).toEqual([expect.objectContaining({ environmentId: 'env-tomb', version: 2, deletedAt: expect.any(Date) })]);
    expect((await data(await send(API_PATHS.t3HostMappings), t3HostMappingsSchema)).items.map((item) => item.host)).not.toContain(host);
    expect(await opens()).toMatchObject({ detail: copy, overview: copy, portfolio: copy });
    await problem(await send(mappingPath(host), { method: 'PUT', body: { environmentId: 'env-tomb' }, headers: { 'If-Match': '"2"' } }), 412, 'precondition_failed');
    await problem(await send(at(API_PATHS.t3HostMappingDelete, host), { method: 'DELETE', body: {} }), 404, 'not_found');

    const recreated = await send(mappingPath(host), { method: 'PUT', body: { environmentId: 'env-tomb' } });
    expect(recreated.headers.get('etag')).toBe('"3"');
    expect((await data(recreated, t3HostMappingWriteResultSchema)).mapping).toMatchObject({ environmentId: 'env-tomb', version: 3 });
    expect(await mapping()).toEqual([expect.objectContaining({ environmentId: 'env-tomb', version: 3, deletedAt: null })]);
    expect(await opens()).toMatchObject({ detail: url('env-tomb'), overview: url('env-tomb'), portfolio: url('env-tomb') });
    const audit = await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityType, 't3_host_mapping'), eq(auditEvents.entityId, host)));
    expect(audit.map((event) => event.action)).toEqual(['t3_host_mapping.upsert', 't3_host_mapping.delete', 't3_host_mapping.upsert']);

    await problem(await send(mappingPath(host), { method: 'PUT', body: { environmentId: 'env-stale' }, headers: { 'If-Match': '"1"' } }), 412, 'precondition_failed');
    await problem(await send(at(API_PATHS.t3HostMappingDelete, host), { method: 'DELETE', body: {}, headers: { 'If-Match': '"1"' } }), 412, 'precondition_failed');
    expect(await mapping()).toEqual([expect.objectContaining({ environmentId: 'env-tomb', version: 3, deletedAt: null })]);
    const moved = await send(mappingPath(host), { method: 'PUT', body: { environmentId: 'env-tomb-2' }, headers: { 'If-Match': '"3"' } });
    expect(moved.headers.get('etag')).toBe('"4"');
    await data(moved, t3HostMappingWriteResultSchema);
    expect(await opens()).toMatchObject({ detail: url('env-tomb-2'), overview: url('env-tomb-2'), portfolio: url('env-tomb-2') });
    await data(await send(at(API_PATHS.t3HostMappingDelete, host), { method: 'DELETE', body: {}, headers: { 'If-Match': '"4"' } }), t3HostMappingWriteResultSchema);
    expect(await mapping()).toEqual([expect.objectContaining({ version: 5, deletedAt: expect.any(Date) })]);
  });
});
