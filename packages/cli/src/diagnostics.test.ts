import { createApiClient } from '@taskoid/client';
import { toProblem, workLogToWire } from '@taskoid/contract';
import { appError, encodePublicId, type ErrorCode, type WorkLog } from '@taskoid/domain';
import { describe, expect, it } from 'vitest';

import { collectStatus, doctorLines, doctorResult, runDoctor, statusLines, type DoctorInput, type StatusInput, type StatusReport } from './diagnostics.js';
import type { RepoResolution } from './repo-config.js';

const ORIGIN = 'http://taskoid.test';
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const workspaceWire = { id: encodePublicId('wsp', uuid(1)), slug: 'acme', name: 'Acme', timezone: 'UTC', weekStart: 1, locale: 'en' };
const me = {
  user: { id: 'user-1' }, email: 'owner@taskoid.test', name: 'Owner', emailVerified: true,
  actor: { id: encodePublicId('act', uuid(2)), kind: 'human', displayName: 'Owner' }, workspace: workspaceWire,
  inboxProjectId: encodePublicId('prj', uuid(3)), scopes: [],
};

const baseLog: WorkLog = {
  id: uuid(10), tenantId: 'acme', projectId: null, actorId: null, tokenId: null, installationId: null, agentKind: 'codex', provider: null,
  nativeSessionId: 's-1', nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
  t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'mbp', cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null,
  commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
  state: 'active', evidenceLevel: 'client-reported', startedAt: '2026-12-07T09:00:00.000Z', lastActivityAt: '2026-12-07T10:00:00.000Z',
  endedAt: null, localSequence: 0, version: 1,
};
const wire = (n: number, patch: Partial<WorkLog>) => workLogToWire({ ...baseLog, id: uuid(n), ...patch });
const event = (n: number, receivedAt: string) => ({
  sourceEventId: `evt-${String(n)}`, eventName: 'heartbeat', occurredAt: '2026-12-07T09:00:00.000Z', receivedAt, data: {},
});

const unmapped: RepoResolution = { status: 'unmapped', configPath: null, cwd: '/tmp/x', repoRoot: null, mainRepoRoot: null, linkedWorktree: false };
const mapped: RepoResolution = {
  status: 'project', configPath: '/repo/.taskoid.json', cwd: '/repo', repoRoot: '/repo', mainRepoRoot: '/repo', linkedWorktree: false,
  origin: ORIGIN, workspaceId: 'acme', projectId: 'prj_x', displayName: null, defaultLabelIds: [],
};
const shared: RepoResolution = {
  status: 'shared', configPath: '/repo/.taskoid.json', cwd: '/repo', repoRoot: '/repo', mainRepoRoot: '/repo', linkedWorktree: false,
  origin: ORIGIN, workspaceId: 'acme', candidates: [],
};

type Reply = Response | 'hang' | 'refuse' | ((path: string) => Response);
type RouteKey = 'live' | 'health' | 'ready' | 'me' | 'worklogs' | 'worklog';
type Routes = Partial<Record<RouteKey, Reply>>;

const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
const problem = (code: ErrorCode, message: string, status: number) => new Response(
  JSON.stringify(toProblem(appError(code, message), { instance: '/x', requestId: 'req-1' })),
  { status, headers: { 'content-type': 'application/problem+json' } },
);
const html = (status: number) => new Response('<html>denied</html>', { status, headers: { 'content-type': 'text/html' } });
const attestation = { version: '0.9.0', sha: 'abc' };
const migrations = (state: string, applied = 31, expected = 31) => ({ state, applied, expected });
const healthy = {
  live: json({ status: 'ok', ...attestation }),
  health: json({ status: 'ok', database: 'up', ...attestation, migrations: migrations('current') }),
  ready: json({ status: 'ok', database: 'up', ...attestation, migrations: migrations('current') }),
};
const page = (items: unknown[], nextCursor: string | null = null) => json({ items, nextCursor });
const detail = (log: ReturnType<typeof wire>, events: unknown[] = [], latestEventReceivedAt: string | null = null) =>
  json({ ...log, tasks: [], events, latestEventReceivedAt });

const routeKey = (path: string): RouteKey => {
  if (path.startsWith('/api/health/live')) return 'live';
  if (path.startsWith('/api/health/ready')) return 'ready';
  if (path.startsWith('/api/health')) return 'health';
  if (path.startsWith('/api/v1/me')) return 'me';
  return path.startsWith('/api/v1/worklogs/') ? 'worklog' : 'worklogs';
};

