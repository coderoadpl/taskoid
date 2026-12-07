import { describe, expect, it, vi } from 'vitest';
import { encodePublicId, type Identity } from '@taskoid/domain';
import type { PortfolioRepository, PortfolioSnapshot, PortfolioTask } from '../portfolio-port.js';
import { readPortfolio } from './portfolio.js';

const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const now = '2026-12-03T11:00:00Z';
const createdAt = '2026-11-01T10:00:00Z';
const query = { from: '2026-11-01', to: '2026-12-31' };

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
  tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null,
};

const project = (n: number, key: string): PortfolioSnapshot['projects'][number] => ({
  id: uuid(n), key, name: key, color: 'gray', estimateScheme: 'count', createdAt, updatedAt: createdAt,
});
const epic = (n: number, patch: Partial<PortfolioSnapshot['epics'][number]> = {}): PortfolioSnapshot['epics'][number] => ({
  id: uuid(n), name: `Epic ${n}`, ref: `E-${n}`, color: 'gray', state: 'active', rank: `a${n}`, createdAt: '2026-11-01',
  updatedAt: createdAt, startOn: null, targetOn: null, startedAt: null, completedAt: null, cancelledAt: null, ...patch,
});
const task = (p: number, e: number | null, patch: Partial<PortfolioTask> = {}): PortfolioTask => ({
  projectId: uuid(p), epicId: e === null ? null : uuid(e), root: true, statusCategory: 'started', estimate: null, pointsScheme: false,
  createdOn: '2026-11-10', updatedAt: createdAt, linkSeq: e === null ? null : '1', blocked: false, ...patch,
});
const tick = (n: number, p: number, e: number | null): PortfolioSnapshot['ticks'][number] => ({
  id: uuid(n), projectId: uuid(p), epicId: e === null ? null : uuid(e), at: now, state: 'active', agentKind: 't3-code', host: 'dev-host',
  nativeSessionId: `session-${n}`, nativeThreadId: null, t3EnvironmentId: null, t3ThreadId: null,
  open: { kind: 'copy', text: `session-${n}`, label: 'T3 Code session id' },
});
const snapshot = (patch: Partial<PortfolioSnapshot>): PortfolioSnapshot => ({
  today: '2026-12-03', timezone: 'Europe/Warsaw', projects: [], epics: [], tasks: [], activity: [], ticks: [], ...patch,
});

const run = async (rows: PortfolioSnapshot, patch: Partial<Identity> = {}, includeClosed?: 'true' | 'false') => {
  const read = vi.fn<PortfolioRepository['read']>().mockResolvedValue(rows);
  const result = await readPortfolio(
    { tenantCreationMode: 'closed', identity: { ...identity, ...patch } },
    includeClosed === undefined ? query : { ...query, includeClosed },
    { portfolio: { read }, clock: { nowIso: () => now } },
  );
  if (!result.ok) throw new Error(result.error.message);
  return { data: result.value, read };
};

const workLogIds = (ticks: readonly { workLogId: string }[] | undefined) => ticks?.map((t) => t.workLogId) ?? [];

describe('readPortfolio Unplanned start', () => {
  it('starts an empty project on today and says so', async () => {
    const { data } = await run(snapshot({ projects: [project(1, 'AA')] }));
    expect(data.projects[0]?.unplanned).toMatchObject({
      span: { start: '2026-12-03', end: '2026-12-03', startSource: 'today', endSource: 'projected' }, progress: { total: 0 },
    });
  });

  it('starts on the earliest unlinked root task', async () => {
    const { data } = await run(snapshot({ projects: [project(1, 'AA')], tasks: [task(1, null, { createdOn: '2026-11-12' })] }));
    expect(data.projects[0]?.unplanned?.span).toMatchObject({ start: '2026-11-12', startSource: 'firstActivity' });
  });

  it('starts on unlinked activity when the project has no unlinked root', async () => {
    const { data } = await run(snapshot({
      projects: [project(1, 'AA')],
      activity: [{ projectId: uuid(1), epicId: null, firstOn: '2026-11-20', lastActivityAt: now }],
    }));
    expect(data.projects[0]?.unplanned?.span).toMatchObject({ start: '2026-11-20', startSource: 'firstActivity' });
  });
});

