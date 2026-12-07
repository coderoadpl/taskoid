import { Hono } from 'hono';
import { z } from 'zod';
import { expect, it, vi } from 'vitest';
import { API_ROUTES } from '@taskoid/contract';
import { encodePublicId, type Identity } from '@taskoid/domain';
import type { PortfolioRepository, PortfolioSnapshot, PortfolioTask } from '#core/portfolio-port.js';
import { baseDeps } from './testing.js';
import { registerPortfolioRoute } from './portfolio-route.js';

const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const instant = '2026-12-03T11:00:00Z';
const createdAt = '2026-11-01T10:00:00Z';
const project = (n: number, key: string, updatedAt = createdAt): PortfolioSnapshot['projects'][number] => ({ id: uuid(n), key, name: key, createdAt, updatedAt, color: 'gray', estimateScheme: 'count' });
const epic = (n: number, patch: Partial<PortfolioSnapshot['epics'][number]> = {}): PortfolioSnapshot['epics'][number] => ({
  id: uuid(n), name: `Epic ${n}`, ref: `E-${n}`, color: 'gray', state: 'planned', rank: `a${n}`,
  createdAt: '2026-11-01', updatedAt: createdAt, startOn: null, targetOn: null, startedAt: null, completedAt: null, cancelledAt: null, ...patch,
});
const task = (p: number, e: number, seq: string, patch: Partial<PortfolioTask> = {}): PortfolioTask => ({
  projectId: uuid(p), epicId: uuid(e), root: true, statusCategory: 'started', estimate: null, pointsScheme: false,
  createdOn: '2026-11-01', updatedAt: createdAt, linkSeq: seq, blocked: false, ...patch,
});
const snapshot: PortfolioSnapshot = {
  today: '2026-12-03', timezone: 'Europe/Warsaw', projects: [project(1, 'AA'), project(2, 'BB'), project(3, 'CC')],
  epics: [
    epic(11, { startOn: '2026-11-29', targetOn: '2026-12-05' }),
    epic(12, { state: 'completed', startedAt: '2026-11-20', completedAt: '2026-11-24' }),
    epic(13, { state: 'active' }),
    epic(14, { state: 'cancelled', createdAt: '2026-01-15', cancelledAt: '2026-02-01' }),
    epic(15, { createdAt: '2026-12-16' }),
  ],
  tasks: [
    task(1, 11, '9007199254740993', { statusCategory: 'completed' }), task(2, 11, '9007199254740992', { blocked: true }),
    task(1, 11, '8', { root: false }), task(2, 12, '10'), task(2, 13, '11'), task(2, 14, '12', { createdOn: '2026-01-30' }),
    task(3, 0, '13', { epicId: null, statusCategory: 'completed' }),
  ],
  activity: [{ projectId: uuid(2), epicId: uuid(13), firstOn: '2026-10-25', lastActivityAt: instant }],
  ticks: [2, 1].map((p) => ({
    projectId: uuid(p), epicId: uuid(11), id: uuid(21), at: instant, state: 'active', agentKind: 't3-code', host: 'dev-host',
    nativeSessionId: 'native-session', nativeThreadId: 'native-thread', t3ThreadId: 't3-thread', t3EnvironmentId: 't3-environment',
    open: { kind: 'url', url: 'https://app.t3.codes/threads/t3-environment/t3-thread' },
  })),
};

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantId: 'tenant', tenantSlug: 'tenant', tenantName: 'Tenant', staffRole: 'owner', memberId: null, actor: null,
};
const route = API_ROUTES.portfolio;
const endpoint = `${route.path}?from=2026-10-01&to=2026-12-10`;
const body = z.object({ ok: z.literal(true), data: route.contract.output });

const fixture = (patch: Partial<Identity> = {}, rows = snapshot) => {
  const app = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
  app.use('*', async (c, next) => { c.set('identity', { ...identity, ...patch }); await next(); });
  const read = vi.fn(async (...[, , options]: Parameters<PortfolioRepository['read']>) => ({
    ...rows, epics: options.withEpics ? rows.epics : [],
  }));
  registerPortfolioRoute(app, { ...baseDeps(), clock: { nowIso: () => instant }, portfolio: { read } });
  const get = async (path = endpoint) => body.parse(await (await app.request(path)).json()).data;
  return { app, read, get };
};