const fakeApi = (routes: Routes) => {
  const requests: string[] = [];
  const api = createApiClient({
    baseUrl: ORIGIN,
    fetchImpl: async (url, init) => {
      const path = String(url).slice(ORIGIN.length);
      requests.push(path);
      const reply = routes[routeKey(path)] ?? 'refuse';
      if (reply === 'refuse') throw new TypeError('fetch failed');
      if (reply === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }
      return typeof reply === 'function' ? reply(path) : reply.clone();
    },
  });
  return { api, requests };
};

const statusInput = (routes: Routes, patch: Partial<StatusInput> = {}) => {
  const { api, requests } = fakeApi(routes);
  const input: StatusInput = { api, origin: ORIGIN, workspace: 'acme', resolution: unmapped, authMode: 'better-auth', env: {}, host: 'mbp', timeoutMs: 30, ...patch };
  return { requests, input };
};

const doctorInput = (routes: Routes, patch: Partial<DoctorInput> = {}): DoctorInput => ({
  api: fakeApi(routes).api, origin: ORIGIN, workspace: 'acme', resolution: mapped, authMode: 'better-auth', originSource: 'flag', server: false,
  tokenExpiry: { kind: 'not_applicable', reason: 'the server exposes no expiry for this session token' },
  now: new Date('2026-12-07T12:00:00.000Z'), timeoutMs: 30, ...patch,
});

const byId = (checks: readonly { id: string }[]) => Object.fromEntries(checks.map((entry) => [entry.id, entry]));
const worklogRequests = (requests: readonly string[]) => requests.filter((path) => path.startsWith('/api/v1/worklogs?'));

