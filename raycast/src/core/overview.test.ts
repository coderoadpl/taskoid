import { type ApiClient } from '@taskoid/client';
import { type Overview, type Portfolio } from '@taskoid/contract';
import { ok } from '@taskoid/domain';
import { expect, it, vi } from 'vitest';
import { EPIC_ID, PROJECT_ID, STAMP, clientFailure } from './fixtures.js';
import { loadOverview } from './overview.js';

const progress = { total: 4, notStarted: 2, started: 1, completed: 1, cancelled: 0, percent: 25, points: null };
const project = { id: PROJECT_ID, key: 'INB', name: 'Inbox', color: 'gray', lastActivityAt: STAMP };
const epic = (number: number, targetOn: string | null, blocked = false): Portfolio['unassignedEpics'][number] => ({
  id: `${EPIC_ID.slice(0, -1)}${String(number)}`, ref: `E-${String(number)}`, name: `Epic ${String(number)}`, targetOn, blocked,
  color: 'gray', state: 'active', percent: 25, progress, otherProjectIds: [], ticks: [],
  span: { start: '2026-10-23', end: targetOn ?? '2026-12-20', startSource: 'startOn', endSource: targetOn ? 'targetOn' : 'projected' },
});

const views = (today = '2026-12-10') => {
  const overview: Overview = {
    projects: [{ ...project, name: 'Latest Inbox', openCount: 6, startedCount: 2, nextDueOn: null }],
    epics: [{ ...epic(1, null), progress: { ...progress, percent: 50 } }],
    blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
  };
  const portfolio: Portfolio = {
    today, timezone: 'Europe/Warsaw',
    projects: [{ ...project, unplanned: null, epics: [epic(1, '2026-12-17'), epic(2, '2026-12-01', true), epic(4, '2026-12-18'), epic(7, '2026-12-17')] }],
    unassignedEpics: [epic(3, '2026-12-22', true), epic(5, null), epic(6, '2026-12-10')],
  };
  return {
    overview: vi.fn<ApiClient['overview']>().mockResolvedValue(ok(overview)),
    portfolio: vi.fn<ApiClient['portfolio']>().mockResolvedValue(ok(portfolio)),
  };
};

it('requests the current quarter and combines both responses into deterministic risk order', async () => {
  const client = views();
  const signal = new AbortController().signal;
  const model = await loadOverview(client, new Date(STAMP), signal);
  expect(client.overview).toHaveBeenCalledExactlyOnceWith({}, signal);
  expect(client.portfolio).toHaveBeenCalledExactlyOnceWith({ from: '2026-10-01', to: '2026-12-31' }, signal);
  expect(model.epics.map(({ ref, risk }) => [ref, risk])).toEqual([
    ['E-2', 'Overdue'], ['E-3', 'Blocked'], ['E-6', 'Due soon'], ['E-1', 'Due soon'], ['E-7', 'Due soon'], ['E-4', 'On track'], ['E-5', 'No target'],
  ]);
  expect(model.epics[1]?.projectName).toBe('No home project');
  expect(model.epics[3]).toMatchObject({ id: EPIC_ID, name: 'Epic 1', projectName: 'Latest Inbox', percent: 50, url: `taskoid://epic/${EPIC_ID}` });
  expect(model.epics[4]?.percent).toBe(25);
});

it('switches to the workspace quarter when the local date differs at a boundary', async () => {
  const client = views('2027-01-01');
  const result = await loadOverview(client, new Date('2026-12-31T23:30:00Z'));
  expect(client.portfolio.mock.calls.map(([query]) => query)).toEqual([
    { from: '2026-10-01', to: '2026-12-31' }, { from: '2027-01-01', to: '2027-03-31' },
  ]);
  expect(result.quarter).toEqual({ from: '2027-01-01', to: '2027-03-31' });
});

it('surfaces a failed overview or portfolio instead of displaying incomplete risk data', async () => {
  const client = views();
  client.overview.mockResolvedValueOnce(clientFailure('Overview unavailable'));
  await expect(loadOverview(client)).rejects.toThrow('Overview unavailable');
  client.portfolio.mockResolvedValueOnce(clientFailure('Portfolio unavailable'));
  await expect(loadOverview(client)).rejects.toThrow('Portfolio unavailable');
});