it('returns every span source, uses the oldest root link on a tie, and deduplicates session ticks', async () => {
  const { app } = fixture();
  const response = await app.request(`${endpoint}&includeClosed=true`);
  expect(response.status).toBe(200);
  const { data } = body.parse(await response.json());
  expect(data.today).toBe('2026-12-03');
  expect(data.projects.map((p) => p.key)).toEqual(['BB', 'AA', 'CC']);
  expect(data.projects[0]?.epics).toMatchObject([
    { ref: 'E-11', targetOn: '2026-12-05', span: { start: '2026-11-29', end: '2026-12-05', startSource: 'startOn', endSource: 'targetOn' },
      percent: 50, blocked: true, otherProjectIds: [encodePublicId('prj', uuid(1))],
      ticks: [{ workLogId: encodePublicId('wl', uuid(21)), agentKind: 't3-code', host: 'dev-host', t3ThreadId: 't3-thread', t3EnvironmentId: 't3-environment', nativeSessionId: 'native-session',
        open: { kind: 'url', url: 'https://app.t3.codes/threads/t3-environment/t3-thread' } }] },
    { ref: 'E-12', targetOn: null, span: { start: '2026-11-20', end: '2026-11-24', startSource: 'startedAt', endSource: 'completedAt' } },
    { ref: 'E-13', span: { start: '2026-10-25', end: '2026-12-06', startSource: 'firstActivity', endSource: 'projected' } },
  ]);
  expect(data.projects[2]?.unplanned?.percent).toBe(100);
  expect(data.unassignedEpics).toEqual([]);
});

it('omits closed epics by default and returns unassigned epics only within the requested dates', async () => {
  const { app } = fixture();
  const { data } = body.parse(await (await app.request(`${route.path}?from=2026-11-01&to=2026-12-31`)).json());
  expect(data.projects[0]?.epics.map((e) => e.ref)).toEqual(['E-11', 'E-13']);
  expect(data.unassignedEpics).toMatchObject([{ ref: 'E-15', span: { start: '2026-12-16', end: '2026-12-16', startSource: 'createdAt', endSource: 'clampedToStart' } }]);
});

it('rejects invalid date ranges and unauthorized access before hitting the read port', async () => {
  const { app, read } = fixture();
  expect((await app.request(`${route.path}?from=2026-12-05&to=2026-12-01`)).status).toBe(400);
  expect((await app.request(`${route.path}?from=2026-01-01&to=2036-01-09`)).status).toBe(400);
  expect(read).not.toHaveBeenCalled();
  const unscoped = fixture({ scopes: [] });
  expect((await unscoped.app.request(endpoint)).status).toBe(403);
  expect(unscoped.read).not.toHaveBeenCalled();
  const denied = fixture({ staffRole: null, tenantId: null });
  expect((await denied.app.request(endpoint)).status).toBe(403);
  expect(denied.read).not.toHaveBeenCalled();
});

it('accepts a window of exactly 3660 inclusive days', async () => {
  const { app, read } = fixture();
  expect((await app.request(`${route.path}?from=2026-01-01&to=2036-01-08`)).status).toBe(200);
  expect(read).toHaveBeenCalledOnce();
});

it('omits epics for a listed-project principal with project and task scopes but no epic scope', async () => {
  const { get, read } = fixture({ scopes: ['projects:read', 'tasks:read'], projectAccess: { mode: 'listed', projectIds: [uuid(1)] } });
  const data = await get();
  expect(data.projects.flatMap((p) => p.epics)).toEqual([]);
  expect(data.unassignedEpics).toEqual([]);
  expect(read).toHaveBeenCalledWith('tenant', { from: '2026-10-01', to: '2026-12-10' }, {
    projectIds: [uuid(1)], withTasks: true, withEpics: false, withTicks: false, includeSensitive: false, at: instant,
  });
});

it.each(['false', 'true'] as const)('uses closed visibility, not the window, for Unplanned membership (includeClosed=%s)', async (includeClosed) => {
  const { get } = fixture({}, {
    ...snapshot, ticks: [],
    epics: snapshot.epics.filter((e) => ['E-11', 'E-12', 'E-14'].includes(e.ref)),
    tasks: [task(1, 11, '10'), task(2, 12, '11'), task(3, 14, '12', { createdOn: '2026-01-30' }),
      ...[1, 2, 3].map((p) => task(p, 0, '13', { epicId: null }))],
  });
  const { projects } = await get(`${route.path}?from=2026-11-02&to=2026-11-02&includeClosed=${includeClosed}`);
  expect(projects.every((p) => p.epics.length === 0)).toBe(true);
  expect(projects.find((p) => p.key === 'AA')?.unplanned).toBeNull();
  expect(projects.find((p) => p.key === 'BB')?.unplanned?.progress.total ?? null).toBe(includeClosed === 'true' ? null : 1);
  expect(projects.find((p) => p.key === 'CC')?.unplanned?.progress.total).toBe(1);
  const future = await get(`${route.path}?from=2026-12-20&to=2026-12-31&includeClosed=${includeClosed}`);
  expect(future.projects.every((p) => p.unplanned === null)).toBe(true);
});

