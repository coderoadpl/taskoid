import type { Overview, Portfolio } from '@taskoid/contract';
import { describe, expect, it } from 'vitest';

import {
  attentionRows, barGeometry, buildHierarchy, customWindow, defaultWindow, epicsOutsidePortfolio, ganttRows, latestSessions, MAX_WINDOW_DAYS, monthColumns, openAction,
  outsideGroups, overviewWindow, overviewKpis, quarterlyMilestones, shiftWindow, tickGroups, tickMarks, todayPct, type EpicBar, type ProjectRow,
} from './index.js';

const progress = (percent: number | null, total = 2) => ({ total, notStarted: 0, started: 0, completed: 0, cancelled: 0, percent, points: null });
const open = { kind: 'url' as const, url: 'https://t3.example/thread/1' };
const tick = (at: string, workLogId = 'wl_1') => ({
  workLogId, at, agentKind: 'claude-code' as const, state: 'active' as const, nativeSessionId: 's', nativeThreadId: null,
  t3EnvironmentId: null, t3ThreadId: null, host: 'elitedesk', open,
});
const epic = (id: string, percent: number | null, patch: Partial<EpicBar> = {}): EpicBar => ({
  id, ref: `E-${id.length}`, name: `Epic ${id}`, color: 'blue', state: 'active', targetOn: '2027-03-31', otherProjectIds: [],
  span: { start: '2027-01-01', end: '2027-03-31', startSource: 'startOn', endSource: 'targetOn' },
  blocked: false, percent, progress: progress(percent), ticks: [], ...patch,
});
const project = (id: string, parentId: string | null = null, patch: Partial<ProjectRow> = {}): ProjectRow => ({
  id, key: id.toUpperCase(), name: `Project ${id}`, color: 'green', parentId, isInbox: false, archivedAt: null, ...patch,
});
const metrics = (id: string, openCount: number, startedCount: number, nextDueOn: string | null, lastActivityAt: string) => ({
  id, key: id.toUpperCase(), name: id, color: 'green' as const, openCount, startedCount, nextDueOn, lastActivityAt,
});

const overview: Overview = {
  projects: [
    metrics('inbox', 4, 0, null, '2026-12-01T00:00:00.000Z'),
    metrics('life', 2, 1, '2027-02-01', '2026-12-10T00:00:00.000Z'),
    metrics('home', 3, 2, '2026-12-20', '2026-12-12T00:00:00.000Z'),
    metrics('van', 1, 0, null, '2026-11-01T00:00:00.000Z'),
  ],
  epics: [
    { id: 'e1', ref: 'E-1', name: 'One', state: 'active', progress: progress(50) },
    { id: 'e2', ref: 'E-2', name: 'Two', state: 'planned', progress: progress(null, 0) },
    { id: 'e3', ref: 'E-3', name: 'Three', state: 'completed', progress: progress(100) },
    { id: 'e4', ref: 'E-4', name: 'Four', state: 'active', progress: progress(25) },
  ],
  blocked: [{ id: 't1', ref: 'HOM-1', title: 'Blocked', projectId: 'home', blocked: true, openBlockerCount: 1 }],
  needsDecision: [],
  activeWorkLogs: [{ id: 'wl_1', agentKind: 'codex', projectId: 'home', taskIds: [], host: 'h', lastActivityAt: '2026-12-13T00:00:00.000Z', open }],
  unroutedWorkLogs: [],
};

