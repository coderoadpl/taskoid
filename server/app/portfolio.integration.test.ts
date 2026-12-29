import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, expect, it, type TestContext, vi } from 'vitest';
import { API_ROUTES } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';
import { epics, projects, statuses, tasks, taskRelations, tenantAdmins, tenants, workLogs, workLogTasks } from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

import { assertNfrBudget, integrationTimeout } from '../../scripts/runner-speed.js';
import { testDatabase } from '../../scripts/test-database.js';

const itest = testDatabase('taskoid_portfolio_itest');
const url = new URL(itest.url);
const pool = itest.guard(new pg.Pool({ connectionString: url.toString() }));
const db = drizzle(pool, { schema });
const baseUrl = 'http://localhost:46317';
const tenantId = 'portfolio-tests';
const ownerEmail = 'portfolio-owner@example.test';
const listedEmail = 'portfolio-listed@example.test';
const sensitiveEmail = 'portfolio-sensitive@example.test';
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const workspaceId = uuid(1);
const actorId = uuid(2);
const createdAt = new Date('2026-11-25T10:00:00Z');
const regionBoundary = new Date('2026-12-01T23:15:00Z');
const historicalAt = new Date('2026-08-25T10:00:00Z');
const futureAt = new Date('2027-01-02T10:00:00Z');
const key = (n: number) => `P${String.fromCharCode(65 + Math.floor(n / 26))}${String.fromCharCode(65 + n % 26)}`;
const projectId = (n: number) => uuid(100 + n);
const statusId = (n: number) => uuid(200 + n);
const epicId = (n: number) => uuid(1000 + n);
const taskId = (n: number) => uuid(10_000 + n);
const workLogId = (n: number) => uuid(20_000 + n);
const rank = (n: number) => `a${String(n).padStart(5, '0')}x`;
const sequence = (n: number) => Array.from({ length: n }, (_, i) => i);
const listedProjects = sequence(15).map((n) => projectId(n * 2));

vi.mock(import('#core/index.js'), async (load) => {
  const core = await load();
  const resolveIdentity: typeof core.resolveIdentity = async (...args) => {
    const result = await core.resolveIdentity(...args);
    if (!result.ok) return result;
    if (result.value.email === listedEmail) return { ok: true, value: {
      ...result.value, projectAccess: { mode: 'listed', projectIds: listedProjects },
      scopes: ['projects:read', 'tasks:read', 'epics:read', 'worklogs:read'],
    } };
    if (result.value.email === sensitiveEmail) return { ok: true, value: {
      ...result.value, projectAccess: { mode: 'listed', projectIds: listedProjects },
      scopes: ['projects:read', 'tasks:read', 'worklogs:read', 'sensitive:read'],
    } };
    return result;
  };
  return { ...core, resolveIdentity };
});

const route = API_ROUTES.portfolio;
const envelope = z.object({ ok: z.literal(true), data: route.contract.output });
const epicEnvelope = z.object({ ok: z.literal(true), data: API_ROUTES.epicGet.contract.output });
const accountSchema = z.object({ user: z.object({ id: z.string() }), token: z.string().min(1) });
let app: ReturnType<typeof buildApp>;
let ownerHeaders: Record<string, string>;
let listedHeaders: Record<string, string>;
let sensitiveHeaders: Record<string, string>;
const path = (from = '2026-11-01', to = '2026-12-31') => `${route.path}?from=${from}&to=${to}`;
const read = async (headers = ownerHeaders, requestPath = path()) => {
  const start = performance.now();
  const response = await app.request(requestPath, { headers });
  const json: unknown = await response.json();
  const elapsed = performance.now() - start;
  expect(response.status).toBe(200);
  return { data: envelope.parse(json).data, elapsed };
};

