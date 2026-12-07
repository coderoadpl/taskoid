import { createApiClient } from '@taskoid/client';
import { toProblem, workLogToWire } from '@taskoid/contract';
import { appError, encodePublicId, type ErrorCode, type WorkLog } from '@taskoid/domain';
import { describe, expect, it } from 'vitest';

import { collectStatus, doctorLines, doctorResult, runDoctor, statusLines, type DoctorInput, type StatusInput } from './diagnostics.js';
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

const unmapped: RepoResolution = { status: 'unmapped', configPath: null, cwd: '/tmp/x', repoRoot: null, mainRepoRoot: null, linkedWorktree: false };
const mapped: RepoResolution = {
  status: 'project', configPath: '/repo/.taskoid.json', cwd: '/repo', repoRoot: '/repo', mainRepoRoot: '/repo', linkedWorktree: false,
  origin: ORIGIN, workspaceId: 'acme', projectId: 'prj_x', displayName: null, defaultLabelIds: [],
};

type Reply = Response | 'hang' | 'refuse';
type Routes = Partial<Record<'health' | 'ready' | 'me' | 'worklogs', Reply>>;

const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
const problem = (code: ErrorCode, message: string, status: number) => new Response(
  JSON.stringify(toProblem(appError(code, message), { instance: '/x', requestId: 'req-1' })),
  { status, headers: { 'content-type': 'application/problem+json' } },
);
const healthy = { health: json({ status: 'ok', database: 'up', version: '0.9.0', sha: 'abc' }), ready: json({ status: 'ok', database: 'up', version: '0.9.0', sha: 'abc' }) };

const fakeApi = (routes: Routes) => {
  const requests: string[] = [];
  const api = createApiClient({
    baseUrl: ORIGIN,
    fetchImpl: async (url, init) => {
      const path = String(url).slice(ORIGIN.length);
      requests.push(path);
      const key = path.startsWith('/api/health/ready') ? 'ready' : path.startsWith('/api/health') ? 'health' : path.startsWith('/api/v1/me') ? 'me' : 'worklogs';
      const reply = routes[key] ?? 'refuse';
      if (reply === 'refuse') throw new TypeError('fetch failed');
      if (reply === 'hang') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }
      return reply.clone();
    },
  });
  return { api, requests };
};

const statusInput = (routes: Routes, patch: Partial<StatusInput> = {}) => {
  const { api, requests } = fakeApi(routes);
  return { requests, input: { api, origin: ORIGIN, workspace: 'acme', resolution: unmapped, env: {}, host: 'mbp', timeoutMs: 30, ...patch } };
};

const doctorInput = (routes: Routes, patch: Partial<DoctorInput> = {}): DoctorInput => ({
  api: fakeApi(routes).api, origin: ORIGIN, workspace: 'acme', resolution: mapped, originSource: 'flag', server: false,
  tokenExpiresAt: null, now: new Date('2026-12-07T12:00:00.000Z'), timeoutMs: 30, ...patch,
});

const byId = (checks: readonly { id: string }[]) => Object.fromEntries(checks.map((entry) => [entry.id, entry]));

