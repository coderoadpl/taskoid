import type { ApiClient } from '@taskoid/client';
import type { WorkLogWire } from '@taskoid/contract';
import { appError, captureAntigravitySession, captureT3Thread, err, ok, type AppError, type ErrorCode, type Result } from '@taskoid/domain';

import type { RepoResolution } from './repo-config.js';

const PROBE_TIMEOUT_MS = 2000;
const WORKLOG_SCAN_LIMIT = 200;
const DAY_MS = 86_400_000;
const TOKEN_EXPIRY_WARNING_DAYS = [1, 7, 14] as const;

type Env = Readonly<Record<string, string | undefined>>;

type ProbeFailureKind = 'timeout' | 'disconnect' | 'unauthorized' | 'forbidden' | 'unavailable' | 'error';
interface ProbeFailure { kind: ProbeFailureKind; code: ErrorCode; message: string }

const classify = (error: AppError, aborted: boolean): ProbeFailure => {
  if (aborted) return { kind: 'timeout', code: 'unavailable', message: 'timed out' };
  if (error.code === 'internal' && error.message.startsWith('Network error')) return { kind: 'disconnect', code: 'unavailable', message: error.message };
  if (error.code === 'unauthorized' || error.code === 'auth_required') return { kind: 'unauthorized', code: error.code, message: error.message };
  if (error.code === 'forbidden' || error.code === 'insufficient_scope') return { kind: 'forbidden', code: error.code, message: error.message };
  if (error.code === 'unavailable') return { kind: 'unavailable', code: error.code, message: error.message };
  return { kind: 'error', code: error.code, message: error.message };
};

const probe = async <T>(call: (signal: AbortSignal) => Promise<Result<T, AppError>>, timeoutMs: number): Promise<Result<T, ProbeFailure>> => {
  const signal = AbortSignal.timeout(timeoutMs);
  const result = await call(signal);
  return result.ok ? result : err(classify(result.error, signal.aborted));
};

const unreachableMessage = (failure: ProbeFailure, origin: string, timeoutMs: number): string =>
  failure.kind === 'timeout' ? `${origin} did not answer within ${String(timeoutMs)} ms` : `${origin} is not reachable: ${failure.message}`;

type SessionKey = { source: 't3' | 'antigravity'; id: string };

const sessionKey = (env: Env): Result<SessionKey | null, AppError> => {
  const t3 = captureT3Thread(env);
  if (!t3.ok) return t3;
  if (t3.value !== null) return ok({ source: 't3', id: t3.value.t3ThreadId });
  if ((env['ANTIGRAVITY_CONVERSATION_ID'] ?? '').trim() === '') return ok(null);
  const antigravity = captureAntigravitySession({}, env);
  return antigravity.ok ? ok({ source: 'antigravity', id: antigravity.value.nativeSessionId }) : antigravity;
};

const newestFirst = (a: WorkLogWire, b: WorkLogWire) => b.lastActivityAt.localeCompare(a.lastActivityAt, 'en');

const latestActive = (logs: readonly WorkLogWire[], host: string | undefined, repoRoot: string | null): WorkLogWire | undefined => {
  const active = logs.filter((log) => log.state === 'active').sort(newestFirst);
  const local = active.filter((log) => host !== undefined && log.host === host);
  return local.find((log) => repoRoot !== null && log.repoRoot === repoRoot) ?? local[0] ?? active[0];
};

const matchSession = (logs: readonly WorkLogWire[], key: SessionKey): WorkLogWire | undefined =>
  [...logs].sort(newestFirst).find((log) => key.source === 't3'
    ? log.t3ThreadId === key.id || log.nativeThreadId === key.id
    : log.agentKind === 'antigravity' && log.nativeSessionId === key.id);

