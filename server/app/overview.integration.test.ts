import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { API_ROUTES } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import { overviewQuery } from '#adapters/db/overview-repository.js';
import * as schema from '#adapters/db/schema.js';
import { actors, auditEvents, comments, epics, projects, statuses, tasks, taskRelations, tenantAdmins, tenants, workLogs, workLogTasks } from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { assertWithinBudget } from '../../scripts/runner-speed.js';

const database = `taskoid_overview_itest_${process.pid}`;
const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = `/${database}`;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const origin = 'http://localhost:46317';
const tenantId = 'overview-fixture';
const outside = 'overview-foreign';
const owner = { userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true };
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1);
const ownerActorId = uuid(2);
const agentActorId = uuid(3);
const epicId = uuid(4);
const reviewId = uuid(5);
const deletedReviewId = uuid(8);
const createdAt = new Date('2026-11-25T10:00:00Z');
const recent = new Date('2026-12-01T22:00:00Z');
const linkedActivity = new Date('2026-12-01T23:00:00Z');
const hiddenActivity = new Date('2026-12-01T23:30:00Z');
const projectId = (n: number) => uuid(100 + n);
const statusId = (n: number) => uuid(200 + n);
const taskId = (n: number) => uuid(1000 + n);
const workLogId = (n: number) => uuid(5000 + n);
const key = (n: number) => `P${String.fromCharCode(65 + n)}`;
const rank = (n: number) => `a${String(n).padStart(5, '0')}x`;
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const endpoint = API_ROUTES.overview;
const headers = { host: new URL(origin).host, 'x-tenant': tenantId };
const envelope = z.object({ ok: z.literal(true), data: endpoint.contract.output });
const dues = new Map<number, NonNullable<typeof tasks.$inferInsert.due>>([
  [0, { kind: 'instant', at: '2026-12-01T23:30:00Z', tz: 'Pacific/Honolulu' }],
  [1, { kind: 'date', date: '2026-12-03' }],
  [100, { kind: 'date', date: '0000-02-29' }],
  [101, { kind: 'date', date: '0001-01-01' }],
  [200, { kind: 'instant', at: '0000-03-01T23:30:00Z', tz: 'UTC' }],
  [201, { kind: 'date', date: '0000-03-05' }],
  [300, { kind: 'instant', at: '9999-12-31T23:30:00Z', tz: 'UTC' }],
]);
let app: ReturnType<typeof buildApp>;
let databaseCreated = false;