const portfolio: Portfolio = {
  today: '2026-12-14', timezone: 'Europe/Warsaw',
  projects: [
    { id: 'inbox', key: 'INBOX', name: 'inbox', color: 'gray', lastActivityAt: '2026-12-01T00:00:00.000Z', epics: [epic('attic', 20)], unplanned: null },
    {
      id: 'old', key: 'OLD', name: 'old', color: 'gray', lastActivityAt: '2026-01-01T00:00:00.000Z', epics: [],
      unplanned: { span: { start: '2026-01-01', end: '2026-02-01', startSource: 'firstActivity', endSource: 'projected' }, blocked: false, percent: 0, progress: progress(0, 1), ticks: [] },
    },
    { id: 'quiet', key: 'QUIET', name: 'quiet', color: 'gray', lastActivityAt: '2026-01-01T00:00:00.000Z', epics: [], unplanned: null },
    {
      id: 'home', key: 'HOME', name: 'home', color: 'green', lastActivityAt: '2026-12-13T00:00:00.000Z', epics: [epic('kitchen', 40), epic('garden', null)],
      unplanned: { span: { start: '2026-12-01', end: '2026-12-14', startSource: 'firstActivity', endSource: 'projected' }, blocked: false, percent: null, progress: progress(null, 0), ticks: [tick('2026-12-10T10:00:00.000Z')] },
    },
    {
      id: 'life', key: 'LIFE', name: 'life', color: 'green', lastActivityAt: '2026-12-01T00:00:00.000Z', epics: [epic('plan', 80)],
      unplanned: { span: { start: '2026-12-01', end: '2026-12-14', startSource: 'firstActivity', endSource: 'projected' }, blocked: false, percent: null, progress: progress(null, 0), ticks: [] },
    },
    {
      id: 'van', key: 'VAN', name: 'van', color: 'green', lastActivityAt: '2026-11-01T00:00:00.000Z', epics: [],
      unplanned: { span: { start: '2026-10-01', end: '2026-12-14', startSource: 'firstActivity', endSource: 'projected' }, blocked: true, percent: 0, progress: progress(0, 1), ticks: [] },
    },
  ],
  unassignedEpics: [epic('loose', 10)],
};

const projects = [
  project('inbox', null, { isInbox: true }),
  project('life'),
  project('home', 'life'),
  project('van', 'home'),
  project('empty'),
  project('old', null, { archivedAt: '2026-01-01T00:00:00.000Z' }),
  project('orphan', 'old'),
  project('lost', 'missing'),
];

describe('buildHierarchy', () => {
  const roots = buildHierarchy({ projects, overview, portfolio });

  it('nests projects by parent in list order, skipping the inbox and archived projects and promoting orphans', () => {
    expect(roots.map(({ id }) => id)).toEqual(['life', 'empty', 'orphan', 'lost']);
    expect(roots[0]?.children.map(({ id, depth }) => [id, depth])).toEqual([['home', 2]]);
    expect(roots[0]?.children[0]?.children.map(({ id, depth }) => [id, depth])).toEqual([['van', 3]]);
  });

  it('keeps direct metrics and rolls the subtree up', () => {
    const [life] = roots;
    expect(life).toMatchObject({
      openCount: 2, startedCount: 1, nextDueOn: '2027-02-01', totalOpenCount: 6, totalStartedCount: 3,
      subtreeNextDueOn: '2026-12-20', subtreeLastActivityAt: '2026-12-13T00:00:00.000Z', subtreeEpicCount: 3, subtreeAveragePercent: 60,
    });
    expect(life?.epics.map(({ id }) => id)).toEqual(['plan']);
    expect(life?.children[0]?.children[0]?.unplanned?.span.endSource).toBe('projected');
  });

  it('shows a project with no tasks and works before the portfolio loads', () => {
    expect(roots[1]).toMatchObject({ id: 'empty', openCount: 0, totalOpenCount: 0, subtreeNextDueOn: null, lastActivityAt: null, subtreeAveragePercent: null, epics: [] });
    const bare = buildHierarchy({ projects });
    expect(bare.map(({ id }) => id)).toEqual(['life', 'empty', 'orphan', 'lost']);
    expect(bare[0]).toMatchObject({ totalOpenCount: 0, subtreeEpicCount: 0 });
  });
});

describe('overviewKpis', () => {
  it('counts projects, tasks, open epics with their average and attention lists', () => {
    expect(overviewKpis(projects, overview)).toEqual({
      projects: 6, openTasks: 10, startedTasks: 3, openEpics: 3, epicAveragePercent: 38, blocked: 1, needsDecision: 0, activeAgents: 1,
    });
    expect(overviewKpis([], { ...overview, epics: [] }).epicAveragePercent).toBeNull();
  });
});