const routeNotice = (resolution: RepoResolution, origin: string, workspace: string | null): string[] => {
  switch (resolution.status) {
    case 'invalid': return [`${resolution.configPath} is invalid: ${resolution.issues.join('; ')}`];
    case 'unmapped': return resolution.repoRoot === null ? [] : [`${resolution.mainRepoRoot ?? resolution.repoRoot} is not mapped to a Taskoid project`];
    case 'shared': return [`${resolution.configPath} lists ${String(resolution.candidates.length)} candidate projects; pick one per WorkLog`];
    case 'declined': return [];
    case 'project': return [
      ...(resolution.origin !== null && resolution.origin !== origin ? [`${resolution.configPath} routes to ${resolution.origin}, but this CLI talks to ${origin}`] : []),
      ...(workspace !== null && resolution.workspaceId !== workspace ? [`${resolution.configPath} routes to workspace ${resolution.workspaceId}, but the CLI uses ${workspace}`] : []),
    ];
  }
};

interface DiagnosticsInput {
  api: ApiClient;
  origin: string;
  workspace: string | null;
  resolution: RepoResolution;
  timeoutMs?: number;
}

export interface StatusInput extends DiagnosticsInput {
  env: Env;
  host: string | undefined;
}

export interface StatusReport {
  currentWorkLogId: string | null;
  workLogSource: 't3' | 'antigravity' | 'latest-active' | null;
  serverReachable: boolean;
  serverReady: boolean | null;
  origin: string;
  workspace: string | null;
  route: RepoResolution;
  lastSyncAt: string | null;
  warnings: string[];
}

const currentWorkLog = async (input: StatusInput, timeoutMs: number, warnings: string[]): Promise<{ log: WorkLogWire | undefined; source: StatusReport['workLogSource'] }> => {
  const key = sessionKey(input.env);
  if (!key.ok) warnings.push(`Session id ignored: ${key.error.message}`);
  const session = key.ok ? key.value : null;
  const logs = await probe((signal) => input.api.listWorkLogs({
    limit: WORKLOG_SCAN_LIMIT, ...(session === null ? { state: 'active' } : session.source === 'antigravity' ? { agentKind: 'antigravity' } : {}),
  }, signal), timeoutMs);
  if (!logs.ok) {
    warnings.push(logs.error.kind === 'unauthorized' ? 'Not signed in: run `taskoid login` to read WorkLogs' : `WorkLogs could not be read: ${logs.error.message}`);
    return { log: undefined, source: null };
  }
  if (session !== null) {
    const log = matchSession(logs.value.items, session);
    if (log === undefined) warnings.push(`No WorkLog found for ${session.source === 't3' ? 'T3 thread' : 'Antigravity conversation'} ${session.id}`);
    return { log, source: log === undefined ? null : session.source };
  }
  const log = latestActive(logs.value.items, input.host, input.resolution.mainRepoRoot ?? input.resolution.repoRoot);
  return { log, source: log === undefined ? null : 'latest-active' };
};

export const collectStatus = async (input: StatusInput): Promise<StatusReport> => {
  const timeoutMs = input.timeoutMs ?? PROBE_TIMEOUT_MS;
  const warnings = routeNotice(input.resolution, input.origin, input.workspace);
  const [health, ready] = await Promise.all([
    probe((signal) => input.api.health(signal), timeoutMs),
    probe((signal) => input.api.healthReady(signal), timeoutMs),
  ]);
  const base = { origin: input.origin, workspace: input.workspace, route: input.resolution };
  if (!health.ok) {
    return { ...base, currentWorkLogId: null, workLogSource: null, serverReachable: false, serverReady: null, lastSyncAt: null,
      warnings: [unreachableMessage(health.error, input.origin, timeoutMs), ...warnings] };
  }
  if (!ready.ok) warnings.push(`The server answers but is not ready: ${ready.error.message}`);
  const { log, source } = await currentWorkLog(input, timeoutMs, warnings);
  return { ...base, currentWorkLogId: log?.id ?? null, workLogSource: source, serverReachable: true, serverReady: ready.ok,
    lastSyncAt: log?.lastActivityAt ?? null, warnings };
};

type DoctorCheckId = 'config' | 'repo' | 'reachability' | 'readiness' | 'migrations' | 'auth' | 'token-expiry';
type DoctorCheckStatus = 'pass' | 'warn' | 'fail' | 'skip';

interface DoctorCheck {
  id: DoctorCheckId;
  status: DoctorCheckStatus;
  message: string;
  fix: string | null;
  code: ErrorCode | null;
}