const budgetTestTimeoutMs = integrationTimeout(30_000);
const readWithinBudget = async (
  { annotate }: Pick<TestContext, 'annotate'>,
  label: string,
  headers = ownerHeaders,
  requestPath = path(),
) => {
  const budgetMs = 1000;
  const { data } = await read(headers, requestPath);
  const samples = [];
  for (let i = 0; i < 5; i++) samples.push((await read(headers, requestPath)).elapsed);
  const min = Math.min(...samples);
  const diagnostic = `${label}: samples [${samples.map((sample) => sample.toFixed(1)).join(', ')}] ms, min ${min.toFixed(1)} ms, headroom ${(budgetMs - min).toFixed(1)} ms`;
  await annotate(diagnostic, 'Portfolio budget');
  assertNfrBudget({ label, budgetMs, observedMs: min, details: diagnostic });
  return data;
};

const openSession = async (email: string) => {
  const password = 'portfolio-integration-password';
  const signup = await app.request(emailAuthRequest(baseUrl, 'signUp', { email, password, name: 'Portfolio Fixture' }));
  expect(signup.status).toBe(200);
  const account = accountSchema.parse(await signup.json());
  await db.insert(tenantAdmins).values({ id: `grant-${account.user.id}`, role: 'owner', userId: account.user.id, tenantId });
  const signin = await app.request(emailAuthRequest(baseUrl, 'signIn', { email, password }));
  expect(signin.status).toBe(200);
  const { token } = accountSchema.parse(await signin.json());
  return { authorization: `Bearer ${token}`, 'x-tenant': tenantId };
};

const taskRow = (n: number, epicNumber: number, project: number, parent: number | null): typeof tasks.$inferInsert => ({
  id: taskId(n), tenantId, workspaceId, projectId: projectId(project), statusId: statusId(project), statusCategory: 'started',
  ref: `${key(project)}-${n + 1}`, title: `Task ${n}`, rank: rank(n), createdAt, updatedAt: createdAt, createdBy: 'owner',
  createdByActorId: actorId, updatedByActorId: actorId, epicId: epicId(epicNumber), epicLinkSeq: BigInt(n + 1), parentId: parent === null ? null : taskId(parent),
});

