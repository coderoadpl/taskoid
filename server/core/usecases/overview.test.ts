import { expect, it, vi } from 'vitest';
import { encodePublicId, type Identity } from '@taskoid/domain';
import type { OverviewRepository } from '../overview-port.js';
import { readOverview } from './overview.js';

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
  tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null,
};

const fixture = () => {
  const read = vi.fn<OverviewRepository['read']>().mockResolvedValue({
    projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
  });
  return { overview: { read }, clock: { nowIso: () => '2026-12-07T12:00:00.000Z' } };
};

it('authorizes project read before requesting a workspace snapshot', async () => {
  const deps = fixture();
  expect(await readOverview({ tenantCreationMode: 'closed', identity: { ...identity, staffRole: null } }, {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await readOverview({ tenantCreationMode: 'closed', identity: { ...identity, scopes: ['tasks:read'] } }, {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(deps.overview.read).not.toHaveBeenCalled();
});

it('passes only the permitted scope and project IDs to the read', async () => {
  const deps = fixture();
  const projectIds = ['018f1234-5678-7000-8000-000000000001'];
  const result = await readOverview({ tenantCreationMode: 'closed', identity: { ...identity, projectAccess: { mode: 'listed', projectIds }, scopes: ['projects:read', 'tasks:read', 'worklogs:read'] } }, {}, deps);
  expect(result.ok).toBe(true);
  if (result.ok) {
    expect(result.value.readable).toEqual({ tasks: true, comments: false, epics: false, workLogs: true });
  }
  expect(deps.overview.read).toHaveBeenCalledWith('workspace', {
    projectIds, filterProjectId: null, includeSensitive: false, withUnrouted: false, withTasks: true, withComments: false, withEpics: false, withWorkLogs: true, unroutedLimit: 50,
  });
});

it('narrows overview by projectId, validates the query, and never widens listed token access', async () => {
  const deps = fixture();
  const allowedUuid = '018f1234-5678-7000-8000-000000000001';
  const deniedUuid = '018f1234-5678-7000-8000-000000000002';
  const allowedId = encodePublicId('prj', allowedUuid);
  const deniedId = encodePublicId('prj', deniedUuid);

  expect(await readOverview({ tenantCreationMode: 'closed', identity }, { projectId: 'bad-id' }, deps))
    .toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(await readOverview({ tenantCreationMode: 'closed', identity }, { unknown: '1' }, deps))
    .toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(deps.overview.read).not.toHaveBeenCalled();

  const listedCtx = {
    tenantCreationMode: 'closed' as const,
    identity: { ...identity, projectAccess: { mode: 'listed' as const, projectIds: [allowedUuid] }, scopes: ['projects:read', 'tasks:read'] },
  };
  expect(await readOverview(listedCtx, { projectId: deniedId }, deps)).toEqual({
    ok: true, value: {
      projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
      readable: { tasks: true, comments: false, epics: false, workLogs: false },
    },
  });
  expect(deps.overview.read).not.toHaveBeenCalled();

  const okResult = await readOverview(listedCtx, { projectId: allowedId }, deps);
  expect(okResult.ok).toBe(true);
  expect(deps.overview.read).toHaveBeenCalledWith('workspace', {
    projectIds: [allowedUuid], filterProjectId: allowedUuid, includeSensitive: false, withUnrouted: false,
    withTasks: true, withComments: false, withEpics: false, withWorkLogs: false, unroutedLimit: 50,
  });
});

it('lets only a full-workspace token with sensitive:read see unrouted WorkLogs', async () => {
  const deps = fixture();
  await readOverview({ tenantCreationMode: 'closed', identity: { ...identity, scopes: ['projects:read', 'worklogs:read'] } }, {}, deps);
  await readOverview({ tenantCreationMode: 'closed', identity: { ...identity, scopes: ['projects:read', 'worklogs:read', 'sensitive:read'] } }, {}, deps);
  expect(deps.overview.read.mock.calls.map(([, access]) => [access.includeSensitive, access.withUnrouted])).toEqual([[false, false], [true, true]]);
});

it('calculates epic progress without counting subtasks or cancelled roots', async () => {
  const deps = fixture();
  deps.overview.read.mockResolvedValueOnce({ projects: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [], epics: [{
    id: 'epc_0199wkscz2e008000000000000', ref: 'E-1', name: 'First epic', state: 'active',
    buckets: [
      { root: true, statusCategory: 'completed', count: 1, pointsScheme: true, estimate: 5, unestimated: 0 },
      { root: true, statusCategory: 'started', count: 1, pointsScheme: true, estimate: 3, unestimated: 0 },
      { root: true, statusCategory: 'cancelled', count: 1, pointsScheme: true, estimate: 2, unestimated: 0 },
      { root: false, statusCategory: 'started', count: 1, pointsScheme: true, estimate: 8, unestimated: 0 },
    ],
  }] });
  expect(await readOverview({ tenantCreationMode: 'closed', identity }, {}, deps)).toMatchObject({ ok: true, value: { epics: [{ progress: {
    total: 3, started: 1, completed: 1, cancelled: 1, percent: 50, points: { total: 8, completed: 5 },
  } }] } });
});

it('derives the display state of unrouted work logs from the clock', async () => {
  const deps = fixture();
  const log = {
    agentKind: 'claude-code' as const, host: 'mac', title: 'Shared cwd session', repoRoot: '/repo', cwd: '/repo/app', repositoryUrl: null,
    open: { kind: 'copy' as const, text: 'claude --resume s-1', label: 'Resume' },
  };
  deps.overview.read.mockResolvedValueOnce({ projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [
    { ...log, id: 'wl_0199wkscz2e008000000000001', state: 'active', lastActivityAt: '2026-12-07T11:00:00.000Z' },
    { ...log, id: 'wl_0199wkscz2e008000000000002', state: 'active', lastActivityAt: '2026-12-05T11:00:00.000Z' },
    { ...log, id: 'wl_0199wkscz2e008000000000003', state: 'ended', lastActivityAt: '2026-12-01T11:00:00.000Z' },
  ] });
  const result = await readOverview({ tenantCreationMode: 'closed', identity }, {}, deps);
  expect(result.ok && result.value.unroutedWorkLogs.map(({ state, displayState }) => [state, displayState])).toEqual([
    ['active', 'active'], ['active', 'stalled'], ['ended', 'ended'],
  ]);
});