export interface DoctorInput extends DiagnosticsInput {
  originSource: string;
  server: boolean;
  tokenExpiresAt: string | null;
  now: Date;
}

export interface DoctorReport {
  healthy: boolean;
  server: boolean;
  origin: string;
  workspace: string | null;
  checks: DoctorCheck[];
}

const check = (id: DoctorCheckId, status: DoctorCheckStatus, message: string, fix: string | null = null, code: ErrorCode | null = null): DoctorCheck =>
  ({ id, status, message, fix, code });

const configCheck = (input: DoctorInput): DoctorCheck => input.workspace === null
  ? check('config', 'warn', `origin ${input.origin} (${input.originSource}); no workspace selected`,
    'pass --workspace <slug>, set TASKOID_WORKSPACE, or run `taskoid tenant switch <slug>`')
  : check('config', 'pass', `origin ${input.origin} (${input.originSource}), workspace ${input.workspace}`);

const repoCheck = (input: DoctorInput): DoctorCheck => {
  const { resolution } = input;
  if (resolution.status === 'invalid') {
    return check('repo', 'fail', `${resolution.configPath} is invalid: ${resolution.issues.join('; ')}`,
      resolution.reason === 'git' ? 'repair the git repository metadata' : 'fix the file against the .taskoid.json schema, then run `taskoid repo resolve`', 'validation');
  }
  if (resolution.status === 'unmapped') {
    return resolution.repoRoot === null
      ? check('repo', 'skip', 'not inside a git repository')
      : check('repo', 'warn', `${resolution.mainRepoRoot ?? resolution.repoRoot} is not mapped to a Taskoid project`,
        'add a .taskoid.json at the repository root (`taskoid migrate todoist-json --write` converts a .claude/todoist.json)');
  }
  switch (resolution.status) {
    case 'project': {
      const mismatch = routeNotice(resolution, input.origin, input.workspace);
      return mismatch.length > 0
        ? check('repo', 'warn', mismatch.join('; '), 'pass the matching --origin/--workspace or update the .taskoid.json route')
        : check('repo', 'pass', `project ${resolution.projectId} in workspace ${resolution.workspaceId}`);
    }
    case 'shared': return check('repo', 'pass', `shared: ${String(resolution.candidates.length)} candidate projects`);
    case 'declined': return check('repo', 'pass', `mapping declined on ${resolution.askedAt}`);
  }
};

const unreachableFix = 'start the server (`pnpm run dev:server`), check `tailscale status`, or pick another origin with `taskoid origin list`';

const authFix = (failure: ProbeFailure): string => {
  switch (failure.kind) {
    case 'unauthorized': return 'sign in with `taskoid login` (Tailscale profiles: check `tailscale status` and the Serve identity)';
    case 'forbidden': return 'ask a workspace owner for access, or select a workspace you belong to with --workspace';
    case 'timeout':
    case 'disconnect':
    case 'unavailable': return unreachableFix;
    case 'error': return failure.code === 'workspace_not_found' ? 'check --workspace / TASKOID_WORKSPACE against `taskoid tenant list`' : 'rerun with --json and report the problem';
  }
};

const authCheck = async (input: DoctorInput, timeoutMs: number): Promise<DoctorCheck> => {
  const me = await probe((signal) => input.api.currentMe(signal), timeoutMs);
  if (me.ok) return check('auth', 'pass', `signed in as ${me.value.email} in workspace ${me.value.workspace.name}`);
  const label = { timeout: 'timed out', disconnect: 'disconnected', unauthorized: 'not signed in', forbidden: 'missing scope', unavailable: 'unavailable', error: 'failed' }[me.error.kind];
  return check('auth', 'fail', `${label}: ${me.error.message}`, authFix(me.error), me.error.code);
};