beforeAll(async () => {
  await itest.create();
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const env = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: baseUrl, APP_BASE_DOMAIN: 'localhost', BETTER_AUTH_SECRET: 'portfolio-integration-secret-at-least-32-characters', AUTH_RATE_LIMIT: 'off' });
  if (!env.success) throw new Error(env.error.message);
  const deps = createDeps({ ...env.data, APP_BASE_URL: baseUrl }, { db, email: { sendMail: async () => {} } });
  app = buildApp({ ...deps, clock: { nowIso: () => '2026-12-03T11:00:00Z' } });
  const projectRows = sequence(30);
  const epicRows = sequence(600);
  await db.insert(tenants).values([
    { id: tenantId, slug: tenantId, publicId: workspaceId, name: 'Portfolio', createdAt: createdAt.toISOString(), timezone: 'Europe/Warsaw' },
    { id: 'foreign-tenant', slug: 'foreign-tenant', name: 'Foreign', createdAt: createdAt.toISOString() },
  ]);
  await db.insert(projects).values([
    ...projectRows.map((n) => ({ id: projectId(n), tenantId, key: key(n), name: `Project ${n}`, createdAt, updatedAt: createdAt })),
    { id: projectId(30), tenantId, key: 'ARC', name: 'Archived', archivedAt: createdAt },
    { id: projectId(31), tenantId: 'foreign-tenant', key: 'FOR', name: 'Foreign' },
  ]);
  await db.insert(statuses).values(projectRows.map((n): typeof statuses.$inferInsert => ({ id: statusId(n), tenantId, projectId: projectId(n), name: 'Started', rank: 'a1', category: 'started' })));
  await db.insert(epics).values(epicRows.map((n) => ({
    id: epicId(n), tenantId, workspaceId, refNumber: n + 1, name: `Epic ${n + 1}`, color: 'gray', rank: rank(n),
    state: 'active', startOn: '2026-11-25', targetOn: '2026-12-15', createdAt, updatedAt: createdAt, createdByActorId: actorId, updatedByActorId: actorId,
  })));
  const allRoots = projectRows.flatMap((project) =>
    sequence(20).flatMap((i) => {
      const epicNumber = project * 20 + i;
      return sequence(4).map((r) => taskRow(epicNumber * 8 + r, epicNumber, project, null));
    }),
  );
  const allChildren = projectRows.flatMap((project) =>
    sequence(20).flatMap((i) => {
      const epicNumber = project * 20 + i;
      return sequence(4).map((r) => taskRow(epicNumber * 8 + 4 + r, epicNumber, project, epicNumber * 8 + r));
    }),
  );
  for (const batch of [allRoots.slice(0, 1200), allRoots.slice(1200)]) await db.insert(tasks).values(batch);
  for (const batch of [allChildren.slice(0, 1200), allChildren.slice(1200)]) await db.insert(tasks).values(batch);
  await db.insert(taskRelations).values([
    { id: uuid(30_000), tenantId, workspaceId, kind: 'blocks', fromTaskId: taskId(20 * 8), toTaskId: taskId(0), createdByActorId: actorId, createdAt },
    ...sequence(400).map((n): typeof taskRelations.$inferInsert => ({
      id: uuid(30_001 + n), tenantId, workspaceId, kind: 'blocks', fromTaskId: taskId((n + 1) * 8 + 2), toTaskId: taskId((n + 1) * 8 + 3), createdByActorId: actorId, createdAt,
    })),
  ]);
  for (const offset of sequence(4).map((n) => n * 2000)) {
    const batch = sequence(2000).map((i) => offset + i);
    await db.insert(workLogs).values(batch.map((n): typeof workLogs.$inferInsert => ({
      id: workLogId(n), tenantId, projectId: projectId(Math.floor((n % 600) / 20)), agentKind: 't3-code',
      state: n === 0 ? 'active' : 'ended', startedAt: n < 2000 ? createdAt : historicalAt,
      lastActivityAt: n === 0 ? regionBoundary : n < 2000 ? createdAt : historicalAt,
      host: 'dev-host', nativeSessionId: `native-${n}`, t3ThreadId: `thread-${n}`, t3EnvironmentId: 'environment',
    })));
    await db.insert(workLogTasks).values(batch.map((n) => ({ tenantId, workLogId: workLogId(n), taskId: taskId((n % 600) * 8) })));
  }
  await db.insert(workLogs).values({
    id: workLogId(8000), tenantId, projectId: projectId(2), agentKind: 't3-code', state: 'ended', startedAt: futureAt, lastActivityAt: futureAt,
    host: 'dev-host', nativeSessionId: 'future-session',
  });
  await db.insert(workLogTasks).values([
    { tenantId, workLogId: workLogId(0), taskId: taskId(4) },
    { tenantId, workLogId: workLogId(8000), taskId: taskId(40 * 8) },
  ]);
  ownerHeaders = await openSession(ownerEmail);
  listedHeaders = await openSession(listedEmail);
  sensitiveHeaders = await openSession(sensitiveEmail);
}, integrationTimeout(30_000));

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await itest.drop();
  }
});

it('serves the owner with a real Better Auth session within the warmed budget', async (context) => {
  expect((await app.request(path(), { headers: { 'x-tenant': tenantId } })).status).toBe(401);
  const data = await readWithinBudget(context, 'Owner');
  expect(data.projects).toHaveLength(31);
  expect(data.projects.find((p) => p.key === 'INB')?.epics).toEqual([]);
  expect(data.projects.filter((p) => p.key !== 'INB').every((p) => p.epics.length === 20)).toBe(true);
  expect(data.projects.flatMap((p) => p.epics.flatMap((e) => e.ticks))).toHaveLength(2000);
}, budgetTestTimeoutMs);

it('serves a mocked scoped-project grant with a real Better Auth session within the warmed budget', async (context) => {
  const data = await readWithinBudget(context, 'Listed projects', listedHeaders);
  expect(data.projects.map((p) => p.id).sort()).toEqual(listedProjects.map((id) => encodePublicId('prj', id)).sort());
  expect(data.projects.every((p) => p.epics.length === 20)).toBe(true);
  expect(data.unassignedEpics).toEqual([]);
}, budgetTestTimeoutMs);