it('starts Unplanned on the local day of an earlier unplanned WorkLog, not an epic WorkLog', async () => {
  const firstOn = '2026-12-02';
  const at = '2026-12-01T23:15:00Z';
  const { get } = fixture({}, {
    ...snapshot, epics: [], tasks: [task(3, 0, '13', { epicId: null, createdOn: '2026-12-04' })],
    activity: [
      { projectId: uuid(3), epicId: uuid(11), firstOn: '2026-11-29', lastActivityAt: instant },
      { projectId: uuid(3), epicId: null, firstOn, lastActivityAt: at },
    ],
    ticks: snapshot.ticks.slice(0, 1).map((tick) => ({ ...tick, projectId: uuid(3), epicId: null, at })),
  });
  const data = await get(`${route.path}?from=${firstOn}&to=${firstOn}`);
  expect(data.projects.find((p) => p.key === 'CC')?.unplanned).toMatchObject({
    span: { start: firstOn, end: '2026-12-03', startSource: 'firstActivity' },
    progress: { total: 1 }, blocked: false, ticks: [{ workLogId: encodePublicId('wl', uuid(21)), at: '2026-12-01T23:15:00.000Z' }],
  });
});

it('ends a recently cancelled epic on its cancellation day when it has no target', async () => {
  const { get } = fixture({}, { ...snapshot, epics: [epic(14, { state: 'cancelled', cancelledAt: '2026-11-25' })] });
  const data = await get(`${endpoint}&includeClosed=true`);
  expect(data.projects.flatMap((p) => p.epics)).toMatchObject([{ ref: 'E-14', span: { end: '2026-11-25', endSource: 'cancelledAt' } }]);
});

it('draws a late-starting epic on its real start day and keeps its original target', async () => {
  const { get } = fixture({}, { ...snapshot, epics: [epic(11, { startedAt: '2026-11-30', targetOn: '2026-11-10' })], ticks: [] });
  const beforeStart = await get(`${route.path}?from=2026-11-10&to=2026-11-29`);
  expect(beforeStart.projects.flatMap((p) => p.epics)).toEqual([]);
  const atStart = await get(`${route.path}?from=2026-11-30&to=2026-11-30`);
  const bar = atStart.projects.flatMap((p) => p.epics)[0];
  expect(bar).toMatchObject({
    targetOn: '2026-11-10', span: { start: '2026-11-30', end: '2026-11-30', startSource: 'startedAt', endSource: 'clampedToStart' },
  });
  if (!bar) throw new Error('Missing clamped epic');
  expect(route.contract.output.safeParse({ ...atStart, unassignedEpics: [{ ...bar, span: { ...bar.span, end: '2026-11-10' } }] }).success).toBe(false);
});

it('keeps an overdue bar when a linked WorkLog overlaps the requested window', async () => {
  const { get } = fixture({}, { ...snapshot, epics: [epic(11, { startOn: '2026-11-01', targetOn: '2026-11-10' })] });
  const data = await get(`${route.path}?from=2026-12-03&to=2026-12-03`);
  expect(data.projects.flatMap((p) => p.epics)).toMatchObject([{ ref: 'E-11', span: { end: '2026-11-10' }, ticks: [{ at: '2026-12-03T11:00:00.000Z' }] }]);
});

it('starts an epic at its first linked task if there is no earlier WorkLog', async () => {
  const { get } = fixture({}, { ...snapshot, activity: [], epics: [epic(13, { createdAt: '2026-11-14' })] });
  expect((await get()).projects.flatMap((p) => p.epics)).toMatchObject([{ ref: 'E-13', span: { start: '2026-11-01', startSource: 'firstActivity' } }]);
});

it('orders the home project by the epic update even when the epic is outside the window', async () => {
  const changedAt = '2026-12-04T11:00:00Z';
  const { get } = fixture({}, { ...snapshot, ticks: [], epics: [epic(11, { startOn: '2026-11-01', targetOn: '2026-11-05', updatedAt: changedAt })] });
  const data = await get(`${route.path}?from=2026-12-03&to=2026-12-03`);
  expect(data.projects[0]).toMatchObject({ key: 'BB', lastActivityAt: '2026-12-04T11:00:00.000Z', epics: [] });
});

it('rejects year zero in either date before calling the repository', async () => {
  const { app, read } = fixture();
  expect((await app.request(`${route.path}?from=0000-01-01&to=2026-12-03`)).status).toBe(400);
  expect((await app.request(`${route.path}?from=0000-01-01&to=0000-01-02`)).status).toBe(400);
  expect(read).not.toHaveBeenCalled();
});
