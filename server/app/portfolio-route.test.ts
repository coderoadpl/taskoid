import { Hono } from 'hono';
import { z } from 'zod';
import { expect, it, vi } from 'vitest';
import { API_ROUTES } from '@taskoid/contract';
import { encodePublicId, type Identity } from '@taskoid/domain';
import type { PortfolioSnapshot, PortfolioTask } from '#core/portfolio-port.js';
import { baseDeps } from './testing.js';
import { registerPortfolioRoute } from './portfolio-route.js';

const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const instant = '2026-12-03T11:00:00Z';
const createdAt = '2026-11-01T10:00:00Z';
const project = (n: number, key: string, updatedAt = createdAt): PortfolioSnapshot['projects'][number] => ({ id: uuid(n), key, name: key, createdAt, updatedAt, color: 'gray', estimateScheme: 'count' });
const epic = (n: number, patch: Partial<PortfolioSnapshot['epics'][number]> = {}): PortfolioSnapshot['epics'][number] => ({
  id: uuid(n), name: `Epic ${n}`, ref: `E-${n}`, color: 'gray', state: 'planned', rank: `a${n}`,
  createdAt: '2026-11-01', startOn: null, targetOn: null, startedAt: null, completedAt: null, cancelledAt: null, ...patch,
});
const task = (p: number, e: number, seq: string, patch: Partial<PortfolioTask> = {}): PortfolioTask => ({
  projectId: uuid(p), epicId: uuid(e), root: true, statusCategory: 'started', estimate: null,
  createdOn: '2026-11-01', updatedAt: createdAt, linkSeq: seq, blocked: false, ...patch,
});
const snapshot: PortfolioSnapshot = {
  today: '2026-12-03', timezone: 'Europe/Warsaw', projects: [project(1, 'AA'), project(2, 'BB'), project(3, 'CC')],
  epics: [
    epic(11, { startOn: '2026-11-29', targetOn: '2026-12-05' }),
    epic(12, { state: 'completed', startedAt: '2026-11-20', completedAt: '2026-11-24' }),
    epic(13, { state: 'active' }),
    epic(14, { state: 'cancelled', cancelledAt: '2026-02-01' }),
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
  })),
};

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenantId: 'tenant', tenantSlug: 'tenant', tenantName: 'Tenant', staffRole: 'owner', memberId: null, actor: null,
};
const route = API_ROUTES.portfolio;
const endpoint = `${route.path}?from=2026-10-01&to=2026-12-10`;
const body = z.object({ ok: z.literal(true), data: route.contract.output });

const fixture = (patch: Partial<Identity> = {}) => {
  const app = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
  app.use('*', async (c, next) => { c.set('identity', { ...identity, ...patch }); await next(); });
  const read = vi.fn(async () => snapshot);
  registerPortfolioRoute(app, { ...baseDeps(), clock: { nowIso: () => instant }, portfolio: { read } });
  return { app, read };
};

it('returns every span source, uses the oldest root link on a tie, and deduplicates session ticks', async () => {
  const { app } = fixture();
  const response = await app.request(`${endpoint}&includeClosed=true`);
  expect(response.status).toBe(200);
  const { data } = body.parse(await response.json());
  expect(data.today).toBe('2026-12-03');
  expect(data.projects.map((p) => p.key)).toEqual(['BB', 'AA', 'CC']);
  expect(data.projects[0]?.epics).toMatchObject([
    { ref: 'E-11', span: { start: '2026-11-29', end: '2026-12-05', startSource: 'startOn', endSource: 'targetOn' },
      percent: 50, blocked: true, otherProjectIds: [encodePublicId('prj', uuid(1))],
      ticks: [{ workLogId: encodePublicId('wl', uuid(21)), agentKind: 't3-code', host: 'dev-host', t3ThreadId: 't3-thread', t3EnvironmentId: 't3-environment', nativeSessionId: 'native-session' }] },
    { ref: 'E-12', span: { start: '2026-11-20', end: '2026-11-24', startSource: 'startedAt', endSource: 'completedAt' } },
    { ref: 'E-13', span: { start: '2026-10-25', end: '2026-12-06', startSource: 'firstActivity', endSource: 'projected' } },
  ]);
  expect(data.projects[2]?.unplanned?.percent).toBe(100);
  expect(data.unassignedEpics).toEqual([]);
});

it('omits closed epics by default and returns unassigned epics only within the requested dates', async () => {
  const { app } = fixture();
  const { data } = body.parse(await (await app.request(`${route.path}?from=2026-11-01&to=2026-12-31`)).json());
  expect(data.projects[0]?.epics.map((e) => e.ref)).toEqual(['E-11', 'E-13']);
  expect(data.unassignedEpics).toMatchObject([{ ref: 'E-15', span: { start: '2026-12-16', end: '2026-12-16' } }]);
});

it('rejects invalid date ranges and unauthorized access before hitting the read port', async () => {
  const { app, read } = fixture({ scopes: [] });
  expect((await app.request(`${route.path}?from=2026-12-05&to=2026-12-01`)).status).toBe(400);
  expect((await app.request(endpoint)).status).toBe(403);
  expect(read).not.toHaveBeenCalled();
  const denied = fixture({ staffRole: null, tenantId: null });
  expect((await denied.app.request(endpoint)).status).toBe(403);
  expect(denied.read).not.toHaveBeenCalled();
});

it('passes the project and feature grants to the read port', async () => {
  const { app, read } = fixture({ scopes: ['projects:read'], projectAccess: { mode: 'listed', projectIds: [uuid(1)] } });
  expect((await app.request(endpoint)).status).toBe(200);
  expect(read).toHaveBeenCalledWith('tenant', { from: '2026-10-01', to: '2026-12-10' }, {
    projectIds: [uuid(1)], withTasks: false, withEpics: true, withTicks: false, includeSensitive: false, at: instant,
  });
});