const checkNewfoundlandBudget = async (context: TestContext, label: string, from: string) => {
  try {
    await db.update(tenants).set({ timezone: 'America/St_Johns' }).where(eq(tenants.id, tenantId));
    const data = await readWithinBudget(context, label, ownerHeaders, path(from, '2026-11-25'));
    expect(data.projects.flatMap((p) => p.epics.flatMap((e) => e.ticks))).toHaveLength(2000);
  } finally {
    await db.update(tenants).set({ timezone: 'Europe/Warsaw' }).where(eq(tenants.id, tenantId));
  }
};

it('serves the longest allowed 3,660-day window within the warmed budget', async (context) => {
  const data = await readWithinBudget(context, '3,660-day window', ownerHeaders, path('2017-01-01', '2027-01-08'));
  expect(data.projects.flatMap((p) => p.epics.flatMap((e) => e.ticks))).toHaveLength(8001);
}, budgetTestTimeoutMs);

it('serves a one-day Newfoundland window on the busiest day within the warmed budget', (context) =>
  checkNewfoundlandBudget(context, 'Newfoundland one-day', '2026-11-25'), budgetTestTimeoutMs);

it('serves a seven-day Newfoundland window ending on the busiest day within the warmed budget', (context) =>
  checkNewfoundlandBudget(context, 'Newfoundland seven-day', '2026-11-19'), budgetTestTimeoutMs);

it('serves a Newfoundland window containing the 2026-11-01 rollback within the warmed budget', (context) =>
  checkNewfoundlandBudget(context, 'Newfoundland rollback window', '2026-10-26'), budgetTestTimeoutMs);

it('projects an open epic from today plus the median span of its project’s hidden closed epics', async () => {
  const history = [
    ['2026-10-01', '2026-11-12', 'completed'],
    ['2026-11-10', '2026-11-16', 'completed'],
    ['2026-10-30', '2026-11-12', 'cancelled'],
    ['2026-11-14', '2026-11-23', 'completed'],
    ['2026-10-31', '2026-11-21', 'completed'],
  ] as const;
  const closedEpics = history.map(([startOn, endOn, state], i) => {
    const n = 600 + i;
    const startedAt = new Date(`${startOn}T10:00:00Z`);
    const closedAt = new Date(`${endOn}T10:00:00Z`);
    return {
      id: epicId(n), tenantId, workspaceId, refNumber: n + 1, name: `Historical Epic ${n + 1}`, color: 'gray', rank: rank(n),
      state, startOn, startedAt, createdAt: startedAt, updatedAt: closedAt, createdByActorId: actorId, updatedByActorId: actorId,
      completedAt: state === 'completed' ? closedAt : null, cancelledAt: state === 'cancelled' ? closedAt : null,
    };
  });
  const openEpicNumber = 600 + closedEpics.length;
  const openEpic = {
    id: epicId(openEpicNumber), tenantId, workspaceId, refNumber: openEpicNumber + 1, name: 'Projected Epic', color: 'gray',
    rank: rank(openEpicNumber), state: 'active' as const, startOn: '2026-11-29', targetOn: null, createdAt, updatedAt: createdAt,
    createdByActorId: actorId, updatedByActorId: actorId,
  };
  const epicFixture = [...closedEpics, openEpic];
  const taskFixture = epicFixture.map((epic, i) => ({
    ...taskRow(6000 + i, epic.refNumber - 1, 0, null), createdAt: epic.createdAt, updatedAt: epic.updatedAt,
  }));
  try {
    await db.insert(epics).values(epicFixture);
    await db.insert(tasks).values(taskFixture);
    const { data } = await read();
    const bars = data.projects.find((p) => p.key === key(0))?.epics;
    expect(data.today).toBe('2026-12-03');
    expect(bars?.filter((bar) => closedEpics.some((epic) => bar.ref === `E-${epic.refNumber}`))).toEqual([]);
    expect(bars?.find((bar) => bar.ref === `E-${openEpic.refNumber}`)).toMatchObject({
      targetOn: null,
      span: { start: '2026-11-29', startSource: 'startOn', end: '2026-12-16', endSource: 'projected' },
    });
  } finally {
    await db.delete(tasks).where(inArray(tasks.id, taskFixture.map(({ id }) => id)));
    await db.delete(epics).where(inArray(epics.id, epicFixture.map(({ id }) => id)));
  }
});