describe('collectStatus', () => {
  it('degrades to an unreachable report with warnings and never throws when the server is down', async () => {
    const { input, requests } = statusInput({});
    const report = await collectStatus(input);
    expect(report).toMatchObject({ serverReachable: false, serverReady: null, currentWorkLogId: null, workLogSource: null, lastSyncAt: null, origin: ORIGIN });
    expect(report.warnings[0]).toMatch(/^http:\/\/taskoid\.test is not reachable: Network error/u);
    expect(requests.some((path) => path.includes('work-logs'))).toBe(false);
  });

  it('reports a timeout without hanging past the probe budget', async () => {
    const { input } = statusInput({ health: 'hang', ready: 'hang' });
    const started = Date.now();
    const report = await collectStatus(input);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(report.warnings).toEqual([`${ORIGIN} did not answer within 30 ms`]);
  });

  it('picks the WorkLog of the current T3 thread, newest first, and reports its last activity as the last sync', async () => {
    const items = [
      wire(11, { agentKind: 't3-code', t3ThreadId: 'thread-a', lastActivityAt: '2026-12-07T08:00:00.000Z' }),
      wire(12, { agentKind: 't3-code', t3ThreadId: 'thread-a', lastActivityAt: '2026-12-07T11:00:00.000Z' }),
      wire(13, { agentKind: 'claude-code', nativeThreadId: 'thread-b' }),
    ];
    const { input, requests } = statusInput({ ...healthy, worklogs: json({ items, nextCursor: null }) }, { env: { T3CODE_THREAD_ID: 'thread-a' } });
    const report = await collectStatus(input);
    expect(report).toMatchObject({ currentWorkLogId: encodePublicId('wl', uuid(12)), workLogSource: 't3', serverReachable: true, serverReady: true, lastSyncAt: '2026-12-07T11:00:00.000Z', warnings: [] });
    expect(requests).toContain('/api/v1/worklogs?limit=200');
    const native = statusInput({ ...healthy, worklogs: json({ items, nextCursor: null }) }, { env: { T3CODE_THREAD_ID: 'thread-b' } });
    expect((await collectStatus(native.input)).currentWorkLogId).toBe(encodePublicId('wl', uuid(13)));
  });

  it('matches an Antigravity conversation only against antigravity WorkLogs', async () => {
    const items = [wire(14, { agentKind: 'codex', nativeSessionId: 'conv-1' }), wire(15, { agentKind: 'antigravity', nativeSessionId: 'conv-1' })];
    const { input, requests } = statusInput({ ...healthy, worklogs: json({ items, nextCursor: null }) }, { env: { ANTIGRAVITY_CONVERSATION_ID: 'conv-1' } });
    expect(await collectStatus(input)).toMatchObject({ currentWorkLogId: encodePublicId('wl', uuid(15)), workLogSource: 'antigravity' });
    expect(requests).toContain('/api/v1/worklogs?limit=200&agentKind=antigravity');
  });

  it('warns instead of guessing when the session id matches no WorkLog', async () => {
    const items = [wire(16, { state: 'active' })];
    const { input } = statusInput({ ...healthy, worklogs: json({ items, nextCursor: null }) }, { env: { T3CODE_THREAD_ID: 'thread-z' } });
    expect(await collectStatus(input)).toMatchObject({ currentWorkLogId: null, workLogSource: null, warnings: ['No WorkLog found for T3 thread thread-z'] });
  });

  it('ignores an invalid session id with a warning and falls back to the latest active WorkLog', async () => {
    const items = [wire(17, {})];
    const { input } = statusInput({ ...healthy, worklogs: json({ items, nextCursor: null }) }, { env: { T3CODE_THREAD_ID: 'a/b' } });
    const report = await collectStatus(input);
    expect(report.workLogSource).toBe('latest-active');
    expect(report.warnings[0]).toMatch(/^Session id ignored: T3CODE_THREAD_ID/u);
  });

  it('prefers the latest active WorkLog of this host and repository', async () => {
    const items = [
      wire(20, { host: 'other', lastActivityAt: '2026-12-07T11:59:00.000Z' }),
      wire(21, { host: 'mbp', repoRoot: '/elsewhere', lastActivityAt: '2026-12-07T11:30:00.000Z' }),
      wire(22, { host: 'mbp', repoRoot: '/repo', lastActivityAt: '2026-12-07T10:00:00.000Z' }),
      wire(23, { host: 'mbp', repoRoot: '/repo', state: 'ended', endedAt: '2026-12-07T11:58:00.000Z', lastActivityAt: '2026-12-07T11:58:00.000Z' }),
    ];
    const routes = { ...healthy, worklogs: json({ items, nextCursor: null }) };
    const { input, requests } = statusInput(routes, { resolution: mapped });
    expect((await collectStatus(input)).currentWorkLogId).toBe(encodePublicId('wl', uuid(22)));
    expect(requests).toContain('/api/v1/worklogs?limit=200&state=active');
    expect((await collectStatus(statusInput(routes, { resolution: unmapped }).input)).currentWorkLogId).toBe(encodePublicId('wl', uuid(21)));
    expect((await collectStatus(statusInput(routes, { host: 'nas' }).input)).currentWorkLogId).toBe(encodePublicId('wl', uuid(20)));
  });

  it('reports a reachable but unready server and an unauthorized WorkLog read as warnings', async () => {
    const { input } = statusInput({
      health: healthy.health, ready: problem('unavailable', 'Database not ready', 503), worklogs: problem('unauthorized', 'Sign in', 401),
    });
    expect(await collectStatus(input)).toMatchObject({
      serverReachable: true, serverReady: false, currentWorkLogId: null,
      warnings: ['The server answers but is not ready: Database not ready', 'Not signed in: run `taskoid login` to read WorkLogs'],
    });
    const failed = statusInput({ ...healthy, worklogs: problem('forbidden', 'No access', 403) });
    expect((await collectStatus(failed.input)).warnings).toEqual(['WorkLogs could not be read: No access']);
  });

  it('flags route mismatches, shared directories and unmapped or invalid repositories', async () => {
    const offline = (resolution: RepoResolution, workspace: string | null = 'acme') => collectStatus(statusInput({}, { resolution, workspace }).input);
    expect((await offline({ ...mapped, origin: 'https://other.test', workspaceId: 'globex' })).warnings.slice(1)).toEqual([
      `/repo/.taskoid.json routes to https://other.test, but this CLI talks to ${ORIGIN}`,
      '/repo/.taskoid.json routes to workspace globex, but the CLI uses acme',
    ]);
    expect((await offline({ ...mapped, origin: null, workspaceId: 'globex' }, null)).warnings.slice(1)).toEqual([]);
    expect((await offline({ ...unmapped, repoRoot: '/wt', mainRepoRoot: '/main' })).warnings.slice(1)).toEqual(['/main is not mapped to a Taskoid project']);
    expect((await offline({ ...mapped, status: 'shared', candidates: [] })).warnings.slice(1)).toEqual(['/repo/.taskoid.json lists 0 candidate projects; pick one per WorkLog']);
    expect((await offline({ ...unmapped, status: 'invalid', reason: 'config', configPath: '/repo/.taskoid.json', issues: ['bad'] })).warnings.slice(1))
      .toEqual(['/repo/.taskoid.json is invalid: bad']);
    expect((await offline({ ...unmapped, status: 'declined', configPath: '/repo/.taskoid.json', askedAt: '2026-12-01' })).warnings.slice(1)).toEqual([]);
  });

  it('renders human lines for every state', () => {
    const report = { currentWorkLogId: 'wl_1', workLogSource: 't3' as const, serverReachable: true, serverReady: false, origin: ORIGIN, workspace: 'acme', route: mapped, lastSyncAt: null, warnings: ['w'] };
    expect(statusLines(report)).toBe(`origin ${ORIGIN} workspace acme\nserver reachable, not ready\nroute project prj_x\nworklog wl_1 (t3)\nlast sync never\nwarning: w`);
    expect(statusLines({ ...report, serverReachable: false, serverReady: null, workspace: null, route: unmapped, currentWorkLogId: null, workLogSource: null, lastSyncAt: 'now', warnings: [] }))
      .toBe(`origin ${ORIGIN}\nserver unreachable\nroute unmapped\nworklog none\nlast sync now`);
  });
});