describe('readPortfolio hidden epics', () => {
  it('drops the ticks of a closed epic hidden by the default window instead of moving them to Unplanned', async () => {
    const { data } = await run(snapshot({
      projects: [project(1, 'AA')],
      epics: [epic(11, { state: 'completed', completedAt: '2026-11-20' })],
      tasks: [task(1, 11), task(1, null)],
      ticks: [tick(21, 1, 11), tick(22, 1, null)],
    }));
    expect(data.projects[0]?.epics).toEqual([]);
    expect(workLogIds(data.projects[0]?.unplanned?.ticks)).toEqual([encodePublicId('wl', uuid(22))]);
    expect(data.unassignedEpics).toEqual([]);
  });

  it('shows the same closed epic with its tick once closed epics are requested', async () => {
    const { data } = await run(snapshot({
      projects: [project(1, 'AA')],
      epics: [epic(11, { state: 'completed', completedAt: '2026-11-20' })],
      tasks: [task(1, 11), task(1, null)],
      ticks: [tick(21, 1, 11), tick(22, 1, null)],
    }), {}, 'true');
    expect(workLogIds(data.projects[0]?.epics[0]?.ticks)).toEqual([encodePublicId('wl', uuid(21))]);
  });

  it('drops epic ticks for a caller without epic read and keeps unlinked root ticks in Unplanned', async () => {
    const { data, read } = await run(snapshot({
      projects: [project(1, 'AA')],
      tasks: [task(1, 11), task(1, null)],
      ticks: [tick(21, 1, 11), tick(22, 1, null)],
    }), { scopes: ['projects:read', 'tasks:read', 'worklogs:read', 'sensitive:read'] });
    expect(read.mock.calls[0]?.[2]).toMatchObject({ withEpics: false, withTicks: true, includeSensitive: true });
    expect(data.projects[0]?.epics).toEqual([]);
    expect(data.unassignedEpics).toEqual([]);
    expect(data.projects[0]?.unplanned).toMatchObject({ progress: { total: 1 } });
    expect(workLogIds(data.projects[0]?.unplanned?.ticks)).toEqual([encodePublicId('wl', uuid(22))]);
  });
});

describe('readPortfolio sensitive projects', () => {
  it('asks the repository to hide sensitive activity from a caller without sensitive read and nests the epic', async () => {
    const { data, read } = await run(snapshot({
      projects: [project(1, 'SEC')],
      epics: [epic(11)],
      tasks: [task(1, 11, { statusCategory: 'completed' }), task(1, 11)],
    }), { scopes: ['projects:read', 'tasks:read', 'epics:read', 'worklogs:read'] });
    expect(read.mock.calls[0]?.[2]).toMatchObject({ includeSensitive: false, withEpics: true, withTicks: true });
    expect(data.projects).toMatchObject([{ key: 'SEC', unplanned: null, epics: [{ ref: 'E-11', percent: 50, ticks: [] }] }]);
    expect(data.projects[0]?.epics[0]?.span).toMatchObject({ start: '2026-11-10', startSource: 'firstActivity' });
  });

  it('scopes a listed token to its project ids so the repository cannot return unrouted WorkLogs', async () => {
    const { read } = await run(snapshot({ projects: [project(1, 'LST')] }), {
      projectAccess: { mode: 'listed', projectIds: [uuid(1)] }, scopes: ['projects:read', 'tasks:read', 'epics:read', 'worklogs:read'],
    });
    expect(read.mock.calls[0]?.[2]).toMatchObject({ projectIds: [uuid(1)] });
    const owner = await run(snapshot({ projects: [project(1, 'LST')] }));
    expect(owner.read.mock.calls[0]?.[2]).toMatchObject({ projectIds: null });
  });

  it('includes sensitive activity for a caller with sensitive read', async () => {
    const { data, read } = await run(snapshot({
      projects: [project(1, 'SEC')],
      epics: [epic(11)],
      tasks: [task(1, 11)],
      activity: [{ projectId: uuid(1), epicId: uuid(11), firstOn: '2026-11-02', lastActivityAt: now }],
      ticks: [tick(21, 1, 11)],
    }), { scopes: ['projects:read', 'tasks:read', 'epics:read', 'worklogs:read', 'sensitive:read'] });
    expect(read.mock.calls[0]?.[2]).toMatchObject({ includeSensitive: true, withEpics: true });
    expect(data.projects[0]?.epics[0]).toMatchObject({ span: { start: '2026-11-02' }, ticks: [{ workLogId: encodePublicId('wl', uuid(21)) }] });
  });
});
