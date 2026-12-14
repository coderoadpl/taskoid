import { projectListItemToWire, type Overview, type Portfolio } from '@taskoid/contract';
import { encodePublicId, projectSchema } from '@taskoid/domain';

const uuid = (n: number) => `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`;

export const LIFE = uuid(1);
export const GARDEN = uuid(2);
const INBOX = uuid(3);

const publicId = (prefix: 'prj' | 'epc' | 'tsk', raw: string) => {
  const id = encodePublicId(prefix, raw);
  if (id === null) throw new Error(`bad fixture id ${raw}`);
  return id;
};

export const prj = (raw: string) => publicId('prj', raw);
const epc = (n: number) => publicId('epc', uuid(100 + n));
const tsk = (n: number) => publicId('tsk', uuid(200 + n));

const project = (id: string, key: string, name: string, color: string, parentId: string | null = null, isInbox = false) => projectListItemToWire({
  ...projectSchema.parse({
    tenantId: 't1', id, parentId, key, name, color, description: '', icon: null, sensitivity: 'normal', estimateScheme: 'count', isInbox, version: 1,
    archivedAt: null, deletedAt: null, createdAt: '2026-11-24T00:00:00.000Z', updatedAt: '2026-11-24T00:00:00.000Z',
  }),
  openTaskCount: 0,
});

export const PROJECTS = [project(INBOX, 'INB', 'Inbox', 'gray', null, true), project(LIFE, 'LIF', 'Life', 'green'), project(GARDEN, 'GAR', 'Garden', 'teal', LIFE)];
export const ONLY_INBOX = [PROJECTS[0]];

const progress = (completed: number, total: number) => ({
  total, notStarted: total - completed - 1, started: 1, completed, cancelled: 0, percent: Math.round((completed / total) * 100), points: null,
});

export const THREAD_URL = 'https://t3.example.test/thread/1';

const tick = (at: string, url: string) => ({
  workLogId: 'wl_01kc000000e008000000000001', at, agentKind: 'claude-code' as const, state: 'active' as const,
  nativeSessionId: 'session-1', nativeThreadId: null, t3EnvironmentId: null, t3ThreadId: null, host: 'elitedesk', open: { kind: 'url' as const, url },
});

const epicBar = (n: number, name: string, patch: Partial<Portfolio['unassignedEpics'][number]> = {}): Portfolio['unassignedEpics'][number] => ({
  id: epc(n), ref: `E-${String(n)}`, name, color: 'violet', state: 'active', targetOn: null, otherProjectIds: [],
  span: { start: '2027-01-01', end: '2027-04-30', startSource: 'startOn', endSource: 'targetOn' },
  blocked: false, percent: 40, progress: progress(2, 5), ticks: [],
  ...patch,
});

export const PORTFOLIO: Portfolio = {
  today: '2026-12-14',
  timezone: 'Europe/Warsaw',
  projects: [{
    id: prj(GARDEN), key: 'GAR', name: 'Garden', color: 'teal', lastActivityAt: '2026-12-13T10:00:00.000Z',
    epics: [epicBar(1, 'Launch garden', {
      targetOn: '2027-04-30', blocked: true,
      span: { start: '2027-01-01', end: '2027-04-30', startSource: 'startOn', endSource: 'projected' },
      ticks: [tick('2027-01-05T10:00:00.000Z', THREAD_URL), tick('2027-01-06T10:00:00.000Z', 'vscode://thread/1')],
    })],
    unplanned: null,
  }],
  unassignedEpics: [epicBar(2, 'Write memoir')],
};

export const OVERVIEW: Overview = {
  projects: [
    { id: prj(LIFE), key: 'LIF', name: 'Life', color: 'green', openCount: 2, startedCount: 1, nextDueOn: null, lastActivityAt: '2026-12-13T10:00:00.000Z' },
    { id: prj(GARDEN), key: 'GAR', name: 'Garden', color: 'teal', openCount: 3, startedCount: 0, nextDueOn: '2027-01-10', lastActivityAt: '2026-12-12T10:00:00.000Z' },
  ],
  epics: [
    { id: epc(1), ref: 'E-1', name: 'Launch garden', state: 'active', progress: progress(2, 5) },
    { id: epc(2), ref: 'E-2', name: 'Write memoir', state: 'planned', progress: progress(2, 5) },
  ],
  blocked: [{ id: tsk(2), ref: 'LIF-2', title: 'Fix the fence', projectId: prj(LIFE), blocked: true, openBlockerCount: 1 }],
  needsDecision: [{ id: tsk(3), ref: 'LIF-3', title: 'Pick a paint colour', projectId: prj(LIFE), reasons: ['agentQuestion'] }],
  activeWorkLogs: [{
    id: 'wl_01kc000000e008000000000001', agentKind: 'claude-code', projectId: prj(LIFE), taskIds: [tsk(2)], host: 'elitedesk',
    lastActivityAt: '2026-12-13T10:00:00.000Z', open: { kind: 'url', url: THREAD_URL },
  }],
  unroutedWorkLogs: [{
    id: 'wl_01kc000000e008000000000001', agentKind: 'claude-code', state: 'active', displayState: 'active', host: 'elitedesk', title: 'Fence',
    repoRoot: null, cwd: null, repositoryUrl: null, lastActivityAt: '2026-12-13T10:00:00.000Z', open: { kind: 'url', url: THREAD_URL },
  }, {
    id: 'wl_01kc000000e008000000000002', agentKind: 'codex', state: 'waiting', displayState: 'waiting', host: 'mac-pro', title: 'Loose ends',
    repoRoot: null, cwd: null, repositoryUrl: null, lastActivityAt: '2026-12-13T09:00:00.000Z', open: { kind: 'url', url: 'vscode://thread/2' },
  }],
};

export const EMPTY_OVERVIEW: Overview = { projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [] };
export const EMPTY_PORTFOLIO: Portfolio = { today: '2026-12-14', timezone: 'UTC', projects: [], unassignedEpics: [] };