describe('gantt windows', () => {
  it('opens on the year window from the current month to the end of next year', () => {
    expect(defaultWindow('2026-12-14')).toEqual({ preset: 'year', from: '2026-12-01', to: '2027-12-31' });
    expect(defaultWindow('2026-12-14', 'quarter')).toEqual({ preset: 'quarter', from: '2026-12-01', to: '2027-02-28' });
    expect(defaultWindow('2026-12-14', 'halfYear')).toEqual({ preset: 'halfYear', from: '2026-12-01', to: '2027-05-31' });
  });

  it('steps presets by whole periods and custom ranges by their length', () => {
    expect(shiftWindow(defaultWindow('2026-12-14'), 1)).toEqual({ preset: 'year', from: '2027-12-01', to: '2028-12-31' });
    expect(shiftWindow(defaultWindow('2026-12-14', 'quarter'), -1)).toEqual({ preset: 'quarter', from: '2026-09-01', to: '2026-11-30' });
    expect(shiftWindow(customWindow('2027-01-01', '2027-01-10'), 1)).toEqual({ preset: 'custom', from: '2027-01-11', to: '2027-01-20' });
  });

  it('orders a reversed custom range and caps it below the API limit', () => {
    expect(customWindow('2027-02-01', '2027-01-01')).toEqual({ preset: 'custom', from: '2027-01-01', to: '2027-02-01' });
    const capped = customWindow('2020-01-01', '2040-01-01');
    expect((Date.parse(capped.to) - Date.parse(capped.from)) / 86_400_000).toBe(MAX_WINDOW_DAYS - 1);
  });

  it('reads the overview around today within the API limit', () => {
    expect(overviewWindow('2026-12-14')).toEqual({ from: '2021-12-20', to: '2031-12-08' });
  });

  it('lays month columns across the window and places today', () => {
    const window = defaultWindow('2026-12-14', 'quarter');
    const columns = monthColumns(window);
    expect(columns.map(({ key, month, year }) => [key, month, year])).toEqual([['2026-12', 12, 2026], ['2027-01', 1, 2027], ['2027-02', 2, 2027]]);
    expect(columns[0]).toMatchObject({ start: '2026-12-01', end: '2026-12-31', leftPct: 0 });
    expect(columns.reduce((sum, { widthPct }) => sum + widthPct, 0)).toBeCloseTo(100);
    expect(monthColumns(customWindow('2027-01-15', '2027-02-10'))[0]).toMatchObject({ start: '2027-01-15', end: '2027-01-31' });
    expect(todayPct(window, '2026-12-01')).toBeCloseTo((0.5 / 90) * 100);
    expect(todayPct(window, '2027-03-01')).toBeNull();
  });
});