it('includes a WorkLog begun before the window when its last activity overlaps in the workspace timezone', async () => {
  const { data } = await read(listedHeaders, path('2026-12-02', '2026-12-02'));
  const epic = data.projects.find((p) => p.key === key(0))?.epics.find((e) => e.ref === 'E-1');
  expect(epic?.blocked).toBe(false);
  expect(data.projects.flatMap((p) => p.epics.flatMap((e) => e.ticks))).toMatchObject([
    { workLogId: encodePublicId('wl', workLogId(0)), at: createdAt.toISOString(), state: 'active', t3ThreadId: 'thread-0', t3EnvironmentId: 'environment',
      open: { kind: 'url', url: 'https://app.t3.codes/threads/environment/thread-0' } },
  ]);
});

it('never shows a listed token an unrouted WorkLog, even one linked to a task it can read', async () => {
  const unrouted = workLogId(8100);
  const at = new Date('2026-12-02T10:00:00Z');
  const wireId = encodePublicId('wl', unrouted);
  await db.insert(workLogs).values({
    id: unrouted, tenantId, projectId: null, agentKind: 't3-code', state: 'ended', startedAt: at, lastActivityAt: at, host: 'dev-host', nativeSessionId: 'unrouted-session',
  });
  await db.insert(workLogTasks).values({ tenantId, workLogId: unrouted, taskId: taskId(0) });
  try {
    const ticks = (data: Awaited<ReturnType<typeof read>>['data']) => data.projects.flatMap((p) => p.epics.flatMap((e) => e.ticks)).map((t) => t.workLogId);
    const listed = await read(listedHeaders, path('2026-12-02', '2026-12-02'));
    expect(ticks(listed.data)).toEqual([encodePublicId('wl', workLogId(0))]);
    expect(new Date(listed.data.projects.find((p) => p.key === key(0))?.lastActivityAt ?? 0).toISOString()).not.toBe(at.toISOString());
    expect(ticks((await read(ownerHeaders, path('2026-12-02', '2026-12-02'))).data)).toContain(wireId);
  } finally {
    await db.delete(workLogTasks).where(eq(workLogTasks.workLogId, unrouted));
    await db.delete(workLogs).where(eq(workLogs.id, unrouted));
  }
});

it('includes out-of-window WorkLogs in activity without returning them as ticks', async () => {
  const { data } = await read();
  expect(data.projects[0]?.key).toBe(key(2));
  expect(data.projects[0]?.lastActivityAt).toBe(futureAt.toISOString());
  expect(data.projects[0]?.epics.flatMap((e) => e.ticks).some((t) => t.workLogId === encodePublicId('wl', workLogId(8000)))).toBe(false);
});

const withBoundaryLogs = async (intervals: (string | [string, string])[], timezone: string, verify: (ids: (string | null)[]) => Promise<void>) => {
  const rows = intervals.map((interval, i): typeof workLogs.$inferInsert => {
    const [start, end] = typeof interval === 'string' ? [interval, interval] : interval;
    return {
      id: workLogId(8001 + i), tenantId, projectId: projectId(0), agentKind: 't3-code', state: 'ended', host: 'dev-host',
      nativeSessionId: `boundary-${i}`, startedAt: new Date(start), lastActivityAt: new Date(end),
    };
  });
  try {
    await db.update(tenants).set({ timezone }).where(eq(tenants.id, tenantId));
    await db.insert(workLogs).values(rows);
    await db.insert(workLogTasks).values(rows.map(({ id }) => ({ tenantId, workLogId: id, taskId: taskId(0) })));
    await verify(rows.map(({ id }) => encodePublicId('wl', id)));
  } finally {
    await db.delete(workLogs).where(inArray(workLogs.id, rows.map(({ id }) => id)));
    await db.update(tenants).set({ timezone: 'Europe/Warsaw' }).where(eq(tenants.id, tenantId));
  }
};

const tickIdsInWindow = async (from: string, to = from) => {
  const { data } = await read(listedHeaders, path(from, to));
  return data.projects.flatMap((p) => p.epics.flatMap((e) => e.ticks.map((t) => t.workLogId)));
};