vi.mock(import('#core/index.js'), async (load) => {
  const core = await load();
  const resolveIdentity: typeof core.resolveIdentity = async (...args) => {
    const result = await core.resolveIdentity(...args);
    if (!result.ok) return result;
    const listed = result.value.userId === 'listed-overview-reader';
    if (!listed && result.value.userId !== 'redacted-overview-reader') return result;
    return { ok: true, value: {
      ...result.value, ...(listed ? { projectAccess: { mode: 'listed', projectIds: [projectId(0)] } } : {}),
      scopes: ['projects:read', 'tasks:read', 'epics:read', 'worklogs:read'],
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
  app = buildApp({ ...deps, authPort: { getAuthenticatedUser: async (requestHeaders) => {
    const authorization = requestHeaders.get('authorization');
    if (authorization === 'listed' || authorization === 'redacted') return { ...owner, userId: `${authorization}-overview-reader` };
    return authorization === 'fixture' ? owner : null;
  } } });
  await db.insert(tenants).values([
    { id: tenantId, slug: tenantId, publicId: workspaceId, name: 'Overview', createdAt: createdAt.toISOString(), timezone: 'Europe/Warsaw' },
    { id: outside, slug: outside, name: 'Other workspace', createdAt: createdAt.toISOString() },
  ]);
  await db.insert(tenantAdmins).values([
    { id: 'grant-owner', role: 'owner', userId: owner.userId, tenantId },
    { id: 'grant-listed', role: 'admin', userId: 'listed-overview-reader', tenantId },
    { id: 'grant-redacted', role: 'admin', userId: 'redacted-overview-reader', tenantId },
  ]);
  await db.insert(actors).values([
    { id: ownerActorId, tenantId, kind: 'human', displayName: owner.name, userId: owner.userId },
    { id: uuid(7), tenantId, kind: 'human', displayName: 'Listed reader', userId: 'listed-overview-reader' },
    { id: uuid(9), tenantId, kind: 'human', displayName: 'Redacted reader', userId: 'redacted-overview-reader' },
    { id: agentActorId, tenantId, kind: 'agent', displayName: 'Codex', agentKind: 'codex', hostLabel: 'local' },
  ]);
  await db.insert(projects).values([
    ...range(20).map((n): typeof projects.$inferInsert => ({ id: projectId(n), tenantId, key: key(n), name: `Project ${n}`, createdAt, updatedAt: createdAt,
      archivedAt: n === 19 ? recent : null, sensitivity: n === 18 ? 'sensitive' : 'normal' })),
    { id: projectId(20), tenantId: outside, key: 'OUT', name: 'Other project' },
  ]);
  await db.insert(statuses).values([
    ...range(20).map((n): typeof statuses.$inferInsert => ({ id: statusId(n), tenantId, projectId: projectId(n), name: 'Doing', rank: 'a1', category: 'started' })),
    { id: reviewId, tenantId, projectId: projectId(0), name: 'rEvIeW', rank: 'a2', category: 'started', archivedAt: recent },
    { id: uuid(6), tenantId, projectId: projectId(0), name: 'Done', rank: 'a3', category: 'completed' },
    { id: deletedReviewId, tenantId, projectId: projectId(0), name: 'Review', rank: 'a4', category: 'started', deletedAt: recent },
  ]);
  await db.insert(epics).values({
    id: epicId, tenantId, workspaceId, refNumber: 1, name: 'Overview epic', rank: 'a1', state: 'active', color: 'gray',
    createdAt, updatedAt: createdAt, createdByActorId: ownerActorId, updatedByActorId: ownerActorId,
  });
  for (const project of range(20)) {
    await db.insert(tasks).values(range(100).map((local): typeof tasks.$inferInsert => {
      const n = project * 100 + local;
      return {
        id: taskId(n), tenantId, workspaceId, projectId: projectId(project),
        statusId: [3, 6, 7, 8].includes(n) ? reviewId : n === 4 ? uuid(6) : n === 9 ? deletedReviewId : statusId(project),
        statusCategory: n === 4 ? 'completed' : 'started', ref: `${key(project)}-${local + 1}`, title: `Task ${n}`,
        rank: rank(n), createdAt, updatedAt: createdAt, createdBy: owner.userId, createdByActorId: ownerActorId, updatedByActorId: ownerActorId,
        blocked: n === 1 || n === 4, epicId: n === 0 || n === 4 ? epicId : null, epicLinkSeq: n === 0 || n === 4 ? BigInt(n + 1) : null,
        due: dues.get(n) ?? null,
      };
    }));
  }
  await db.insert(taskRelations).values([
    { id: uuid(7000), tenantId, workspaceId, kind: 'blocks', fromTaskId: taskId(102), toTaskId: taskId(0), createdByActorId: ownerActorId, createdAt },
    { id: uuid(7001), tenantId, workspaceId, kind: 'blocks', fromTaskId: taskId(4), toTaskId: taskId(2), createdByActorId: ownerActorId, createdAt },
  ]);
  await db.insert(comments).values([
    { id: uuid(8000), tenantId, taskId: taskId(3), kind: 'question', body: 'Agent decision?', authorActorId: agentActorId, createdAt },
    { id: uuid(8001), tenantId, taskId: taskId(5), kind: 'question', body: 'Human question?', authorActorId: ownerActorId, createdAt },
    { id: uuid(8002), tenantId, taskId: taskId(3), kind: 'question', body: 'Another agent question?', authorActorId: agentActorId, createdAt },
    { id: uuid(8003), tenantId, taskId: taskId(10), kind: 'question', body: 'Question without Review?', authorActorId: agentActorId, createdAt },
    { id: uuid(8004), tenantId, taskId: taskId(2), kind: 'question', body: 'Deleted question?', authorActorId: agentActorId, createdAt, deletedAt: recent },
    { id: uuid(8005), tenantId, taskId: taskId(1900), kind: 'question', body: 'Question in an archived project?', authorActorId: agentActorId, createdAt },
  ]);
  const taskEvent = (seq: number, task: number, actorId: string, action: string, changes: typeof auditEvents.$inferInsert.changes): typeof auditEvents.$inferInsert => ({
    id: uuid(9000 + seq), tenantId, seq: BigInt(seq), at: recent, actorUserId: owner.userId, actorId, source: 'cli',
    requestId: `event-${seq}`, entityType: 'task', entityId: z.string().parse(encodePublicId('tsk', taskId(task))), action, changes,
  });
  const statusChange = (before: string | null, after: string) => ({
    field: 'statusId', before: before === null ? null : encodePublicId('sts', before), after: encodePublicId('sts', after),
  });
  await db.insert(auditEvents).values([
    taskEvent(1, 3, agentActorId, 'task.update', [statusChange(statusId(0), reviewId)]),
    taskEvent(2, 3, ownerActorId, 'task.update', [{ field: 'title', before: 'Old name', after: 'Task 3' }]),
    taskEvent(3, 6, agentActorId, 'task.create', [statusChange(null, reviewId)]),
    taskEvent(4, 7, agentActorId, 'task.create', [statusChange(null, statusId(0))]),
    taskEvent(5, 7, ownerActorId, 'task.update', [statusChange(statusId(0), reviewId)]),
    taskEvent(6, 8, agentActorId, 'task.update', [statusChange(reviewId, statusId(0))]),
    taskEvent(7, 9, agentActorId, 'task.create', [statusChange(null, deletedReviewId)]),
  ]);
  const log = (n: number, project: number | null, state: 'active' | 'ended', lastActivityAt = recent): typeof workLogs.$inferInsert => ({
    id: workLogId(n), tenantId, projectId: project === null ? null : projectId(project), agentKind: 'codex', state,
    startedAt: createdAt, lastActivityAt, host: 'local', nativeSessionId: `session-${n}`,
  });
  const link = (n: number, task: number) => ({ tenantId, workLogId: workLogId(n), taskId: taskId(task) });
  await db.insert(workLogs).values([
    log(0, 0, 'active'), log(1, 0, 'ended'), { ...log(2, 20, 'active'), tenantId: outside },
    log(3, 19, 'active'), log(4, null, 'active'), log(5, null, 'active'), log(6, 18, 'active'),
    log(7, null, 'ended', linkedActivity), log(8, 18, 'ended', hiddenActivity), log(9, null, 'active'), log(10, 1, 'ended'),
  ]);
  await db.insert(workLogTasks).values([link(0, 0), link(0, 1800), link(4, 1900), link(6, 0), link(7, 200), link(8, 100), link(9, 1800)]);
  for (const batch of range(20)) {
    const history = range(200).map((i) => {
      const n = batch * 200 + i;
      const startedAt = new Date(createdAt.valueOf() + n * 120_000);
      return { ...log(n + 100, i % 2 === 0 ? batch : null, 'ended', new Date(startedAt.valueOf() + 1_800_000)), startedAt };
    });
    await db.insert(workLogs).values(history);
    await db.insert(workLogTasks).values(range(200).flatMap((i) => [
      link(batch * 200 + i + 100, batch * 100 + i % 100),
      link(batch * 200 + i + 100, batch * 100 + (i + 1) % 100),
    ]));
  }
});

afterAll(async () => {
  await pool.end();
  if (databaseCreated) await admin.query(`DROP DATABASE ${database}`);
  await admin.end();
});

const overviewFor = async (authorization: string, query = '') => {
  const response = await app.request(`${endpoint.path}${query}`, { headers: { ...headers, authorization } });
  expect(response.status).toBe(200);
  return envelope.parse(await response.json()).data;
};

it('returns authorized summaries for 2,000 tasks and 4,000 completed work logs under one second', async ({ annotate }) => {
  const auth = { ...headers, authorization: 'fixture' };
  expect((await app.request(endpoint.path, { headers: auth })).status).toBe(200);
  const start = performance.now();
  const response = await app.request(endpoint.path, { headers: auth });
  const json: unknown = await response.json();
  const elapsed = performance.now() - start;
  expect(response.status).toBe(200);
  const { data } = envelope.parse(json);
  expect(data.projects.filter((project) => project.key !== 'INB')).toHaveLength(19);
  expect(data.projects.find((project) => project.key === 'PA')).toMatchObject({ key: 'PA', openCount: 99, startedCount: 99, nextDueOn: '2026-12-02', lastActivityAt: recent.toISOString() });
  expect(data.epics).toMatchObject([{ ref: 'E-1', progress: { total: 2, completed: 1, percent: 50 } }]);
  expect(data.blocked).toMatchObject([{ ref: 'PA-1', blocked: false, openBlockerCount: 1 }, { ref: 'PA-2', blocked: true, openBlockerCount: 0 }]);
  const diagnostic = `Overview took ${elapsed.toFixed(1)} ms`;
  await annotate(diagnostic, 'Overview budget');
  assertWithinBudget('Overview', 1000, elapsed, diagnostic);
});

it('deduplicates agent questions and attributes archived Review assignments to the latest status change', async () => {
  const { needsDecision } = await overviewFor('fixture');
  expect(needsDecision.map(({ id, ref, reasons }) => ({ id, ref, reasons }))).toEqual([
    { id: encodePublicId('tsk', taskId(10)), ref: 'PA-11', reasons: ['agentQuestion'] },
    { id: encodePublicId('tsk', taskId(3)), ref: 'PA-4', reasons: ['agentQuestion', 'agentReview'] },
    { id: encodePublicId('tsk', taskId(6)), ref: 'PA-7', reasons: ['agentReview'] },
  ]);
});

it('clears agentQuestion only on a later live human answer while keeping agentReview unchanged', async () => {
  const t = (seconds: number) => new Date(recent.valueOf() + seconds * 1000);
  const q1 = uuid(8100);
  const agentAnswer = uuid(8101);
  const humanNote = uuid(8102);
  const humanAnswer1 = uuid(8103);
  const humanAnswer2 = uuid(8104);
  const q2 = uuid(8105);
  const answerOnReviewTask = uuid(8106);
  const inserted = [q1, agentAnswer, humanNote, humanAnswer1, humanAnswer2, q2, answerOnReviewTask];
  const reasonsFor = async (n: number) => (await overviewFor('fixture')).needsDecision.find((item) => item.id === encodePublicId('tsk', taskId(n)))?.reasons;
  try {
    await db.insert(comments).values({ id: q1, tenantId, taskId: taskId(11), kind: 'question', body: 'Need a decision?', authorActorId: agentActorId, createdAt: t(1) });
    expect(await reasonsFor(11)).toEqual(['agentQuestion']);

    await db.insert(comments).values([
      { id: agentAnswer, tenantId, taskId: taskId(11), kind: 'answer', body: 'Agent answer', authorActorId: agentActorId, createdAt: t(2) },
      { id: humanNote, tenantId, taskId: taskId(11), kind: 'note', body: 'Human note', authorActorId: ownerActorId, createdAt: t(3) },
    ]);
    expect(await reasonsFor(11)).toEqual(['agentQuestion']);

    await db.insert(comments).values([
      { id: humanAnswer1, tenantId, taskId: taskId(11), kind: 'answer', body: 'Owner answer', authorActorId: ownerActorId, createdAt: t(4) },
      { id: answerOnReviewTask, tenantId, taskId: taskId(3), kind: 'answer', body: 'Answered review task', authorActorId: ownerActorId, createdAt: t(4) },
    ]);
    expect(await reasonsFor(11)).toBeUndefined();
    expect(await reasonsFor(3)).toEqual(['agentReview']);

    await db.update(comments).set({ deletedAt: t(5) }).where(eq(comments.id, humanAnswer1));
    expect(await reasonsFor(11)).toEqual(['agentQuestion']);

    await db.insert(comments).values({ id: humanAnswer2, tenantId, taskId: taskId(11), kind: 'answer', body: 'Second owner answer', authorActorId: ownerActorId, createdAt: t(6) });
    expect(await reasonsFor(11)).toBeUndefined();

    await db.insert(comments).values({ id: q2, tenantId, taskId: taskId(11), kind: 'question', body: 'Follow-up question?', authorActorId: agentActorId, createdAt: t(7) });
    expect(await reasonsFor(11)).toEqual(['agentQuestion']);
  } finally {
    await db.delete(comments).where(inArray(comments.id, inserted));
  }
});

it('orders equal-timestamp agent questions and human answers deterministically by comment id', async () => {
  const sameAt = new Date(recent.valueOf() + 60_000);
  const inserted = [uuid(8200), uuid(8201), uuid(8210), uuid(8211)];
  try {
    await db.insert(comments).values([
      { id: uuid(8200), tenantId, taskId: taskId(12), kind: 'question', body: 'Question first by id', authorActorId: agentActorId, createdAt: sameAt },
      { id: uuid(8201), tenantId, taskId: taskId(12), kind: 'answer', body: 'Answer second by id', authorActorId: ownerActorId, createdAt: sameAt },
      { id: uuid(8210), tenantId, taskId: taskId(13), kind: 'answer', body: 'Answer first by id', authorActorId: ownerActorId, createdAt: sameAt },
      { id: uuid(8211), tenantId, taskId: taskId(13), kind: 'question', body: 'Question second by id', authorActorId: agentActorId, createdAt: sameAt },
    ]);
    const { needsDecision } = await overviewFor('fixture');
    expect(needsDecision.find((item) => item.id === encodePublicId('tsk', taskId(12)))).toBeUndefined();
    expect(needsDecision.find((item) => item.id === encodePublicId('tsk', taskId(13)))?.reasons).toEqual(['agentQuestion']);
  } finally {
    await db.delete(comments).where(inArray(comments.id, inserted));
  }
});

it('orders representable legacy due dates locally and omits projections outside the wire date range', async () => {
  const { projects: summaries } = await overviewFor('fixture');
  const due = new Map(summaries.map(({ key: projectKey, nextDueOn }) => [projectKey, nextDueOn]));
  expect([due.get('PB'), due.get('PC'), due.get('PD')]).toEqual(['0000-02-29', '0000-03-02', null]);
});

it('keeps active logs from archived projects and derives permitted activity from logs linked through tasks', async () => {
  const data = await overviewFor('fixture');
  expect(data.activeWorkLogs.map(({ id }) => id)).toEqual([0, 3, 4, 5, 6, 9].map((n) => encodePublicId('wl', workLogId(n))));
  expect(data.activeWorkLogs.find(({ id }) => id === encodePublicId('wl', workLogId(3))))
    .toMatchObject({ projectId: encodePublicId('prj', projectId(19)), taskIds: [] });
  expect(data.activeWorkLogs.find(({ id }) => id === encodePublicId('wl', workLogId(4))))
    .toMatchObject({ projectId: null, taskIds: [encodePublicId('tsk', taskId(1900))] });
  expect(data.projects.find((project) => project.key === 'PB')?.lastActivityAt).toBe(hiddenActivity.toISOString());
  expect(data.projects.find((project) => project.key === 'PC')?.lastActivityAt).toBe(linkedActivity.toISOString());
});

it('hides unrouted WorkLogs and WorkLogs touching a sensitive project from a token without sensitive:read', async () => {
  const data = await overviewFor('redacted');
  expect(data.activeWorkLogs.map(({ id }) => id)).toEqual([encodePublicId('wl', workLogId(3))]);
  expect(data.unroutedWorkLogs).toEqual([]);
  expect(data.projects.find((project) => project.key === 'PB')?.lastActivityAt).toBe(recent.toISOString());
  expect(data.projects.find((project) => project.key === 'PC')?.lastActivityAt).toBe(new Date(createdAt.valueOf() + 598 * 120_000 + 1_800_000).toISOString());
});

it('aggregates only readable projects and omits decision questions without comment scope', async () => {
  const data = await overviewFor('listed');
  expect(data.projects.map(({ key: projectKey }) => projectKey)).toEqual(['PA']);
  expect(data.blocked.map(({ ref }) => ref)).toEqual(['PA-2']);
  expect(data.needsDecision).toMatchObject([{ ref: 'PA-4', reasons: ['agentReview'] }, { ref: 'PA-7', reasons: ['agentReview'] }]);
  expect(data.activeWorkLogs).toEqual([]);
});

it('never shows a listed token an unrouted WorkLog, even one linked to a task it can read', async () => {
  const unrouted = workLogId(9000);
  const at = new Date('2026-12-02T00:00:00Z');
  await db.insert(workLogs).values({
    id: unrouted, tenantId, projectId: null, agentKind: 'codex', state: 'active', startedAt: createdAt, lastActivityAt: at, host: 'local', nativeSessionId: 'session-unrouted',
  });
  await db.insert(workLogTasks).values({ tenantId, workLogId: unrouted, taskId: taskId(0) });
  try {
    const listed = await overviewFor('listed');
    expect(listed.activeWorkLogs).toEqual([]);
    expect(listed.projects.find((project) => project.key === 'PA')?.lastActivityAt).toBe(recent.toISOString());
    expect((await overviewFor('fixture')).activeWorkLogs.map(({ id }) => id)).toContain(encodePublicId('wl', unrouted));
  } finally {
    await db.delete(workLogTasks).where(eq(workLogTasks.workLogId, unrouted));
    await db.delete(workLogs).where(eq(workLogs.id, unrouted));
  }
});

it('lists at most 50 unrouted WorkLogs newest first for workspace readers only', async () => {
  const { unroutedWorkLogs } = await overviewFor('fixture');
  expect(unroutedWorkLogs).toHaveLength(50);
  expect(unroutedWorkLogs[0]).toMatchObject({ id: encodePublicId('wl', workLogId(7)), state: 'ended', displayState: 'ended' });
  const times = unroutedWorkLogs.map(({ lastActivityAt }) => Date.parse(lastActivityAt));
  expect(times).toEqual([...times].sort((a, b) => b - a));
  expect((await overviewFor('listed')).unroutedWorkLogs).toEqual([]);
});

it('requires identity and rejects a different workspace', async () => {
  expect((await app.request(endpoint.path, { headers })).status).toBe(401);
  expect((await app.request(endpoint.path, { headers: { ...headers, authorization: 'fixture', 'x-tenant': outside } })).status).toBe(404);
});

it('narrows overview by exact projectId without subprojects, clears unroutedWorkLogs, and hides inaccessible projects like missing ones', async () => {
  const paId = encodePublicId('prj', projectId(0));
  const pbId = encodePublicId('prj', projectId(1));
  const sensitiveId = encodePublicId('prj', projectId(18));
  const missingId = encodePublicId('prj', uuid(99999));

  const pa = await overviewFor('fixture', `?projectId=${paId}`);
  expect(pa.projects.map((p) => p.key)).toEqual(['PA']);
  expect(pa.projects[0]).toMatchObject({ key: 'PA', openCount: 99, startedCount: 99, nextDueOn: '2026-12-02', lastActivityAt: recent.toISOString() });
  expect(pa.epics).toMatchObject([{ ref: 'E-1', progress: { total: 2, completed: 1, percent: 50 } }]);
  expect(pa.blocked).toMatchObject([{ ref: 'PA-1', blocked: false, openBlockerCount: 1 }, { ref: 'PA-2', blocked: true, openBlockerCount: 0 }]);
  expect(pa.needsDecision.map(({ ref, reasons }) => ({ ref, reasons }))).toEqual([
    { ref: 'PA-11', reasons: ['agentQuestion'] },
    { ref: 'PA-4', reasons: ['agentQuestion', 'agentReview'] },
    { ref: 'PA-7', reasons: ['agentReview'] },
  ]);
  expect(pa.activeWorkLogs.map(({ id }) => id)).toEqual([encodePublicId('wl', workLogId(0))]);
  expect(pa.unroutedWorkLogs).toEqual([]);

  const pb = await overviewFor('fixture', `?projectId=${pbId}`);
  expect(pb.projects.map((p) => p.key)).toEqual(['PB']);
  expect(pb.projects[0]?.lastActivityAt).toBe(hiddenActivity.toISOString());
  expect(pb.epics).toEqual([]);
  expect(pb.blocked).toEqual([]);
  expect(pb.needsDecision).toEqual([]);
  expect(pb.activeWorkLogs).toEqual([]);
  expect(pb.unroutedWorkLogs).toEqual([]);

  const emptyFull = {
    projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
    readable: { tasks: true, comments: true, epics: true, workLogs: true },
  };
  const emptyScoped = {
    projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
    readable: { tasks: true, comments: false, epics: true, workLogs: true },
  };
  expect(await overviewFor('fixture', `?projectId=${missingId}`)).toEqual(emptyFull);
  expect(await overviewFor('listed', `?projectId=${pbId}`)).toEqual(emptyScoped);
  expect(await overviewFor('redacted', `?projectId=${sensitiveId}`)).toEqual(emptyScoped);
  expect(pa.readable).toEqual({ tasks: true, comments: true, epics: true, workLogs: true });
  expect(pa.needsDecision.every((item) => item.waitingSince !== undefined)).toBe(true);

  const listedPa = await overviewFor('listed', `?projectId=${paId}`);
  expect(listedPa.projects.map((p) => p.key)).toEqual(['PA']);
  expect(listedPa.blocked.map((b) => b.ref)).toEqual(['PA-2']);
  expect(listedPa.needsDecision.map(({ ref, reasons }) => ({ ref, reasons }))).toEqual([
    { ref: 'PA-4', reasons: ['agentReview'] },
    { ref: 'PA-7', reasons: ['agentReview'] },
  ]);
  expect(listedPa.activeWorkLogs).toEqual([]);
  expect(listedPa.unroutedWorkLogs).toEqual([]);

  expect((await app.request(`${endpoint.path}?projectId=not-a-project`, { headers: { ...headers, authorization: 'fixture' } })).status).toBe(400);

  const childProjectId = uuid(199);
  const childStatusId = uuid(299);
  const childTaskId = uuid(9990);
  const childLogId = workLogId(9990);
  try {
    await db.insert(projects).values({ id: childProjectId, tenantId, parentId: projectId(0), key: 'SUB', name: 'Child of PA', createdAt, updatedAt: createdAt });
    await db.insert(statuses).values({ id: childStatusId, tenantId, projectId: childProjectId, name: 'Doing', rank: 'a1', category: 'started' });
    await db.insert(tasks).values({
      id: childTaskId, tenantId, workspaceId, projectId: childProjectId, statusId: childStatusId, statusCategory: 'started',
      ref: 'SUB-1', title: 'Subproject task', rank: 'a00001x', createdAt, updatedAt: createdAt,
      createdBy: owner.userId, createdByActorId: ownerActorId, updatedByActorId: ownerActorId, blocked: true,
    });
    await db.insert(workLogs).values({
      id: childLogId, tenantId, projectId: childProjectId, agentKind: 'codex', state: 'active',
      startedAt: createdAt, lastActivityAt: recent, host: 'local', nativeSessionId: 'session-sub',
    });
    const scoped = await overviewFor('fixture', `?projectId=${paId}`);
    expect(scoped.projects.map((p) => p.key)).toEqual(['PA']);
    expect(scoped.blocked.map((b) => b.ref)).not.toContain('SUB-1');
    expect(scoped.activeWorkLogs.map((l) => l.id)).not.toContain(encodePublicId('wl', childLogId));
  } finally {
    await db.delete(workLogs).where(eq(workLogs.id, childLogId));
    await db.delete(tasks).where(eq(tasks.id, childTaskId));
    await db.delete(statuses).where(eq(statuses.id, childStatusId));
    await db.delete(projects).where(eq(projects.id, childProjectId));
  }
});

it('sets waitingSince to the earliest unanswered agent question after the last live human answer', async () => {
  const qOld = uuid(8300);
  const qFollowUp = uuid(8301);
  const qBeforeAnswer = uuid(8310);
  const humanAns = uuid(8311);
  const qAfterAnswer1 = uuid(8312);
  const qAfterAnswer2 = uuid(8313);
  const inserted = [qOld, qFollowUp, qBeforeAnswer, humanAns, qAfterAnswer1, qAfterAnswer2];
  const at = (day: number) => new Date(`2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`);
  try {
    await db.insert(comments).values([
      { id: qOld, tenantId, taskId: taskId(14), kind: 'question', body: 'First question', authorActorId: agentActorId, createdAt: at(1) },
      { id: qFollowUp, tenantId, taskId: taskId(14), kind: 'question', body: 'Follow-up question', authorActorId: agentActorId, createdAt: at(20) },
      { id: qBeforeAnswer, tenantId, taskId: taskId(15), kind: 'question', body: 'Answered question', authorActorId: agentActorId, createdAt: at(1) },
      { id: humanAns, tenantId, taskId: taskId(15), kind: 'answer', body: 'Owner answered', authorActorId: ownerActorId, createdAt: at(5) },
      { id: qAfterAnswer1, tenantId, taskId: taskId(15), kind: 'question', body: 'First post-answer question', authorActorId: agentActorId, createdAt: at(10) },
      { id: qAfterAnswer2, tenantId, taskId: taskId(15), kind: 'question', body: 'Second post-answer question', authorActorId: agentActorId, createdAt: at(20) },
    ]);
    const { needsDecision } = await overviewFor('fixture');
    const item14 = needsDecision.find((item) => item.id === encodePublicId('tsk', taskId(14)));
    const item15 = needsDecision.find((item) => item.id === encodePublicId('tsk', taskId(15)));
    expect(item14).toMatchObject({ reasons: ['agentQuestion'], waitingSince: at(1).toISOString() });
    expect(item15).toMatchObject({ reasons: ['agentQuestion'], waitingSince: at(10).toISOString() });
  } finally {
    await db.delete(comments).where(inArray(comments.id, inserted));
  }
});

it('narrows activeWorkLogs.taskIds to the requested projectId while keeping unfiltered cross-project taskIds', async () => {
  const paId = encodePublicId('prj', projectId(0));
  const paTaskId = taskId(0);
  const pbTaskId = taskId(100);
  const logId = workLogId(9995);
  try {
    await db.insert(workLogs).values({
      id: logId, tenantId, projectId: projectId(0), agentKind: 'codex', state: 'active',
      startedAt: createdAt, lastActivityAt: recent, host: 'local', nativeSessionId: 'session-cross-link',
    });
    await db.insert(workLogTasks).values([
      { tenantId, workLogId: logId, taskId: paTaskId },
      { tenantId, workLogId: logId, taskId: pbTaskId },
    ]);
    const filtered = await overviewFor('fixture', `?projectId=${paId}`);
    const filteredLog = filtered.activeWorkLogs.find((l) => l.id === encodePublicId('wl', logId));
    expect(filteredLog?.taskIds).toEqual([encodePublicId('tsk', paTaskId)]);

    const unfiltered = await overviewFor('fixture');
    const unfilteredLog = unfiltered.activeWorkLogs.find((l) => l.id === encodePublicId('wl', logId));
    expect(unfilteredLog?.taskIds).toEqual([encodePublicId('tsk', paTaskId), encodePublicId('tsk', pbTaskId)].sort());
  } finally {
    await db.delete(workLogTasks).where(eq(workLogTasks.workLogId, logId));
    await db.delete(workLogs).where(eq(workLogs.id, logId));
  }
});

it('executes the project-filtered overview in linear total rows across all plan nodes when task_relations is empty', async () => {
  const planTenant = 'overview-plan-tenant';
  const planWsp = uuid(9001);
  const planActor = uuid(9002);
  const planPrjA = uuid(9100);
  const planPrjB = uuid(9101);
  const planStsA = uuid(9200);
  const planStsB = uuid(9201);
  try {
    await db.insert(tenants).values({ id: planTenant, publicId: planWsp, slug: 'plan-t', name: 'Plan Tenant', timezone: 'UTC', createdAt: createdAt.toISOString() });
    await db.insert(actors).values({ id: planActor, tenantId: planTenant, kind: 'human', displayName: 'Owner', userId: 'u-plan' });
    await db.insert(projects).values([
      { id: planPrjA, tenantId: planTenant, key: 'PLA', name: 'Plan A', createdAt, updatedAt: createdAt },
      { id: planPrjB, tenantId: planTenant, key: 'PLB', name: 'Plan B', createdAt, updatedAt: createdAt },
    ]);
    await db.insert(statuses).values([
      { id: planStsA, tenantId: planTenant, projectId: planPrjA, name: 'Doing', rank: 'a1', category: 'started' },
      { id: planStsB, tenantId: planTenant, projectId: planPrjB, name: 'Doing', rank: 'a1', category: 'started' },
    ]);
    await pool.query('ANALYZE tasks');
    await db.execute(sql`
      INSERT INTO tasks (
        id, tenant_id, workspace_id, project_id, status_id, status_category,
        ref, title, rank, created_at, updated_at, created_by, created_by_actor_id, updated_by_actor_id
      )
      SELECT
        ('019b0000-0000-7000-8000-' || lpad((20000 + g.i)::text, 12, '0'))::uuid,
        ${planTenant}, ${planWsp}::uuid,
        CASE WHEN g.i <= 600 THEN ${planPrjA}::uuid ELSE ${planPrjB}::uuid END,
        CASE WHEN g.i <= 600 THEN ${planStsA}::uuid ELSE ${planStsB}::uuid END,
        'started',
        CASE WHEN g.i <= 600 THEN 'PLA-' || g.i::text ELSE 'PLB-' || (g.i - 600)::text END,
        'Task ' || g.i::text,
        'a' || lpad(g.i::text, 5, '0') || 'x',
        ${createdAt}, ${createdAt}, 'u-plan', ${planActor}::uuid, ${planActor}::uuid
      FROM generate_series(1, 4000) AS g(i)
    `);
    await pool.query('ANALYZE tasks, projects, statuses, task_relations');

    const query = overviewQuery(planTenant, {
      projectIds: null, filterProjectId: planPrjA, includeSensitive: true,
      withTasks: true, withComments: true, withEpics: true, withWorkLogs: true,
      withUnrouted: true, unroutedLimit: 50,
    });
    const explained = await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL max_parallel_workers_per_gather = 0`);
      return tx.execute(sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`);
    });
    interface PlanNode {
      'Node Type': string;
      'Relation Name'?: string | undefined;
      'CTE Name'?: string | undefined;
      'Actual Rows'?: number | undefined;
      'Actual Loops'?: number | undefined;
      'Rows Removed by Filter'?: number | undefined;
      'Rows Removed by Join Filter'?: number | undefined;
      Plans?: PlanNode[] | undefined;
    }
    const planNodeSchema: z.ZodType<PlanNode> = z.object({
      'Node Type': z.string(),
      'Relation Name': z.string().optional(),
      'CTE Name': z.string().optional(),
      'Actual Rows': z.number().optional(),
      'Actual Loops': z.number().optional(),
      'Rows Removed by Filter': z.number().optional(),
      'Rows Removed by Join Filter': z.number().optional(),
      Plans: z.lazy(() => z.array(planNodeSchema)).optional(),
    });
    const parsed = z.object({
      rows: z.array(z.object({ 'QUERY PLAN': z.array(z.object({ Plan: planNodeSchema })) })).length(1),
    }).parse(explained);

    let totalRowsAcrossAllNodes = 0;
    const scanNodes: { label: string; loops: number; rows: number; removed: number; touched: number }[] = [];
    const visit = (node: PlanNode): void => {
      const rows = node['Actual Rows'] ?? 0;
      const loops = node['Actual Loops'] ?? 0;
      const removed = (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Join Filter'] ?? 0);
      const touched = (rows + removed) * loops;
      totalRowsAcrossAllNodes += touched;
      if (node['Node Type'].includes('Scan')) {
        scanNodes.push({
          label: `${node['Node Type']}(${node['Relation Name'] ?? node['CTE Name'] ?? ''})`,
          loops, rows, removed, touched,
        });
      }
      for (const child of node.Plans ?? []) visit(child);
    };
    const root = parsed.rows[0]?.['QUERY PLAN'][0]?.Plan;
    expect(root).toBeDefined();
    if (root !== undefined) visit(root);
    expect(scanNodes.length).toBeGreaterThan(0);
    expect(totalRowsAcrossAllNodes).toBeLessThan(50_000);
    for (const scan of scanNodes) {
      expect(
        scan.touched,
        `${scan.label} touched ${String(scan.touched)} rows (rows=${String(scan.rows)}, removed=${String(scan.removed)}, loops=${String(scan.loops)})`,
      ).toBeLessThan(20_000);
    }
  } finally {
    await db.delete(tasks).where(eq(tasks.tenantId, planTenant));
    await db.delete(tenants).where(eq(tenants.id, planTenant));
  }
});

it('keeps cross-project visible epic progress when project-filtered and ignores soft-deleted blockers', async () => {
  const paId = encodePublicId('prj', projectId(0));
  const pbEpicTaskId = taskId(105);
  const deletedBlockerId = uuid(9501);
  const deletedRelId = uuid(9502);
  const targetTaskId = taskId(16);
  try {
    await db.update(tasks).set({ epicId, epicLinkSeq: 99n }).where(eq(tasks.id, pbEpicTaskId));
    await db.insert(tasks).values({
      id: deletedBlockerId, tenantId, workspaceId, projectId: projectId(1), statusId: statusId(1),
      statusCategory: 'started', ref: 'PB-999', title: 'Deleted blocker', rank: 'z99999x',
      createdAt, updatedAt: createdAt, deletedAt: recent,
      createdBy: owner.userId, createdByActorId: ownerActorId, updatedByActorId: ownerActorId,
    });
    await db.insert(taskRelations).values({
      id: deletedRelId, tenantId, workspaceId, kind: 'blocks',
      fromTaskId: deletedBlockerId, toTaskId: targetTaskId, createdByActorId: ownerActorId, createdAt,
    });

    const filteredFull = await overviewFor('fixture', `?projectId=${paId}`);
    expect(filteredFull.epics).toMatchObject([{ ref: 'E-1', progress: { total: 3, completed: 1, started: 2, percent: 33 } }]);
    expect(filteredFull.blocked.find((item) => item.id === encodePublicId('tsk', targetTaskId))).toBeUndefined();

    const unfilteredFull = await overviewFor('fixture');
    expect(unfilteredFull.blocked.find((item) => item.id === encodePublicId('tsk', targetTaskId))).toBeUndefined();

    const filteredListed = await overviewFor('listed', `?projectId=${paId}`);
    expect(filteredListed.epics).toMatchObject([{ ref: 'E-1', progress: { total: 2, completed: 1, started: 1, percent: 50 } }]);
  } finally {
    await db.delete(taskRelations).where(eq(taskRelations.id, deletedRelId));
    await db.delete(tasks).where(eq(tasks.id, deletedBlockerId));
    await db.update(tasks).set({ epicId: null, epicLinkSeq: null }).where(eq(tasks.id, pbEpicTaskId));
  }
});

it('omits unanswered agent questions on completed or soft-deleted tasks from needsDecision', async () => {
  const completedTaskId = uuid(9551);
  const deletedTaskId = uuid(9552);
  const completedQuestionId = uuid(9553);
  const deletedQuestionId = uuid(9554);
  try {
    await db.insert(tasks).values([
      {
        id: completedTaskId, tenantId, workspaceId, projectId: projectId(0), statusId: uuid(6),
        statusCategory: 'completed', ref: 'PA-991', title: 'Completed with question', rank: 'z99991x',
        createdAt, updatedAt: createdAt, completedAt: recent,
        createdBy: owner.userId, createdByActorId: ownerActorId, updatedByActorId: ownerActorId,
      },
      {
        id: deletedTaskId, tenantId, workspaceId, projectId: projectId(0), statusId: statusId(0),
        statusCategory: 'started', ref: 'PA-992', title: 'Deleted with question', rank: 'z99992x',
        createdAt, updatedAt: createdAt, deletedAt: recent,
        createdBy: owner.userId, createdByActorId: ownerActorId, updatedByActorId: ownerActorId,
      },
    ]);
    await db.insert(comments).values([
      { id: completedQuestionId, tenantId, taskId: completedTaskId, kind: 'question', body: 'Still open?', authorActorId: agentActorId, createdAt: recent },
      { id: deletedQuestionId, tenantId, taskId: deletedTaskId, kind: 'question', body: 'Still open?', authorActorId: agentActorId, createdAt: recent },
    ]);

    const paId = encodePublicId('prj', projectId(0));
    const excluded = new Set([encodePublicId('tsk', completedTaskId), encodePublicId('tsk', deletedTaskId)]);
    for (const queryString of ['', `?projectId=${paId}`]) {
      const overview = await overviewFor('fixture', queryString);
      expect(overview.needsDecision.filter((item) => excluded.has(item.id))).toEqual([]);
    }
  } finally {
    await db.delete(comments).where(inArray(comments.id, [completedQuestionId, deletedQuestionId]));
    await db.delete(tasks).where(inArray(tasks.id, [completedTaskId, deletedTaskId]));
  }
});

it('keeps overview plans linear with Q/A comments and blocking relations on a genuinely unanalyzed database (pre- and post-ANALYZE)', async () => {
  const preDbName = `taskoid_overview_preanalyze_${process.pid}`;
  const preUrl = new URL(base);
  preUrl.pathname = `/${preDbName}`;
  await admin.query(`DROP DATABASE IF EXISTS ${preDbName} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${preDbName}`);
  const prePool = new pg.Pool({ connectionString: preUrl.toString(), max: 2 });
  prePool.on('error', () => undefined);
  const preDb = drizzle(prePool, { schema });
  const qaTenant = 'overview-qa-plan-tenant';
  const qaWsp = uuid(9601);
  const qaHuman = uuid(9602);
  const qaAgent = uuid(9603);
  const qaPrjA = uuid(9604);
  const qaPrjB = uuid(9605);
  const qaStsA = uuid(9606);
  const qaStsB = uuid(9607);
  interface PlanNode {
    'Node Type': string;
    'Relation Name'?: string | undefined;
    'CTE Name'?: string | undefined;
    'Actual Rows'?: number | undefined;
    'Actual Loops'?: number | undefined;
    'Rows Removed by Filter'?: number | undefined;
    'Rows Removed by Join Filter'?: number | undefined;
    Plans?: PlanNode[] | undefined;
  }
  const planNodeSchema: z.ZodType<PlanNode> = z.object({
    'Node Type': z.string(),
    'Relation Name': z.string().optional(),
    'CTE Name': z.string().optional(),
    'Actual Rows': z.number().optional(),
    'Actual Loops': z.number().optional(),
    'Rows Removed by Filter': z.number().optional(),
    'Rows Removed by Join Filter': z.number().optional(),
    Plans: z.lazy(() => z.array(planNodeSchema)).optional(),
  });
  const measurePlan = async (filterProjectId: string | null) => {
    const query = overviewQuery(qaTenant, {
      projectIds: null, filterProjectId, includeSensitive: true,
      withTasks: true, withComments: true, withEpics: true, withWorkLogs: true,
      withUnrouted: true, unroutedLimit: 50,
    });
    const explained = await preDb.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL max_parallel_workers_per_gather = 0`);
      return tx.execute(sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`);
    });
    const parsed = z.object({
      rows: z.array(z.object({ 'QUERY PLAN': z.array(z.object({ Plan: planNodeSchema })) })).length(1),
    }).parse(explained);
    let totalRowsAcrossAllNodes = 0;
    const scanNodes: { label: string; loops: number; rows: number; removed: number; touched: number }[] = [];
    const visit = (node: PlanNode): void => {
      const rows = node['Actual Rows'] ?? 0;
      const loops = node['Actual Loops'] ?? 0;
      const removed = (node['Rows Removed by Filter'] ?? 0) + (node['Rows Removed by Join Filter'] ?? 0);
      const touched = (rows + removed) * loops;
      totalRowsAcrossAllNodes += touched;
      if (node['Node Type'].includes('Scan')) {
        scanNodes.push({ label: `${node['Node Type']}(${node['Relation Name'] ?? node['CTE Name'] ?? ''})`, loops, rows, removed, touched });
      }
      for (const child of node.Plans ?? []) visit(child);
    };
    const root = parsed.rows[0]?.['QUERY PLAN'][0]?.Plan;
    expect(root).toBeDefined();
    if (root !== undefined) visit(root);
    return { totalRowsAcrossAllNodes, scanNodes };
  };

  try {
    await migrate(preDb, { migrationsFolder: 'server/drizzle' });
    await prePool.query('ALTER TABLE tasks SET (autovacuum_enabled = false)');
    await prePool.query('ALTER TABLE comments SET (autovacuum_enabled = false)');
    await prePool.query('ALTER TABLE task_relations SET (autovacuum_enabled = false)');
    await preDb.insert(tenants).values({ id: qaTenant, publicId: qaWsp, slug: 'qa-plan', name: 'QA Plan', timezone: 'UTC', createdAt: createdAt.toISOString() });
    await preDb.insert(actors).values([
      { id: qaHuman, tenantId: qaTenant, kind: 'human', displayName: 'Owner', userId: 'u-qa' },
      { id: qaAgent, tenantId: qaTenant, kind: 'agent', displayName: 'Agent', agentKind: 'codex', hostLabel: 'qa-host' },
    ]);
    await preDb.insert(projects).values([
      { id: qaPrjA, tenantId: qaTenant, key: 'QAA', name: 'QA A', createdAt, updatedAt: createdAt },
      { id: qaPrjB, tenantId: qaTenant, key: 'QAB', name: 'QA B', createdAt, updatedAt: createdAt },
    ]);
    await preDb.insert(statuses).values([
      { id: qaStsA, tenantId: qaTenant, projectId: qaPrjA, name: 'Doing', rank: 'a1', category: 'started' },
      { id: qaStsB, tenantId: qaTenant, projectId: qaPrjB, name: 'Doing', rank: 'a1', category: 'started' },
    ]);
    await preDb.execute(sql`
      INSERT INTO tasks (
        id, tenant_id, workspace_id, project_id, status_id, status_category,
        ref, title, rank, created_at, updated_at, created_by, created_by_actor_id, updated_by_actor_id
      )
      SELECT
        ('019b0000-0000-7000-8000-' || lpad((40000 + g.i)::text, 12, '0'))::uuid,
        ${qaTenant}, ${qaWsp}::uuid,
        CASE WHEN g.i <= 700 THEN ${qaPrjA}::uuid ELSE ${qaPrjB}::uuid END,
        CASE WHEN g.i <= 700 THEN ${qaStsA}::uuid ELSE ${qaStsB}::uuid END,
        'started',
        CASE WHEN g.i <= 700 THEN 'QAA-' || g.i::text ELSE 'QAB-' || (g.i - 700)::text END,
        'QA Task ' || g.i::text,
        'a' || lpad(g.i::text, 5, '0') || 'x',
        ${createdAt}, ${createdAt}, 'u-qa', ${qaHuman}::uuid, ${qaHuman}::uuid
      FROM generate_series(1, 1500) AS g(i)
    `);
    await preDb.execute(sql`
      INSERT INTO comments (id, tenant_id, task_id, kind, body, author_actor_id, created_at)
      SELECT
        ('019b0000-0000-7000-8000-' || lpad((50000 + (g.i - 1) * 2 + c.off)::text, 12, '0'))::uuid,
        ${qaTenant},
        ('019b0000-0000-7000-8000-' || lpad((40000 + g.i)::text, 12, '0'))::uuid,
        c.kind,
        CASE WHEN c.kind = 'question' THEN 'Question?' ELSE 'Answer' END,
        CASE WHEN c.kind = 'question' THEN ${qaAgent}::uuid ELSE ${qaHuman}::uuid END,
        ${createdAt}::timestamptz + make_interval(secs => g.i + CASE WHEN c.kind = 'answer' AND g.i % 2 = 0 THEN 0.5 WHEN c.kind = 'answer' THEN -0.5 ELSE 0 END)
      FROM generate_series(1, 300) AS g(i)
      CROSS JOIN (VALUES (0, 'question'), (1, 'answer')) AS c(off, kind)
    `);
    await preDb.execute(sql`
      INSERT INTO task_relations (id, tenant_id, workspace_id, kind, from_task_id, to_task_id, created_by_actor_id, created_at)
      SELECT
        ('019b0000-0000-7000-8000-' || lpad((60000 + g.i)::text, 12, '0'))::uuid,
        ${qaTenant}, ${qaWsp}::uuid, 'blocks',
        ('019b0000-0000-7000-8000-' || lpad((40700 + g.i)::text, 12, '0'))::uuid,
        ('019b0000-0000-7000-8000-' || lpad((40000 + g.i)::text, 12, '0'))::uuid,
        ${qaHuman}::uuid, ${createdAt}
      FROM generate_series(1, 150) AS g(i)
    `);

    const statsBefore = z.object({ rows: z.array(z.object({ reltuples: z.number() })) }).parse(
      await prePool.query("SELECT reltuples::double precision AS reltuples FROM pg_class WHERE relname = 'tasks'"),
    );
    expect(statsBefore.rows[0]?.reltuples).toBe(-1);

    for (const [label, filterId] of [['unfiltered-pre-analyze', null], ['filtered-pre-analyze', qaPrjA]] as const) {
      const { totalRowsAcrossAllNodes, scanNodes } = await measurePlan(filterId);
      expect(totalRowsAcrossAllNodes, `${label} total rows=${String(totalRowsAcrossAllNodes)}`).toBeLessThan(80_000);
      for (const scan of scanNodes) {
        expect(scan.touched, `${label} ${scan.label} touched ${String(scan.touched)} rows`).toBeLessThan(20_000);
      }
    }

    await prePool.query('ANALYZE tasks, comments, task_relations, actors, projects, statuses');
    for (const [label, filterId] of [['unfiltered-post-analyze', null], ['filtered-post-analyze', qaPrjA]] as const) {
      const { totalRowsAcrossAllNodes, scanNodes } = await measurePlan(filterId);
      expect(totalRowsAcrossAllNodes, `${label} total rows=${String(totalRowsAcrossAllNodes)}`).toBeLessThan(80_000);
      for (const scan of scanNodes) {
        expect(scan.touched, `${label} ${scan.label} touched ${String(scan.touched)} rows`).toBeLessThan(20_000);
      }
    }
  } finally {
    await prePool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${preDbName} WITH (FORCE)`);
  }
}, 20_000);