describe('collectStatus', () => {
  it('degrades to an unreachable report with warnings and never throws when the server is down', async () => {
    const { input, requests } = statusInput({});
    const report = await collectStatus(input);
    expect(report).toMatchObject({ serverReachable: false, serverReady: null, database: null, currentWorkLogId: null, workLogSource: null, lastSyncAt: null, origin: ORIGIN });
    expect(report.warnings[0]).toMatch(/^http:\/\/taskoid\.test is not reachable: Network error/u);
    expect(requests.some((path) => path.includes('worklogs'))).toBe(false);
  });

  it('reports a liveness timeout without hanging past the probe budget', async () => {
    const { input } = statusInput({ live: 'hang', health: 'hang', ready: 'hang' });
    const started = Date.now();
    const report = await collectStatus(input);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(report.warnings).toEqual([`${ORIGIN} did not answer within 30 ms`]);
  });

  it('keeps the server reachable from liveness while the database probes are slow or down', async () => {
    const slow = statusInput({ live: healthy.live, health: 'hang', ready: 'hang', worklogs: page([]) }, { resolution: mapped });
    const started = Date.now();
    expect(await collectStatus(slow.input)).toMatchObject({
      serverReachable: true, serverReady: false, database: null, warnings: ['The server answers but is not ready: no answer within 30 ms'],
    });
    expect(Date.now() - started).toBeLessThan(1000);
    const down = statusInput({
      live: healthy.live, health: json({ status: 'ok', database: 'down', ...attestation }), ready: problem('unavailable', 'Database is not reachable', 503),
    });
    expect(await collectStatus(down.input)).toMatchObject({
      serverReachable: true, serverReady: false, database: 'down', warnings: ['The server answers but is not ready: Database is not reachable'],
    });
  });

  it('matches the current T3 thread only by t3ThreadId on root WorkLogs and takes the last sync from the server-reported latest receipt', async () => {
    const own = wire(12, { agentKind: 't3-code', t3ThreadId: 'thread-a' });
    const items = [
      wire(11, { agentKind: 'claude-code', nativeThreadId: 'thread-a' }),
      own,
      wire(13, { agentKind: 'claude-code', t3ThreadId: 'thread-a', agentId: 'sub-1', parentWorkLogId: encodePublicId('wl', uuid(12)) }),
    ];
    const events = [event(1, '2026-12-07T11:00:00.000Z'), event(2, '2026-12-07T11:30:00Z'), event(3, '2026-12-07T10:00:00.000Z')];
    const routes = { ...healthy, worklogs: page(items), worklog: detail(own, events, '2026-12-07T11:45:00.000Z') };
    const { input, requests } = statusInput(routes, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    expect(await collectStatus(input)).toMatchObject({
      currentWorkLogId: own.id, workLogSource: 't3', serverReachable: true, serverReady: true, database: 'up', lastSyncAt: '2026-12-07T11:45:00.000Z', warnings: [],
    });
    expect(worklogRequests(requests)).toEqual(['/api/v1/worklogs?limit=200']);
    expect(requests).toContain(`/api/v1/worklogs/${own.id}`);
    const nativeOnly = statusInput({ ...healthy, worklogs: page(items) }, { env: { T3CODE_THREAD_ID: 'thread-b' } });
    expect((await collectStatus(nativeOnly.input)).currentWorkLogId).toBeNull();
  });

  it('narrows the T3 match by the environment id and returns null when the match is ambiguous', async () => {
    const items = [
      wire(14, { agentKind: 't3-code', t3ThreadId: 'thread-a', t3EnvironmentId: 'env-1' }),
      wire(15, { agentKind: 'claude-code', t3ThreadId: 'thread-a', t3EnvironmentId: 'env-2' }),
    ];
    const routes = { ...healthy, worklogs: page(items), worklog: detail(wire(15, {})) };
    const exact = statusInput(routes, { env: { T3CODE_THREAD_ID: 'thread-a', T3CODE_ENVIRONMENT_ID: 'env-2' } });
    expect(await collectStatus(exact.input)).toMatchObject({ currentWorkLogId: encodePublicId('wl', uuid(15)), workLogSource: 't3', lastSyncAt: null });
    const ambiguous = statusInput(routes, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    expect(await collectStatus(ambiguous.input)).toMatchObject({
      currentWorkLogId: null, workLogSource: null, lastSyncAt: null, warnings: ['Several WorkLogs match the current T3 thread; none was picked'],
    });
  });

  it('pages past the first 200 WorkLogs to find the match', async () => {
    const filler = Array.from({ length: 200 }, (_, index) => wire(100 + index, { t3ThreadId: 'other' }));
    const target = wire(400, { agentKind: 't3-code', t3ThreadId: 'thread-a' });
    const worklogs = (path: string) => (path.includes('cursor=c2') ? page([target]) : page(filler, 'c2'));
    const { input, requests } = statusInput({ ...healthy, worklogs, worklog: detail(target) }, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    expect((await collectStatus(input)).currentWorkLogId).toBe(target.id);
    expect(worklogRequests(requests)).toEqual(['/api/v1/worklogs?limit=200', '/api/v1/worklogs?limit=200&cursor=c2']);
  });

  it('stops paging once two matches prove ambiguity and gives up without a match after the page cap', async () => {
    const twice = (path: string) => page([wire(path.includes('cursor') ? 21 : 20, { t3ThreadId: 'thread-a' })], 'next');
    const ambiguous = statusInput({ ...healthy, worklogs: twice }, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    expect((await collectStatus(ambiguous.input)).currentWorkLogId).toBeNull();
    expect(worklogRequests(ambiguous.requests)).toHaveLength(2);
    const endless = statusInput({ ...healthy, worklogs: page([wire(22, { t3ThreadId: 'other' })], 'next') }, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    expect((await collectStatus(endless.input)).warnings).toEqual(['No unique WorkLog for the current T3 thread within the newest 2000 WorkLogs']);
    expect(worklogRequests(endless.requests)).toHaveLength(10);
  });

  it('matches an Antigravity conversation only against antigravity root WorkLogs', async () => {
    const target = wire(15, { agentKind: 'antigravity', nativeSessionId: 'conv-1' });
    const items = [wire(14, { agentKind: 'codex', nativeSessionId: 'conv-1' }), target, wire(16, { agentKind: 'antigravity', nativeSessionId: 'conv-1', agentId: 'sub' })];
    const { input, requests } = statusInput({ ...healthy, worklogs: page(items), worklog: detail(target) }, { env: { ANTIGRAVITY_CONVERSATION_ID: 'conv-1' } });
    expect(await collectStatus(input)).toMatchObject({ currentWorkLogId: target.id, workLogSource: 'antigravity' });
    expect(requests).toContain('/api/v1/worklogs?limit=200&agentKind=antigravity');
  });

  it('warns without echoing the session id when no WorkLog matches', async () => {
    const { input } = statusInput({ ...healthy, worklogs: page([wire(16, {})]) }, { env: { T3CODE_THREAD_ID: 'thread-z' } });
    const report = await collectStatus(input);
    expect(report).toMatchObject({ currentWorkLogId: null, workLogSource: null, warnings: ['No WorkLog found for the current T3 thread'] });
    expect(report.warnings.join(' ')).not.toContain('thread-z');
    const antigravity = statusInput({ ...healthy, worklogs: page([]) }, { env: { ANTIGRAVITY_CONVERSATION_ID: 'conv-secret' } });
    expect((await collectStatus(antigravity.input)).warnings).toEqual(['No WorkLog found for the current Antigravity conversation']);
  });

  it('ignores an invalid session id with a warning and falls back to this host and repository', async () => {
    const target = wire(17, { host: 'mbp', repoRoot: '/repo' });
    const { input } = statusInput({ ...healthy, worklogs: page([target]), worklog: detail(target) }, { env: { T3CODE_THREAD_ID: 'a/b' }, resolution: mapped });
    const report = await collectStatus(input);
    expect(report.workLogSource).toBe('host-repository');
    expect(report.warnings[0]).toMatch(/^Session id ignored: T3CODE_THREAD_ID/u);
  });

  it('without a session id picks only a unique active root WorkLog of this host and repository', async () => {
    const target = wire(22, { host: 'mbp', repoRoot: '/repo' });
    const items = [
      wire(20, { host: 'other', repoRoot: '/repo' }),
      wire(21, { host: 'mbp', repoRoot: '/elsewhere' }),
      target,
      wire(23, { host: 'mbp', repoRoot: '/repo', state: 'ended', endedAt: '2026-12-07T11:58:00.000Z' }),
      wire(24, { host: 'mbp', repoRoot: '/repo', agentId: 'sub', parentWorkLogId: target.id }),
    ];
    const routes = { ...healthy, worklogs: page(items), worklog: detail(target, [event(1, '2026-12-07T11:00:00.000Z')], '2026-12-07T11:00:00.000Z') };
    const { input, requests } = statusInput(routes, { resolution: mapped });
    expect(await collectStatus(input)).toMatchObject({ currentWorkLogId: target.id, workLogSource: 'host-repository', lastSyncAt: '2026-12-07T11:00:00.000Z' });
    expect(requests).toContain('/api/v1/worklogs?limit=200&state=active');
    const worktree = statusInput(routes, { resolution: { ...mapped, repoRoot: '/wt', mainRepoRoot: '/repo', linkedWorktree: true } });
    expect((await collectStatus(worktree.input)).currentWorkLogId).toBe(target.id);
    const twin = statusInput({ ...routes, worklogs: page([target, wire(25, { host: 'mbp', repoRoot: '/repo' })]) }, { resolution: mapped });
    expect(await collectStatus(twin.input)).toMatchObject({ currentWorkLogId: null, warnings: ['Several WorkLogs match this host and repository; none was picked'] });
    const unknownRepo = statusInput(routes, { resolution: unmapped });
    expect(await collectStatus(unknownRepo.input)).toMatchObject({ currentWorkLogId: null, warnings: [] });
    expect(worklogRequests(unknownRepo.requests)).toEqual([]);
    const noHost = statusInput(routes, { resolution: mapped, host: undefined });
    expect((await collectStatus(noHost.input)).currentWorkLogId).toBeNull();
  });

  it('reports a missing last sync when the WorkLog detail cannot be read', async () => {
    const target = wire(26, { t3ThreadId: 'thread-a' });
    const { input } = statusInput({ ...healthy, worklogs: page([target]), worklog: problem('not_found', 'Gone', 404) }, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    expect(await collectStatus(input)).toMatchObject({
      currentWorkLogId: target.id, lastSyncAt: null,
      warnings: ['The last sync time could not be read: the server answered with an error (HTTP 404); rerun with --json and report the problem'],
    });
  });

  it('takes the last sync from latestEventReceivedAt even when the newest-received event is outside the returned events', async () => {
    const target = wire(28, { t3ThreadId: 'thread-a' });
    const olderPage = [event(1, '2026-12-07T09:00:00.000Z'), event(2, '2026-12-07T09:30:00.000Z')];
    const { input } = statusInput({ ...healthy, worklogs: page([target]), worklog: detail(target, olderPage, '2026-12-07T11:59:00.000Z') }, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    expect(await collectStatus(input)).toMatchObject({ currentWorkLogId: target.id, lastSyncAt: '2026-12-07T11:59:00.000Z', warnings: [] });
  });

  it.each([
    ['a dropped connection', 'refuse', 'the connection dropped'],
    ['a non-JSON gateway answer', html(502), 'the server is unavailable (HTTP 502)'],
    ['a plain-JSON gateway answer', new Response(JSON.stringify({ message: 'upstream down' }), { status: 503, headers: { 'content-type': 'application/json' } }), 'the server is unavailable (HTTP 503)'],
  ] as const)('never echoes the WorkLog id or path in the last sync warning after %s', async (_label, reply, reason) => {
    const target = wire(27, { t3ThreadId: 'thread-a' });
    const { input } = statusInput({ ...healthy, worklogs: page([target]), worklog: reply }, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    const report = await collectStatus(input);
    expect(report).toMatchObject({ currentWorkLogId: target.id, lastSyncAt: null });
    expect(report.warnings).toEqual([expect.stringContaining(`The last sync time could not be read: ${reason}`)]);
    expect(report.warnings.join(' ')).not.toMatch(/wl_|\/api\/v1\/worklogs\//u);
  });

  it('tailors an unauthorized WorkLog read to the auth mode, including a non-JSON 401', async () => {
    const env = { T3CODE_THREAD_ID: 'thread-a' };
    const betterAuth = statusInput({ ...healthy, worklogs: problem('unauthorized', 'Sign in', 401) }, { env });
    expect((await collectStatus(betterAuth.input)).warnings).toEqual(['Not authorized to read WorkLogs: sign in with `taskoid login`']);
    const tailscale = statusInput({ ...healthy, worklogs: html(401) }, { env, authMode: 'tailscale-single-owner' });
    expect((await collectStatus(tailscale.input)).warnings).toEqual([expect.stringMatching(/^Not authorized to read WorkLogs: reach the server through Tailscale Serve/u)]);
    const forbidden = statusInput({ ...healthy, worklogs: problem('forbidden', 'No access', 403) }, { env });
    expect((await collectStatus(forbidden.input)).warnings).toEqual(['WorkLogs could not be read: No access']);
  });

  it('flags route mismatches for project and shared mappings and keeps declined, invalid and unmapped distinct', async () => {
    const offline = async (resolution: RepoResolution, workspace: string | null = 'acme') => (await collectStatus(statusInput({}, { resolution, workspace }).input)).warnings.slice(1);
    expect(await offline({ ...mapped, origin: 'https://other.test', workspaceId: 'globex' })).toEqual([
      `/repo/.taskoid.json routes to https://other.test, but this CLI talks to ${ORIGIN}`,
      '/repo/.taskoid.json routes to workspace globex, but the CLI uses acme',
    ]);
    expect(await offline({ ...mapped, origin: null, workspaceId: 'globex' }, null)).toEqual([]);
    expect(await offline({ ...shared, origin: 'https://other.test', workspaceId: 'globex' })).toEqual([
      `/repo/.taskoid.json routes to https://other.test, but this CLI talks to ${ORIGIN}`,
      '/repo/.taskoid.json routes to workspace globex, but the CLI uses acme',
      '/repo/.taskoid.json lists 0 candidate projects; pick one per WorkLog',
    ]);
    expect(await offline(shared)).toEqual(['/repo/.taskoid.json lists 0 candidate projects; pick one per WorkLog']);
    expect(await offline({ ...unmapped, repoRoot: '/wt', mainRepoRoot: '/main' })).toEqual(['/main is not mapped to a Taskoid project']);
    expect(await offline({ ...unmapped, status: 'invalid', reason: 'config', configPath: '/repo/.taskoid.json', issues: ['bad'] })).toEqual(['/repo/.taskoid.json is invalid: bad']);
    expect(await offline({ ...unmapped, status: 'declined', configPath: '/repo/.taskoid.json', askedAt: '2026-12-01' })).toEqual([]);
  });

  it('renders human lines for every state', () => {
    const report: StatusReport = {
      currentWorkLogId: 'wl_1', workLogSource: 't3', serverReachable: true, serverReady: false, database: 'down', origin: ORIGIN, workspace: 'acme', route: mapped, lastSyncAt: null, warnings: ['w'],
    };
    expect(statusLines(report)).toBe(`origin ${ORIGIN} workspace acme\nserver reachable, not ready, database down\nroute project prj_x\nworklog wl_1 (t3)\nlast sync never\nwarning: w`);
    expect(statusLines({ ...report, serverReady: true, database: null })).toContain('server reachable\n');
    expect(statusLines({ ...report, serverReachable: false, serverReady: null, database: null, workspace: null, route: unmapped, currentWorkLogId: null, workLogSource: null, lastSyncAt: 'now', warnings: [] }))
      .toBe(`origin ${ORIGIN}\nserver unreachable\nroute unmapped\nworklog none\nlast sync now`);
  });
});

describe('runDoctor', () => {
  const ids = (report: Awaited<ReturnType<typeof runDoctor>>) => report.checks.map((entry) => `${entry.id}:${entry.status}`);

  it('is healthy with every check passing, reports token expiry as not applicable and exits 0', async () => {
    const report = await runDoctor(doctorInput({ ...healthy, me: json(me) }));
    expect(ids(report)).toEqual(['config:pass', 'repo:pass', 'reachability:pass', 'auth:pass', 'token-expiry:not_applicable']);
    expect(report.healthy).toBe(true);
    expect(doctorResult(report)).toEqual({ ok: true, value: report });
    expect(byId(report.checks)['auth']).toMatchObject({ message: 'signed in as owner@taskoid.test in workspace Acme', httpStatus: null });
    expect(doctorLines(report).split('\n')).toContain('n/a  token-expiry: the server exposes no expiry for this session token');
  });

  it('fails reachability on a disconnect, skips what depends on it and maps to the unavailable exit code', async () => {
    const report = await runDoctor(doctorInput({}, { server: true }));
    expect(ids(report)).toEqual(['config:pass', 'repo:pass', 'reachability:fail', 'readiness:skip', 'migrations:skip', 'auth:skip', 'token-expiry:not_applicable']);
    expect(byId(report.checks)['reachability']).toMatchObject({ code: 'unavailable', httpStatus: null, fix: expect.stringContaining('taskoid origin list') });
    expect(doctorResult(report)).toMatchObject({ ok: false, error: { code: 'unavailable', message: 'doctor: 1 check failed (reachability)', details: report } });
    const tailscale = await runDoctor(doctorInput({}, { authMode: 'tailscale-single-owner' }));
    expect(byId(tailscale.checks)['reachability']).toMatchObject({ fix: expect.stringContaining('tailscale serve status') });
  });

  it('reports a timeout distinctly from a disconnect', async () => {
    const report = await runDoctor(doctorInput({ live: 'hang' }));
    expect(byId(report.checks)['reachability']).toMatchObject({ status: 'fail', message: `${ORIGIN} did not answer within 30 ms` });
  });

  it('keeps reachability on liveness while /api/health is slow', async () => {
    const client = await runDoctor(doctorInput({ live: healthy.live, health: 'hang', me: json(me) }));
    expect(byId(client.checks)['reachability']).toMatchObject({ status: 'warn', message: `${ORIGIN} answers but /api/health did not: no answer within 30 ms` });
    const server = await runDoctor(doctorInput({ live: healthy.live, health: 'hang', ready: 'hang', me: json(me) }, { server: true }));
    expect(ids(server)).toEqual(['config:pass', 'repo:pass', 'reachability:pass', 'readiness:fail', 'migrations:skip', 'auth:pass', 'token-expiry:not_applicable']);
  });

  it.each([
    ['unauthorized', 401, 'not signed in', 'taskoid login'],
    ['auth_required', 401, 'not signed in', 'taskoid login'],
    ['forbidden', 403, 'missing scope', 'ask a workspace owner'],
    ['insufficient_scope', 403, 'missing scope', 'ask a workspace owner'],
    ['unavailable', 503, 'unavailable', 'start the server'],
    ['workspace_not_found', 404, 'failed', 'taskoid tenant list'],
    ['internal', 500, 'failed', 'rerun with --json'],
  ] as const)('classifies a %s sign-in failure with its HTTP status and own fix', async (code, status, label, fix) => {
    const report = await runDoctor(doctorInput({ ...healthy, me: problem(code, 'nope', status) }));
    expect(byId(report.checks)['auth']).toMatchObject({ status: 'fail', code, httpStatus: status, message: `${label}: nope`, fix: expect.stringContaining(fix) });
    expect(doctorResult(report)).toMatchObject({ ok: false, error: { code } });
    expect(doctorLines(report).split('\n')).toContain(`FAIL auth: ${label}: nope (HTTP ${String(status)})`);
  });

  it('keeps the raw HTTP status of a non-JSON auth failure and tailors the fix to Tailscale', async () => {
    const unauthorized = await runDoctor(doctorInput({ ...healthy, me: html(401) }, { authMode: 'tailscale-single-owner' }));
    expect(byId(unauthorized.checks)['auth']).toMatchObject({
      status: 'fail', code: 'unauthorized', httpStatus: 401, message: 'not signed in: Non-JSON response from /api/v1/me (HTTP 401)',
      fix: expect.stringContaining('Tailscale Serve'),
    });
    expect(doctorLines(unauthorized).split('\n')).toContain('FAIL auth: not signed in: Non-JSON response from /api/v1/me (HTTP 401)');
    const forbidden = await runDoctor(doctorInput({ ...healthy, me: html(403) }, { authMode: 'tailscale-single-owner' }));
    expect(byId(forbidden.checks)['auth']).toMatchObject({ code: 'forbidden', httpStatus: 403, fix: expect.stringContaining('taskoid origin list') });
    const gateway = await runDoctor(doctorInput({ ...healthy, me: html(502) }));
    expect(byId(gateway.checks)['auth']).toMatchObject({ code: 'unavailable', httpStatus: 502, message: expect.stringMatching(/^unavailable: /u) });
  });

  it('points at the broker when it, not a sign-in, holds the token', async () => {
    const down = await runDoctor(doctorInput({}, { authMode: 'broker' }));
    expect(byId(down.checks)['reachability']).toMatchObject({ status: 'fail', fix: expect.stringContaining('ztab --json health') });
    for (const code of ['unauthorized', 'forbidden'] as const) {
      const report = await runDoctor(doctorInput({ ...healthy, me: problem(code, 'nope', code === 'forbidden' ? 403 : 401) }, { authMode: 'broker' }));
      expect(byId(report.checks)['auth']).toMatchObject({ status: 'fail', code, fix: expect.stringContaining('owner of the ztab secret') });
    }
  });

  it('classifies a sign-in timeout and a dropped connection with the transport, not an HTTP status', async () => {
    const timedOut = await runDoctor(doctorInput({ ...healthy, me: 'hang' }));
    expect(byId(timedOut.checks)['auth']).toMatchObject({ status: 'fail', code: 'unavailable', httpStatus: null, message: 'timed out: no answer within 30 ms' });
    const dropped = await runDoctor(doctorInput({ ...healthy, me: 'refuse' }));
    expect(byId(dropped.checks)['auth']).toMatchObject({ status: 'fail', code: 'unavailable', httpStatus: null, message: expect.stringMatching(/^disconnected: Network error/u) });
  });

  it('with --server asserts readiness and reads the migration state from /api/health', async () => {
    const ready = await runDoctor(doctorInput({ ...healthy, me: json(me) }, { server: true }));
    expect(ids(ready)).toEqual(['config:pass', 'repo:pass', 'reachability:pass', 'readiness:pass', 'migrations:pass', 'auth:pass', 'token-expiry:not_applicable']);
    expect(byId(ready.checks)['migrations']).toMatchObject({ message: '31 of 31 migrations applied' });
    const down = json({ status: 'ok', database: 'down', ...attestation });
    const unready = await runDoctor(doctorInput({ live: healthy.live, health: down, ready: problem('unavailable', 'Database not ready', 503), me: json(me) }, { server: true }));
    expect(byId(unready.checks)['readiness']).toMatchObject({ status: 'fail', code: 'unavailable', httpStatus: 503, fix: expect.stringContaining('db:migrate') });
    expect(byId(unready.checks)['reachability']).toMatchObject({ status: 'pass', message: `${ORIGIN} answers (database down)` });
    expect(byId(unready.checks)['migrations']).toMatchObject({ status: 'skip', message: 'skipped: the database is down' });
    const client = await runDoctor(doctorInput({ live: healthy.live, health: down, me: json(me) }));
    expect(byId(client.checks)['reachability']).toMatchObject({ status: 'warn', fix: expect.stringContaining('doctor --server') });
    expect(client.healthy).toBe(true);
  });

  it.each([
    [migrations('pending', 29, 31), 'fail', 'pending: 29 of 31 migrations applied'],
    [migrations('ahead', 32, 31), 'warn', 'the database holds migrations this build does not know (32 of 31 migrations applied)'],
    [migrations('unknown', 0, 31), 'skip', 'the server could not read its migration state'],
    [undefined, 'skip', 'the server does not report its migration state'],
  ] as const)('maps the migration state %o to %s', async (state, status, message) => {
    const health = json({ status: 'ok', database: 'up', ...attestation, ...(state === undefined ? {} : { migrations: state }) });
    const report = await runDoctor(doctorInput({ ...healthy, health, me: json(me) }, { server: true }));
    expect(byId(report.checks)['migrations']).toMatchObject({ status, message });
    if (status === 'fail') expect(byId(report.checks)['migrations']).toMatchObject({ code: 'unavailable', fix: expect.stringContaining('back up the database') });
  });

  it.each([
    ['2026-12-31T12:00:00.000Z', 'pass', 'the token expires on 2026-12-31T12:00:00.000Z (24 days)'],
    ['2026-12-21T12:00:00.000Z', 'warn', 'the token expires within 14 days (2026-12-21T12:00:00.000Z)'],
    ['2026-12-14T12:00:00.000Z', 'warn', 'the token expires within 7 days (2026-12-14T12:00:00.000Z)'],
    ['2026-12-08T12:00:00.000Z', 'warn', 'the token expires within 1 day (2026-12-08T12:00:00.000Z)'],
    ['2026-12-07T12:00:00.000Z', 'fail', 'the token expired on 2026-12-07T12:00:00.000Z'],
  ] as const)('warns about a token expiring at %s', async (at, status, message) => {
    const report = await runDoctor(doctorInput({ ...healthy, me: json(me) }, { tokenExpiry: { kind: 'expires', at } }));
    expect(byId(report.checks)['token-expiry']).toMatchObject({ status, message });
    expect(report.healthy).toBe(status !== 'fail');
  });

  it('checks the configuration and the .taskoid.json mapping', async () => {
    const offline = async (patch: Partial<DoctorInput>) => byId((await runDoctor(doctorInput({}, patch))).checks);
    expect((await offline({ workspace: null }))['config']).toMatchObject({ status: 'warn', fix: expect.stringContaining('TASKOID_WORKSPACE') });
    expect((await offline({ resolution: { ...unmapped, status: 'invalid', reason: 'config', configPath: '/repo/.taskoid.json', issues: ['bad'] } }))['repo'])
      .toMatchObject({ status: 'fail', code: 'validation', fix: expect.stringContaining('taskoid repo resolve') });
    expect((await offline({ resolution: { ...unmapped, status: 'invalid', reason: 'git', configPath: '/repo/.git', issues: ['broken'] } }))['repo'])
      .toMatchObject({ status: 'fail', fix: 'repair the git repository metadata' });
    expect((await offline({ resolution: unmapped }))['repo']).toMatchObject({ status: 'skip', message: 'not inside a git repository' });
    expect((await offline({ resolution: { ...unmapped, repoRoot: '/repo', mainRepoRoot: null } }))['repo'])
      .toMatchObject({ status: 'warn', message: '/repo is not mapped to a Taskoid project', fix: expect.stringContaining('migrate todoist-json') });
    expect((await offline({ resolution: { ...mapped, workspaceId: 'globex' } }))['repo']).toMatchObject({ status: 'warn', fix: expect.stringContaining('--workspace') });
    expect((await offline({ resolution: shared }))['repo']).toMatchObject({ status: 'pass', message: 'shared: 0 candidate projects in workspace acme' });
    expect((await offline({ resolution: { ...shared, origin: 'https://other.test' } }))['repo'])
      .toMatchObject({ status: 'warn', message: `/repo/.taskoid.json routes to https://other.test, but this CLI talks to ${ORIGIN}`, fix: expect.stringContaining('--origin') });
    expect((await offline({ resolution: { ...unmapped, status: 'declined', configPath: '/repo/.taskoid.json', askedAt: '2026-12-01' } }))['repo'])
      .toMatchObject({ status: 'pass', message: 'mapping declined on 2026-12-01' });
  });

  it('counts every failure in the error and renders fixes only for checks that did not pass', async () => {
    const report = await runDoctor(doctorInput({}, { resolution: { ...unmapped, status: 'invalid', reason: 'config', configPath: '/c', issues: ['x'] } }));
    expect(doctorResult(report)).toMatchObject({ ok: false, error: { code: 'validation', message: 'doctor: 2 checks failed (repo, reachability)' } });
    const lines = doctorLines(report).split('\n');
    expect(lines[0]).toBe(`ok   config: origin ${ORIGIN} (flag), workspace acme`);
    expect(lines).toContain('FAIL repo: /c is invalid: x');
    expect(lines).toContain('     fix: fix the file against the .taskoid.json schema, then run `taskoid repo resolve`');
    expect(lines).toContain('skip auth: skipped: the server is not reachable');
    expect(lines.filter((line) => line.startsWith('     fix:'))).toHaveLength(2);
  });
});