describe('gantt bars', () => {
  const window = defaultWindow('2026-12-14', 'quarter');

  it('clips bars to the window and marks projected ends', () => {
    expect(barGeometry({ start: '2026-12-01', end: '2026-12-30', startSource: 'startOn', endSource: 'targetOn' }, window)).toEqual({
      leftPct: 0, widthPct: (30 / 90) * 100, clippedLeft: false, clippedRight: false, isProjected: false, visible: true,
    });
    expect(barGeometry({ start: '2026-11-01', end: '2027-04-01', startSource: 'createdAt', endSource: 'projected' }, window)).toMatchObject({
      leftPct: 0, widthPct: 100, clippedLeft: true, clippedRight: true, isProjected: true, visible: true,
    });
    expect(barGeometry({ start: '2027-04-01', end: '2027-05-01', startSource: 'startOn', endSource: 'targetOn' }, window).visible).toBe(false);
    expect(barGeometry({ start: '2026-10-01', end: '2026-11-30', startSource: 'startOn', endSource: 'targetOn' }, window)).toMatchObject({ visible: false, widthPct: 0 });
  });

  it('places work-log ticks on their local day, pins earlier ones to the left edge and drops later ones', () => {
    const marks = tickMarks([tick('2026-12-31T23:30:00.000Z'), tick('2027-06-01T00:00:00.000Z'), tick('2026-10-02T08:00:00.000Z')], window, 'Europe/Warsaw');
    expect(marks).toEqual([
      { leftPct: (31.5 / 90) * 100, at: '2026-12-31T23:30:00.000Z', day: '2027-01-01', clippedLeft: false, workLogId: 'wl_1', agentKind: 'claude-code', state: 'active', host: 'elitedesk', open },
      { leftPct: 0, at: '2026-10-02T08:00:00.000Z', day: '2026-10-02', clippedLeft: true, workLogId: 'wl_1', agentKind: 'claude-code', state: 'active', host: 'elitedesk', open },
    ]);
    expect(tickMarks([tick('2026-12-31T23:30:00.000Z')], window, 'Not/AZone')[0]?.leftPct).toBeCloseTo((30.5 / 90) * 100);
  });

  it('clusters ticks that would overlap and lists each session once, newest first', () => {
    const marks = tickMarks([
      tick('2027-01-05T08:00:00.000Z', 'wl_a'), tick('2027-01-05T09:00:00.000Z', 'wl_b'), tick('2027-01-05T10:00:00.000Z', 'wl_a'),
      tick('2027-02-20T10:00:00.000Z', 'wl_c'), tick('2026-10-01T10:00:00.000Z', 'wl_d'), tick('2026-09-01T10:00:00.000Z', 'wl_e'),
    ], window, 'UTC');
    const groups = tickGroups(marks);
    expect(groups.map(({ leftPct, from, to, sessions }) => [leftPct, from, to, sessions.map(({ workLogId, at }) => `${workLogId}@${at.slice(5, 13)}`)])).toEqual([
      [1.5, '2026-09-01', '2026-10-01', ['wl_d@10-01T10', 'wl_e@09-01T10']],
      [(35.5 / 90) * 100, '2027-01-05', '2027-01-05', ['wl_a@01-05T10', 'wl_b@01-05T09']],
      [(81.5 / 90) * 100, '2027-02-20', '2027-02-20', ['wl_c@02-20T10']],
    ]);
    expect(tickGroups(marks, 100)).toHaveLength(1);
    const close = tickMarks([tick('2027-01-05T08:00:00.000Z', 'wl_a'), tick('2027-01-06T08:00:00.000Z', 'wl_b'), tick('2027-01-08T08:00:00.000Z', 'wl_c')], window, 'UTC');
    expect(tickGroups(close).map(({ sessions }) => sessions.map(({ workLogId }) => workLogId))).toEqual([['wl_b', 'wl_a'], ['wl_c']]);
    const edge = tickGroups(tickMarks([tick('2027-02-28T10:00:00.000Z', 'wl_z')], window, 'UTC'));
    expect(edge.map(({ leftPct }) => leftPct)).toEqual([98.5]);
    expect(tickGroups([])).toEqual([]);
    expect(latestSessions([tick('2027-01-01T00:00:00.000Z', 'x'), tick('2027-01-01T00:00:00.000Z', 'y')]).map(({ workLogId }) => workLogId)).toEqual(['x', 'y']);
  });

  it('groups rows pillar → subproject → epics with the unplanned bar, then projects outside the pillars and unassigned epics', () => {
    const roots = buildHierarchy({ projects, overview, portfolio });
    const rows = ganttRows(roots, outsideGroups({ projects, portfolio }), window, portfolio.timezone);
    expect(rows.map((row) => row.key)).toEqual([
      'project:life', 'epic:plan', 'project:home', 'epic:kitchen', 'epic:garden', 'unplanned:home', 'project:van', 'unplanned:van',
      'project:empty', 'project:orphan', 'project:lost', 'group:inbox', 'epic:attic', 'group:old', 'unplanned:old', 'group:none', 'epic:loose',
    ]);
    expect(rows.find((row) => row.key === 'epic:kitchen')).toMatchObject({ depth: 3 });
    expect(ganttRows([], [], window, 'UTC')).toEqual([]);
  });
});