it('includes local 23:30 but not the next midnight, and includes a WorkLog ending at the requested midnight', async () => {
  const midnight = '2026-12-10T23:00:00Z';
  await withBoundaryLogs([
    '2026-12-10T22:30:00Z', '2026-12-10T23:15:00Z', midnight, ['2026-12-10T22:59:59Z', midnight],
  ], 'Europe/Warsaw', async ([lastEvening, nextMorning, startsAtMidnight, endsAtMidnight]) => {
    expect(await tickIdsInWindow('2026-12-10')).toEqual([lastEvening, endsAtMidnight]);
    expect(await tickIdsInWindow('2026-12-11')).toEqual([endsAtMidnight, startsAtMidnight, nextMorning]);
  });
});

it('puts both occurrences of a repeated local midnight on the correct Havana date', async () => {
  await withBoundaryLogs(['2025-11-02T03:45:00Z', '2025-11-02T04:15:00Z', '2025-11-02T05:15:00Z'], 'America/Havana', async ([priorEvening, firstMidnight, secondMidnight]) => {
    expect(await tickIdsInWindow('2025-11-01')).toEqual([priorEvening]);
    expect(await tickIdsInWindow('2025-11-02')).toEqual([firstMidnight, secondMidnight]);
  });
});

it('includes a WorkLog crossing Newfoundland’s rollback to the previous day, not one wholly in the gap', async () => {
  await withBoundaryLogs([
    ['2009-11-01T02:30:30Z', '2009-11-01T02:32:00Z'],
    ['2009-11-01T02:30:45Z', '2009-11-01T02:30:59.999Z'],
    ['2009-11-01T02:30:59.999Z', '2009-11-01T02:31:00Z'],
  ], 'America/St_Johns', async ([crossesRollback, , endsAtRollback]) => {
    expect(await tickIdsInWindow('2009-10-31')).toEqual([crossesRollback, endsAtRollback]);
    expect(await tickIdsInWindow('2009-10-24', '2009-10-31')).toEqual([crossesRollback, endsAtRollback]);
  });
});

it('starts an epic on the earliest local WorkLog date when Newfoundland rolls back past midnight', async () => {
  const scope = eq(epics.id, epicId(0));
  await db.update(epics).set({ startOn: null }).where(scope);
  try {
    await withBoundaryLogs(['2009-11-01T02:30:00Z', '2009-11-01T02:45:00Z'], 'America/St_Johns', async () => {
      const { data } = await read();
      const bar = data.projects.find((p) => p.key === key(0))?.epics.find((e) => e.ref === 'E-1');
      expect(bar?.span).toMatchObject({ start: '2009-10-31', startSource: 'firstActivity' });
    });
  } finally {
    await db.update(epics).set({ startOn: '2026-11-25' }).where(scope);
  }
}, integrationTimeout(15_000));

it('includes a WorkLog spanning Casey’s rollback even when both endpoints are on the next local date', async () => {
  await withBoundaryLogs([
    ['2010-03-04T14:30:00Z', '2010-03-04T16:30:00Z'],
    ['2010-03-04T14:30:00Z', '2010-03-04T14:59:59.999Z'],
  ], 'Antarctica/Casey', async ([crossesRollback]) => {
    expect(await tickIdsInWindow('2010-03-04')).toEqual([crossesRollback]);
  });
});

it('uses PostgreSQL zone rules consistently across dates and ticks under SystemV/AST4ADT', async () => {
  await withBoundaryLogs(['2027-04-01T03:30:00Z'], 'SystemV/AST4ADT', async ([entry]) => {
    expect(await tickIdsInWindow('2027-03-31')).toEqual([]);
    expect(await tickIdsInWindow('2027-04-01')).toEqual([entry]);
  });
});