const tokenExpiryCheck = (expiresAt: string | null, now: Date): DoctorCheck => {
  if (expiresAt === null) return check('token-expiry', 'skip', 'the server reports no token expiry for this session');
  const daysLeft = Math.ceil((Date.parse(expiresAt) - now.getTime()) / DAY_MS);
  if (daysLeft <= 0) return check('token-expiry', 'fail', `the token expired on ${expiresAt}`, 'mint a new token and sign in again', 'unauthorized');
  const threshold = TOKEN_EXPIRY_WARNING_DAYS.find((days) => daysLeft <= days);
  return threshold === undefined
    ? check('token-expiry', 'pass', `the token expires on ${expiresAt} (${String(daysLeft)} days)`)
    : check('token-expiry', 'warn', `the token expires within ${String(threshold)} day${threshold === 1 ? '' : 's'} (${expiresAt})`, 'rotate the token before it expires');
};

const serverChecks = async (input: DoctorInput, timeoutMs: number): Promise<DoctorCheck[]> => {
  const health = await probe((signal) => input.api.health(signal), timeoutMs);
  if (!health.ok) {
    const skipped = (id: DoctorCheckId) => check(id, 'skip', 'skipped: the server is not reachable');
    return [
      check('reachability', 'fail', unreachableMessage(health.error, input.origin, timeoutMs), unreachableFix, health.error.code),
      ...(input.server ? [skipped('readiness'), skipped('migrations')] : []),
      skipped('auth'),
    ];
  }
  const reachability = health.value.database === 'up' || input.server
    ? check('reachability', 'pass', `${input.origin} answers (database ${health.value.database})`)
    : check('reachability', 'warn', `${input.origin} answers but its database is down`, 'run `taskoid doctor --server` on the server host and check DATABASE_URL');
  const readiness = input.server ? await probe((signal) => input.api.healthReady(signal), timeoutMs) : undefined;
  return [
    reachability,
    ...(readiness === undefined ? [] : [
      readiness.ok
        ? check('readiness', 'pass', 'the server and its database are ready')
        : check('readiness', 'fail', `not ready: ${readiness.error.message}`, 'check DATABASE_URL and that PostgreSQL accepts connections, then `pnpm run db:migrate`', readiness.error.code),
      check('migrations', 'skip', 'the server does not report its migration state yet', 'after an upgrade run `pnpm run db:migrate` before restarting'),
    ]),
    await authCheck(input, timeoutMs),
  ];
};

export const runDoctor = async (input: DoctorInput): Promise<DoctorReport> => {
  const timeoutMs = input.timeoutMs ?? PROBE_TIMEOUT_MS;
  const checks = [configCheck(input), repoCheck(input), ...await serverChecks(input, timeoutMs), tokenExpiryCheck(input.tokenExpiresAt, input.now)];
  return { healthy: checks.every((entry) => entry.status !== 'fail'), server: input.server, origin: input.origin, workspace: input.workspace, checks };
};

export const doctorResult = (report: DoctorReport): Result<DoctorReport, AppError> => {
  const failed = report.checks.filter((entry) => entry.status === 'fail');
  const first = failed[0];
  if (first === undefined) return ok(report);
  return err(appError(first.code ?? 'internal', `doctor: ${String(failed.length)} check${failed.length === 1 ? '' : 's'} failed (${failed.map((entry) => entry.id).join(', ')})`, report));
};

const STATUS_MARK: Record<DoctorCheckStatus, string> = { pass: 'ok  ', warn: 'warn', fail: 'FAIL', skip: 'skip' };

export const doctorLines = (report: DoctorReport): string => report.checks.flatMap((entry) => [
  `${STATUS_MARK[entry.status]} ${entry.id}: ${entry.message}`,
  ...(entry.fix === null || entry.status === 'pass' ? [] : [`     fix: ${entry.fix}`]),
]).join('\n');

export const statusLines = (report: StatusReport): string => [
  `origin ${report.origin}${report.workspace === null ? '' : ` workspace ${report.workspace}`}`,
  `server ${report.serverReachable ? (report.serverReady === false ? 'reachable, not ready' : 'reachable') : 'unreachable'}`,
  `route ${report.route.status === 'project' ? `project ${report.route.projectId}` : report.route.status}`,
  `worklog ${report.currentWorkLogId ?? 'none'}${report.workLogSource === null ? '' : ` (${report.workLogSource})`}`,
  `last sync ${report.lastSyncAt ?? 'never'}`,
  ...report.warnings.map((warning) => `warning: ${warning}`),
].join('\n');