describe('epics outside the pillars', () => {
  it('keeps Inbox and archived project plans in their own groups and the unassigned epics last', () => {
    expect(outsideGroups({ projects, portfolio }).map(({ key, project: owner, epics, unplanned }) => [key, owner?.name ?? null, epics.map(({ id }) => id), unplanned !== null]))
      .toEqual([['group:inbox', 'inbox', ['attic'], false], ['group:old', 'old', [], true], ['group:none', null, ['loose'], false]]);
    expect(outsideGroups({ projects, portfolio: { ...portfolio, unassignedEpics: [] } }).map(({ key }) => key)).toEqual(['group:inbox', 'group:old']);
    expect(outsideGroups({ projects })).toEqual([]);
  });

  it('returns overview epics the portfolio did not draw, or all of them without a portfolio', () => {
    const drawn = { ...overview, epics: [...overview.epics, { id: 'kitchen', ref: 'E-7', name: 'Kitchen', state: 'active' as const, progress: progress(40) }] };
    expect(epicsOutsidePortfolio(drawn, portfolio).map(({ id }) => id)).toEqual(['e1', 'e2', 'e3', 'e4']);
    expect(epicsOutsidePortfolio({ ...overview, epics: [drawn.epics[4]].flatMap((epic) => (epic === undefined ? [] : [epic])) }, portfolio)).toEqual([]);
    expect(epicsOutsidePortfolio(overview, undefined)).toHaveLength(4);
  });
});

describe('attentionRows', () => {
  it('merges a task that is both blocked and waiting for a decision into one row', () => {
    const rows = attentionRows({
      ...overview,
      needsDecision: [
        { id: 't1', ref: 'HOM-1', title: 'Blocked', projectId: 'home', reasons: ['agentQuestion'] },
        { id: 't1', ref: 'HOM-1', title: 'Blocked', projectId: 'home', reasons: ['agentQuestion', 'agentReview'] },
        { id: 't2', ref: 'HOM-2', title: 'Decide', projectId: 'home', reasons: ['agentReview'] },
      ],
      blocked: [...overview.blocked, { id: 't3', ref: 'HOM-3', title: 'Stuck', projectId: 'home', blocked: true, openBlockerCount: 2 }],
    });
    expect(rows).toEqual([
      { id: 't1', ref: 'HOM-1', title: 'Blocked', reasons: ['agentQuestion', 'agentReview'], blocked: true },
      { id: 't2', ref: 'HOM-2', title: 'Decide', reasons: ['agentReview'], blocked: false },
      { id: 't3', ref: 'HOM-3', title: 'Stuck', reasons: [], blocked: true },
    ]);
  });
});

describe('openAction', () => {
  it('links only http and https URLs and copies everything else', () => {
    expect(openAction(open)).toEqual({ kind: 'link', url: 'https://t3.example/thread/1' });
    expect(openAction({ kind: 'url', url: 'http://localhost:1/x' })).toEqual({ kind: 'link', url: 'http://localhost:1/x' });
    expect(openAction({ kind: 'url', url: 'javascript:alert(1)' })).toEqual({ kind: 'copyLink', text: 'javascript:alert(1)' });
    expect(openAction({ kind: 'url', url: 't3code://thread/1' })).toEqual({ kind: 'copyLink', text: 't3code://thread/1' });
    expect(openAction({ kind: 'terminal', agentKind: 'codex', sessionId: 's', host: 'h', cwd: "/tmp/it's", argv: ['codex', 'resume', 's 1'] }))
      .toEqual({ kind: 'copyCommand', text: `cd '/tmp/it'\\''s' && codex resume 's 1'` });
    expect(openAction({ kind: 'terminal', agentKind: 'codex', sessionId: 's', host: 'h', cwd: null, argv: ['codex'] })).toEqual({ kind: 'copyCommand', text: 'codex' });
    expect(openAction({ kind: 'copy', text: 'session-1', label: 'Session id' })).toEqual({ kind: 'copy', text: 'session-1', label: 'Session id' });
  });
});

describe('quarterly milestones', () => {
  it('uses the target before the span end and separates rolling years by date within each quarter', () => {
    const window = defaultWindow('2026-12-15');
    const epics = [
      epic('last', 0, { targetOn: '2027-12-31' }),
      epic('after', 0, { targetOn: '2028-01-01' }),
      epic('first', 0, { targetOn: '2026-12-01' }),
      epic('before', 0, { targetOn: '2026-11-30' }),
      epic('fallback', 0, { targetOn: null }),
    ];
    const rows = ganttRows([], [{ key: 'none', project: null, epics, unplanned: null }], window, 'UTC');
    expect(quarterlyMilestones(rows, window).map((items) => items.map(({ epic: item }) => item.id)))
      .toEqual([['fallback'], [], [], ['first', 'last']]);
  });
});