it('shows chips only for returned projects and preserves archived and sensitive epic-detail progress', async () => {
  const linkedProjectId = encodePublicId('prj', projectId(2));
  const scope = eq(projects.id, projectId(2));
  const compare = async (headers: Record<string, string>, visible: boolean) => {
    const epicResponse = await app.request(API_ROUTES.epicGet.path.replace(':id', 'E-1'), { headers });
    expect(epicResponse.status).toBe(200);
    const detail = epicEnvelope.parse(await epicResponse.json()).data;
    const { data } = await read(headers);
    const bar = data.projects.find((p) => p.key === key(0))?.epics.find((e) => e.ref === 'E-1');
    expect(detail.progress).toMatchObject({ total: 5, points: { total: 8 } });
    expect(bar?.progress).toEqual(detail.progress);
    expect(bar?.blocked).toBe(true);
    expect(data.projects.some((p) => p.id === linkedProjectId)).toBe(visible);
    expect(bar?.otherProjectIds).toEqual(visible ? [linkedProjectId] : []);
  };
  try {
    await db.update(projects).set({ estimateScheme: 'points' }).where(scope);
    await db.insert(tasks).values({ ...taskRow(5000, 0, 2, null), estimate: 8, blocked: true });
    await compare(listedHeaders, true);
    await db.update(projects).set({ sensitivity: 'sensitive' }).where(scope);
    await compare(ownerHeaders, true);
    await compare(listedHeaders, true);
    await db.update(projects).set({ archivedAt: regionBoundary }).where(scope);
    await compare(ownerHeaders, false);
  } finally {
    await db.delete(tasks).where(eq(tasks.id, taskId(5000)));
    await db.update(projects).set({ archivedAt: null, sensitivity: 'normal', estimateScheme: 'count' }).where(scope);
  }
}, integrationTimeout(15_000));

const withSensitiveProject = async (verify: () => Promise<void>) => {
  const scope = eq(projects.id, projectId(0));
  try {
    await db.update(projects).set({ sensitivity: 'sensitive' }).where(scope);
    await verify();
  } finally {
    await db.update(projects).set({ sensitivity: 'normal' }).where(scope);
  }
};

it('lists a sensitive project with its nested epics but without WorkLog ticks for a caller without sensitive read', async () => {
  await withSensitiveProject(async () => {
    const hidden = (await read(listedHeaders)).data.projects.find((p) => p.key === key(0));
    expect(hidden).toMatchObject({ name: 'Project 0', color: 'gray', unplanned: null });
    expect(hidden?.epics).toHaveLength(20);
    expect(hidden?.epics.flatMap((e) => e.ticks)).toEqual([]);
    const shown = (await read(ownerHeaders)).data.projects.find((p) => p.key === key(0));
    expect(shown?.epics).toHaveLength(20);
    expect(shown?.epics.flatMap((e) => e.ticks).length).toBeGreaterThan(0);
  });
}, integrationTimeout(15_000));

it('keeps sensitive WorkLog dates out of epic starts for a caller without sensitive read', async () => {
  const scope = eq(epics.id, epicId(0));
  await db.update(epics).set({ startOn: null }).where(scope);
  try {
    await withSensitiveProject(() => withBoundaryLogs(['2009-11-01T02:30:00Z'], 'Europe/Warsaw', async () => {
      const startOf = async (headers: Record<string, string>) =>
        (await read(headers)).data.projects.find((p) => p.key === key(0))?.epics.find((e) => e.ref === 'E-1')?.span;
      expect(await startOf(ownerHeaders)).toMatchObject({ start: '2009-11-01', startSource: 'firstActivity' });
      expect(await startOf(listedHeaders)).toMatchObject({ start: '2026-11-25', startSource: 'firstActivity' });
    }));
  } finally {
    await db.update(epics).set({ startOn: '2026-11-25' }).where(scope);
  }
}, integrationTimeout(15_000));