describe('runDoctor', () => {
  const ids = (report: Awaited<ReturnType<typeof runDoctor>>) => report.checks.map((entry) => `${entry.id}:${entry.status}`);

  it('is healthy with every check passing and exits 0', async () => {
    const report = await runDoctor(doctorInput({ ...healthy, me: json(me) }));
    expect(ids(report)).toEqual(['config:pass', 'repo:pass', 'reachability:pass', 'auth:pass', 'token-expiry:skip']);
    expect(report.healthy).toBe(true);
    expect(doctorResult(report)).toEqual({ ok: true, value: report });
    expect(byId(report.checks)['auth']).toMatchObject({ message: 'signed in as owner@taskoid.test in workspace Acme' });
  });

  it('fails reachability on a disconnect, skips what depends on it and maps to the unavailable exit code', async () => {
    const report = await runDoctor(doctorInput({}, { server: true }));
    expect(ids(report)).toEqual(['config:pass', 'repo:pass', 'reachability:fail', 'readiness:skip', 'migrations:skip', 'auth:skip', 'token-expiry:skip']);
    expect(byId(report.checks)['reachability']).toMatchObject({ code: 'unavailable', fix: expect.stringContaining('taskoid origin list') });
    const result = doctorResult(report);
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', message: 'doctor: 1 check failed (reachability)', details: report } });
  });

  it('reports a timeout distinctly from a disconnect', async () => {
    const report = await runDoctor(doctorInput({ health: 'hang' }));
    expect(byId(report.checks)['reachability']).toMatchObject({ status: 'fail', message: `${ORIGIN} did not answer within 30 ms` });
  });

  it.each([
    ['unauthorized', 401, 'not signed in', 'taskoid login'],
    ['auth_required', 401, 'not signed in', 'taskoid login'],
    ['forbidden', 403, 'missing scope', 'ask a workspace owner'],
    ['insufficient_scope', 403, 'missing scope', 'ask a workspace owner'],
    ['unavailable', 503, 'unavailable', 'start the server'],
    ['workspace_not_found', 404, 'failed', 'taskoid tenant list'],
    ['internal', 500, 'failed', 'rerun with --json'],
  ] as const)('classifies a %s sign-in failure with its own fix', async (code, status, label, fix) => {
    const report = await runDoctor(doctorInput({ ...healthy, me: problem(code, 'nope', status) }));
    expect(byId(report.checks)['auth']).toMatchObject({ status: 'fail', code, message: `${label}: nope`, fix: expect.stringContaining(fix) });
    expect(doctorResult(report)).toMatchObject({ ok: false, error: { code } });
  });

  it('classifies a sign-in timeout and a dropped connection', async () => {
    const timedOut = await runDoctor(doctorInput({ ...healthy, me: 'hang' }));
    expect(byId(timedOut.checks)['auth']).toMatchObject({ status: 'fail', code: 'unavailable', message: 'timed out: timed out' });
    const dropped = await runDoctor(doctorInput({ ...healthy, me: 'refuse' }));
    expect(byId(dropped.checks)['auth']).toMatchObject({ status: 'fail', code: 'unavailable', message: expect.stringMatching(/^disconnected: Network error/u) });
  });

  it('with --server asserts readiness and reports the migration state as not exposed', async () => {
    const ready = await runDoctor(doctorInput({ ...healthy, me: json(me) }, { server: true }));
    expect(ids(ready)).toEqual(['config:pass', 'repo:pass', 'reachability:pass', 'readiness:pass', 'migrations:skip', 'auth:pass', 'token-expiry:skip']);
    expect(ready.healthy).toBe(true);
    const down = { status: 'ok', database: 'down', version: '0.9.0', sha: 'abc' };
    const unready = await runDoctor(doctorInput({ health: json(down), ready: problem('unavailable', 'Database not ready', 503), me: json(me) }, { server: true }));
    expect(byId(unready.checks)['readiness']).toMatchObject({ status: 'fail', code: 'unavailable', fix: expect.stringContaining('db:migrate') });
    expect(byId(unready.checks)['reachability']).toMatchObject({ status: 'pass', message: `${ORIGIN} answers (database down)` });
    const client = await runDoctor(doctorInput({ health: json(down), me: json(me) }));
    expect(byId(client.checks)['reachability']).toMatchObject({ status: 'warn', fix: expect.stringContaining('doctor --server') });
    expect(client.healthy).toBe(true);
  });

  it.each([
    ['2026-12-31T12:00:00.000Z', 'pass', 'the token expires on 2026-12-31T12:00:00.000Z (24 days)'],
    ['2026-12-21T12:00:00.000Z', 'warn', 'the token expires within 14 days (2026-12-21T12:00:00.000Z)'],
    ['2026-12-14T12:00:00.000Z', 'warn', 'the token expires within 7 days (2026-12-14T12:00:00.000Z)'],
    ['2026-12-08T12:00:00.000Z', 'warn', 'the token expires within 1 day (2026-12-08T12:00:00.000Z)'],
    ['2026-12-07T12:00:00.000Z', 'fail', 'the token expired on 2026-12-07T12:00:00.000Z'],
  ] as const)('warns about a token expiring at %s', async (tokenExpiresAt, status, message) => {
    const report = await runDoctor(doctorInput({ ...healthy, me: json(me) }, { tokenExpiresAt }));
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
    expect((await offline({ resolution: { ...mapped, status: 'shared', candidates: [] } }))['repo']).toMatchObject({ status: 'pass', message: 'shared: 0 candidate projects' });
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