it('gives a sensitive-read caller without epic read Unplanned ticks and progress but no epics', async () => {
  const unlinkedTask = { ...taskRow(5001, 0, 0, null), epicId: null, epicLinkSeq: null };
  const unlinkedLog: typeof workLogs.$inferInsert = {
    id: workLogId(8010), tenantId, projectId: projectId(0), agentKind: 't3-code', state: 'ended', host: 'dev-host',
    nativeSessionId: 'unlinked-root', startedAt: createdAt, lastActivityAt: createdAt,
  };
  try {
    await db.insert(tasks).values(unlinkedTask);
    await db.insert(workLogs).values(unlinkedLog);
    await db.insert(workLogTasks).values([
      { tenantId, workLogId: workLogId(8010), taskId: taskId(5001) },
      { tenantId, workLogId: workLogId(8010), taskId: taskId(0) },
    ]);
    await withSensitiveProject(async () => {
      const { data } = await read(sensitiveHeaders);
      expect(data.projects.flatMap((p) => p.epics)).toEqual([]);
      expect(data.unassignedEpics).toEqual([]);
      expect(data.projects.find((p) => p.key === key(0))?.unplanned).toMatchObject({
        progress: { total: 1 }, ticks: [{ workLogId: encodePublicId('wl', workLogId(8010)) }],
      });
    });
  } finally {
    await db.delete(workLogs).where(eq(workLogs.id, workLogId(8010)));
    await db.delete(tasks).where(eq(tasks.id, taskId(5001)));
  }
}, integrationTimeout(15_000));

it('keeps a WorkLog linked to a sensitive task out of activity and ticks for a caller without sensitive read', async () => {
  const sensitiveTask = { ...taskRow(6002, 0, 40, null), epicId: null, epicLinkSeq: null };
  const taintedLog: typeof workLogs.$inferInsert = {
    id: workLogId(8020), tenantId, projectId: projectId(2), agentKind: 't3-code', state: 'ended', host: 'dev-host',
    nativeSessionId: 'tainted-root', startedAt: new Date('2026-11-20T10:00:00Z'), lastActivityAt: new Date('2026-11-20T10:00:00Z'),
  };
  try {
    await db.insert(projects).values({ id: projectId(40), tenantId, key: 'SNS', name: 'Sensitive', sensitivity: 'sensitive', createdAt, updatedAt: createdAt });
    await db.insert(statuses).values({ id: statusId(40), tenantId, projectId: projectId(40), name: 'Started', rank: 'a1', category: 'started' });
    await db.insert(epics).values({
      id: epicId(700), tenantId, workspaceId, refNumber: 701, name: 'Epic 701', color: 'gray', rank: rank(700), state: 'active',
      targetOn: '2026-12-15', createdAt, updatedAt: createdAt, createdByActorId: actorId, updatedByActorId: actorId,
    });
    await db.insert(tasks).values([taskRow(6001, 700, 2, null), sensitiveTask]);
    await db.insert(workLogs).values(taintedLog);
    await db.insert(workLogTasks).values([
      { tenantId, workLogId: workLogId(8020), taskId: taskId(6001) },
      { tenantId, workLogId: workLogId(8020), taskId: taskId(6002) },
    ]);
    const epicOf = async (headers: Record<string, string>) =>
      (await read(headers)).data.projects.find((p) => p.key === key(2))?.epics.find((e) => e.ref === 'E-701');
    const tick = { workLogId: encodePublicId('wl', workLogId(8020)) };
    const verify = async () => {
      const hidden = await epicOf(listedHeaders);
      expect(hidden?.span).not.toMatchObject({ start: '2026-11-20' });
      expect(hidden?.ticks).toEqual([]);
      const shown = await epicOf(ownerHeaders);
      expect(shown?.span).toMatchObject({ start: '2026-11-20', startSource: 'firstActivity' });
      expect(shown?.ticks).toEqual([expect.objectContaining(tick)]);
    };
    await verify();
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = 'replica'`);
      await tx.update(workLogs).set({ sensitiveTainted: false }).where(eq(workLogs.id, workLogId(8020)));
    });
    const [latch] = await db.select({ tainted: workLogs.sensitiveTainted }).from(workLogs).where(eq(workLogs.id, workLogId(8020)));
    expect(latch?.tainted).toBe(false);
    await verify();
  } finally {
    await db.delete(workLogs).where(eq(workLogs.id, workLogId(8020)));
    await db.delete(tasks).where(inArray(tasks.id, [taskId(6001), taskId(6002)]));
    await db.delete(epics).where(eq(epics.id, epicId(700)));
    await db.delete(statuses).where(eq(statuses.id, statusId(40)));
    await db.delete(projects).where(eq(projects.id, projectId(40)));
  }
}, integrationTimeout(15_000));
