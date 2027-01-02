import type { ApiClient, ClientError } from '@taskoid/client';
import type { healthOutputSchema, WorkLogsQuery, WorkLogWire } from '@taskoid/contract';
import { appError, captureAntigravitySession, captureT3Thread, err, ok, type AppError, type ErrorCode, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { inspectOutbox, outboxLine } from './hook-inventory.js';
import type { RepoResolution } from './repo-config.js';

const PROBE_TIMEOUT_MS = 2000;
const WORKLOG_PAGE_LIMIT = 200;
const WORKLOG_MAX_PAGES = 10;
const DAY_MS = 86_400_000;
const TOKEN_EXPIRY_WARNING_DAYS = [1, 7, 14] as const;
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

type Env = Readonly<Record<string, string | undefined>>;
export type AuthMode = 'better-auth' | 'tailscale-single-owner' | 'broker';

const networkDetailsSchema = z.object({ transport: z.literal('network') });
const httpDetailsSchema = z.object({ httpStatus: z.number().int() });

type ProbeFailureKind = 'timeout' | 'disconnect' | 'unauthorized' | 'forbidden' | 'unavailable' | 'error';
interface ProbeFailure { kind: ProbeFailureKind; code: ErrorCode; message: string; httpStatus: number | null }

const classify = (error: ClientError, aborted: boolean, timeoutMs: number): ProbeFailure => {
  if (aborted) return { kind: 'timeout', code: 'unavailable', message: `no answer within ${String(timeoutMs)} ms`, httpStatus: null };
  if (networkDetailsSchema.safeParse(error.details).success) return { kind: 'disconnect', code: 'unavailable', message: error.message, httpStatus: null };
  const raw = httpDetailsSchema.safeParse(error.details);
  const httpStatus = raw.success ? raw.data.httpStatus : error.requestId.startsWith('local-') ? null : error.status;
  const failure = (kind: ProbeFailureKind, code: ErrorCode = error.code): ProbeFailure => ({ kind, code, message: error.message, httpStatus });
  if (error.code === 'unauthorized' || error.code === 'auth_required') return failure('unauthorized');
  if (error.code === 'forbidden' || error.code === 'insufficient_scope') return failure('forbidden');
  if (error.code === 'unavailable' || (httpStatus !== null && GATEWAY_STATUSES.has(httpStatus))) return failure('unavailable', 'unavailable');
  return failure('error');
};

const probe = async <T>(
  call: (signal: AbortSignal) => Promise<Result<T, ClientError>>,
  timeoutMs: number,
  signal: AbortSignal = AbortSignal.timeout(timeoutMs),
): Promise<Result<T, ProbeFailure>> => {
  const result = await call(signal);
  return result.ok ? result : err(classify(result.error, signal.aborted, timeoutMs));
};

const unreachableMessage = (failure: ProbeFailure, origin: string, timeoutMs: number): string =>
  failure.kind === 'timeout' ? `${origin} did not answer within ${String(timeoutMs)} ms` : `${origin} is not reachable: ${failure.message}`;

type SessionKey =
  | { source: 't3'; threadId: string; environmentId: string | null }
  | { source: 'antigravity'; sessionId: string };

const sessionKey = (env: Env): Result<SessionKey | null, AppError> => {
  const t3 = captureT3Thread(env);
  if (!t3.ok) return t3;
  if (t3.value !== null) return ok({ source: 't3', threadId: t3.value.t3ThreadId, environmentId: t3.value.t3EnvironmentId ?? null });
  if ((env['ANTIGRAVITY_CONVERSATION_ID'] ?? '').trim() === '') return ok(null);
  const antigravity = captureAntigravitySession({}, env);
  return antigravity.ok ? ok({ source: 'antigravity', sessionId: antigravity.value.nativeSessionId }) : antigravity;
};

type WorkLogSource = 't3' | 'antigravity' | 'host-repository';

interface WorkLogLookup {
  source: WorkLogSource;
  subject: string;
  query: WorkLogsQuery;
  matches: (log: WorkLogWire) => boolean;
}

const isRootLog = (log: WorkLogWire) => log.agentId === null && log.parentWorkLogId === null;

const workLogLookup = (session: SessionKey | null, host: string | undefined, resolution: RepoResolution): WorkLogLookup | null => {
  if (session?.source === 't3') {
    return {
      source: 't3', subject: 'the current T3 thread', query: {},
      matches: (log) => isRootLog(log) && log.t3ThreadId === session.threadId &&
        (session.environmentId === null || log.t3EnvironmentId === session.environmentId),
    };
  }
  if (session?.source === 'antigravity') {
    return {
      source: 'antigravity', subject: 'the current Antigravity conversation', query: { agentKind: 'antigravity' },
      matches: (log) => isRootLog(log) && log.agentKind === 'antigravity' && log.nativeSessionId === session.sessionId,
    };
  }
  const roots = new Set([resolution.repoRoot, resolution.mainRepoRoot].filter((root) => root !== null));
  if (host === undefined || roots.size === 0) return null;
  return {
    source: 'host-repository', subject: 'this host and repository', query: { state: 'active' },
    matches: (log) => isRootLog(log) && log.state === 'active' && log.host === host && log.repoRoot !== null && roots.has(log.repoRoot),
  };
};

interface WorkLogScan { api: ApiClient; lookup: WorkLogLookup; signal: AbortSignal; timeoutMs: number }
interface ScanOutcome { matches: WorkLogWire[]; complete: boolean }

const scanWorkLogs = async (scan: WorkLogScan, cursor: string | null = null, page = 1, found: readonly WorkLogWire[] = []): Promise<Result<ScanOutcome, ProbeFailure>> => {
  const result = await probe((signal) => scan.api.listWorkLogs({
    limit: WORKLOG_PAGE_LIMIT, ...scan.lookup.query, ...(cursor === null ? {} : { cursor }),
  }, signal), scan.timeoutMs, scan.signal);
  if (!result.ok) return result;
  const matches = [...found, ...result.value.items.filter(scan.lookup.matches)];
  if (matches.length > 1 || result.value.nextCursor === null) return ok({ matches, complete: true });
  if (page >= WORKLOG_MAX_PAGES) return ok({ matches, complete: false });
  return scanWorkLogs(scan, result.value.nextCursor, page + 1, matches);
};

const routeMismatch = (resolution: { configPath: string; origin: string | null; workspaceId: string }, origin: string, workspace: string | null): string[] => [
  ...(resolution.origin !== null && resolution.origin !== origin ? [`${resolution.configPath} routes to ${resolution.origin}, but this CLI talks to ${origin}`] : []),
  ...(workspace !== null && resolution.workspaceId !== workspace ? [`${resolution.configPath} routes to workspace ${resolution.workspaceId}, but the CLI uses ${workspace}`] : []),
];

const routeNotice = (resolution: RepoResolution, origin: string, workspace: string | null): string[] => {
  switch (resolution.status) {
    case 'invalid': return [`${resolution.configPath} is invalid: ${resolution.issues.join('; ')}`];
    case 'unmapped': return resolution.repoRoot === null ? [] : [`${resolution.mainRepoRoot ?? resolution.repoRoot} is not mapped to a Taskoid project`];
    case 'shared': return [
      ...routeMismatch(resolution, origin, workspace),
      `${resolution.configPath} lists ${String(resolution.candidates.length)} candidate projects; pick one per WorkLog`,
    ];
    case 'declined': return [];
    case 'project': return routeMismatch(resolution, origin, workspace);
  }
};

const unreachableFix = (authMode: AuthMode): string => {
  switch (authMode) {
    case 'broker': return 'check `ztab --json health` and `ztab --json secrets available` here, or pick another origin with `taskoid origin list`';
    case 'tailscale-single-owner': return 'check `tailscale status` here and `tailscale serve status` on the server host, or pick another origin with `taskoid origin list`';
    case 'better-auth': return 'start the server (`pnpm run dev:server`), or pick another origin with `taskoid origin list`';
  }
};

const BROKER_AUTH_FIX = 'ask the owner of the ztab secret to check its Taskoid token, its policy and the ztab credential of this machine';

const authFix = (failure: ProbeFailure, authMode: AuthMode): string => {
  if (authMode === 'broker' && (failure.kind === 'unauthorized' || failure.kind === 'forbidden')) return BROKER_AUTH_FIX;
  const tailscale = authMode === 'tailscale-single-owner';
  switch (failure.kind) {
    case 'unauthorized': return tailscale
      ? 'reach the server through Tailscale Serve from the owner login or a registered tagged agent (`tailscale status` shows this node)'
      : 'sign in with `taskoid login`';
    case 'forbidden': return tailscale
      ? 'use the origin host and workspace the server is configured for (`taskoid origin list`)'
      : 'ask a workspace owner for access, or select a workspace you belong to with --workspace';
    case 'timeout':
    case 'disconnect':
    case 'unavailable': return unreachableFix(authMode);
    case 'error': return failure.code === 'workspace_not_found' ? 'check --workspace / TASKOID_WORKSPACE against `taskoid tenant list`' : 'rerun with --json and report the problem';
  }
};

const readOutbox = (dir: string) => {
  try {
    const { items, ...summary } = inspectOutbox(dir);
    return { summary, fix: items.find((item) => item.next !== undefined)?.next };
  } catch {
    return { summary: null };
  }
};
const outboxSummary = (dir: string) => readOutbox(dir).summary;

interface DiagnosticsInput {
  outboxDir?: string;
  api: ApiClient;
  origin: string;
  workspace: string | null;
  resolution: RepoResolution;
  authMode: AuthMode;
  timeoutMs?: number;
}

export interface StatusInput extends DiagnosticsInput {
  env: Env;
  host: string | undefined;
}

export interface StatusReport {
  outbox?: ReturnType<typeof outboxSummary>;
  currentWorkLogId: string | null;
  workLogSource: WorkLogSource | null;
  serverReachable: boolean;
  serverReady: boolean | null;
  database: 'up' | 'down' | null;
  origin: string;
  workspace: string | null;
  route: RepoResolution;
  lastSyncAt: string | null;
  warnings: string[];
}

const workLogReadWarning = (failure: ProbeFailure, authMode: AuthMode): string => failure.kind === 'unauthorized'
  ? `Not authorized to read WorkLogs: ${authFix(failure, authMode)}`
  : `WorkLogs could not be read: ${failure.message}`;

const LAST_SYNC_REASONS: Record<ProbeFailureKind, string> = {
  timeout: 'the server did not answer in time',
  disconnect: 'the connection dropped',
  unauthorized: 'not authorized',
  forbidden: 'access denied',
  unavailable: 'the server is unavailable',
  error: 'the server answered with an error',
};

const lastSyncWarning = (failure: ProbeFailure, authMode: AuthMode): string => {
  const status = failure.httpStatus === null ? '' : ` (HTTP ${String(failure.httpStatus)})`;
  return `The last sync time could not be read: ${LAST_SYNC_REASONS[failure.kind]}${status}; ${authFix(failure, authMode)}`;
};

const currentWorkLog = async (input: StatusInput, timeoutMs: number, warnings: string[]): Promise<Pick<StatusReport, 'currentWorkLogId' | 'workLogSource' | 'lastSyncAt'>> => {
  const none = { currentWorkLogId: null, workLogSource: null, lastSyncAt: null };
  const key = sessionKey(input.env);
  if (!key.ok) warnings.push(`Session id ignored: ${key.error.message}`);
  const lookup = workLogLookup(key.ok ? key.value : null, input.host, input.resolution);
  if (lookup === null) return none;
  const scan = await scanWorkLogs({ api: input.api, lookup, signal: AbortSignal.timeout(timeoutMs), timeoutMs });
  if (!scan.ok) {
    warnings.push(workLogReadWarning(scan.error, input.authMode));
    return none;
  }
  const [log, ...others] = scan.value.matches;
  if (others.length > 0) {
    warnings.push(`Several WorkLogs match ${lookup.subject}; none was picked`);
    return none;
  }
  if (!scan.value.complete) {
    warnings.push(`No unique WorkLog for ${lookup.subject} within the newest ${String(WORKLOG_PAGE_LIMIT * WORKLOG_MAX_PAGES)} WorkLogs`);
    return none;
  }
  if (log === undefined) {
    if (lookup.source !== 'host-repository') warnings.push(`No WorkLog found for ${lookup.subject}`);
    return none;
  }
  const detail = await probe((signal) => input.api.getWorkLog(log.id, signal), timeoutMs);
  if (!detail.ok) warnings.push(lastSyncWarning(detail.error, input.authMode));
  return { currentWorkLogId: log.id, workLogSource: lookup.source, lastSyncAt: detail.ok ? detail.value.latestEventReceivedAt : null };
};

export const collectStatus = async (input: StatusInput): Promise<StatusReport> => {
  const timeoutMs = input.timeoutMs ?? PROBE_TIMEOUT_MS;
  const warnings = routeNotice(input.resolution, input.origin, input.workspace);
  const [live, health, ready] = await Promise.all([
    probe((signal) => input.api.healthLive(signal), timeoutMs),
    probe((signal) => input.api.health(signal), timeoutMs),
    probe((signal) => input.api.healthReady(signal), timeoutMs),
  ]);
  const base = { origin: input.origin, workspace: input.workspace, route: input.resolution,
    ...(input.outboxDir === undefined ? {} : { outbox: outboxSummary(input.outboxDir) }) };
  if (base.outbox === null) warnings.push('Cannot read the hook outbox');
  if (!live.ok) {
    return { ...base, currentWorkLogId: null, workLogSource: null, serverReachable: false, serverReady: null, database: null, lastSyncAt: null,
      warnings: [unreachableMessage(live.error, input.origin, timeoutMs), ...warnings] };
  }
  if (!ready.ok) warnings.push(`The server answers but is not ready: ${ready.error.message}`);
  const current = await currentWorkLog(input, timeoutMs, warnings);
  return { ...base, ...current, serverReachable: true, serverReady: ready.ok, database: health.ok ? health.value.database : null, warnings };
};

type DoctorCheckId = 'outbox' | 'config' | 'repo' | 'reachability' | 'readiness' | 'migrations' | 'auth' | 'token-expiry';
type DoctorCheckStatus = 'pass' | 'warn' | 'fail' | 'skip' | 'not_applicable';

interface DoctorCheck {
  id: DoctorCheckId;
  status: DoctorCheckStatus;
  message: string;
  fix: string | null;
  code: ErrorCode | null;
  httpStatus: number | null;
}

export type TokenExpiry = { kind: 'expires'; at: string } | { kind: 'renewing'; at: string } | { kind: 'not_applicable'; reason: string };

export interface DoctorInput extends DiagnosticsInput {
  originSource: string;
  server: boolean;
  tokenExpiry: TokenExpiry;
  now: Date;
}

export interface DoctorReport {
  outbox?: ReturnType<typeof outboxSummary>;
  healthy: boolean;
  server: boolean;
  origin: string;
  workspace: string | null;
  checks: DoctorCheck[];
}

const check = (id: DoctorCheckId, status: DoctorCheckStatus, message: string, fix: string | null = null, code: ErrorCode | null = null, httpStatus: number | null = null): DoctorCheck =>
  ({ id, status, message, fix, code, httpStatus });

const failedCheck = (id: DoctorCheckId, message: string, fix: string, failure: ProbeFailure): DoctorCheck =>
  check(id, 'fail', message, fix, failure.code, failure.httpStatus);

const configCheck = (input: DoctorInput): DoctorCheck => input.workspace === null
  ? check('config', 'warn', `origin ${input.origin} (${input.originSource}); no workspace selected`,
    'pass --workspace <slug>, set TASKOID_WORKSPACE, or run `taskoid tenant switch <slug>`')
  : check('config', 'pass', `origin ${input.origin} (${input.originSource}), workspace ${input.workspace}`);

const routeCheck = (mismatch: string[], passMessage: string): DoctorCheck => mismatch.length > 0
  ? check('repo', 'warn', mismatch.join('; '), 'pass the matching --origin/--workspace or update the .taskoid.json route')
  : check('repo', 'pass', passMessage);

const repoCheck = (input: DoctorInput): DoctorCheck => {
  const { resolution } = input;
  switch (resolution.status) {
    case 'invalid': return check('repo', 'fail', `${resolution.configPath} is invalid: ${resolution.issues.join('; ')}`,
      resolution.reason === 'git' ? 'repair the git repository metadata' : 'fix the file against the .taskoid.json schema, then run `taskoid repo resolve`', 'validation');
    case 'unmapped': return resolution.repoRoot === null
      ? check('repo', 'skip', 'not inside a git repository')
      : check('repo', 'warn', `${resolution.mainRepoRoot ?? resolution.repoRoot} is not mapped to a Taskoid project`,
        'add a .taskoid.json at the repository root (`taskoid migrate todoist-json --write` converts a .claude/todoist.json)');
    case 'project': return routeCheck(routeMismatch(resolution, input.origin, input.workspace), `project ${resolution.projectId} in workspace ${resolution.workspaceId}`);
    case 'shared': return routeCheck(routeMismatch(resolution, input.origin, input.workspace), `shared: ${String(resolution.candidates.length)} candidate projects in workspace ${resolution.workspaceId}`);
    case 'declined': return check('repo', 'pass', `mapping declined on ${resolution.askedAt}`);
  }
};

const authCheck = async (input: DoctorInput, timeoutMs: number): Promise<DoctorCheck> => {
  const me = await probe((signal) => input.api.currentMe(signal), timeoutMs);
  if (me.ok) return check('auth', 'pass', `signed in as ${me.value.email} in workspace ${me.value.workspace.name}`);
  const label = { timeout: 'timed out', disconnect: 'disconnected', unauthorized: 'not signed in', forbidden: 'missing scope', unavailable: 'unavailable', error: 'failed' }[me.error.kind];
  return failedCheck('auth', `${label}: ${me.error.message}`, authFix(me.error, input.authMode), me.error);
};

const tokenExpiryCheck = (expiry: TokenExpiry, now: Date): DoctorCheck => {
  if (expiry.kind === 'not_applicable') return check('token-expiry', 'not_applicable', expiry.reason);
  if (expiry.kind === 'renewing') return check('token-expiry', 'pass', `the OAuth access token is valid until ${expiry.at} and renews automatically`);
  const daysLeft = Math.ceil((Date.parse(expiry.at) - now.getTime()) / DAY_MS);
  if (daysLeft <= 0) return check('token-expiry', 'fail', `the token expired on ${expiry.at}`, 'mint a new token and sign in again', 'unauthorized');
  const threshold = TOKEN_EXPIRY_WARNING_DAYS.find((days) => daysLeft <= days);
  return threshold === undefined
    ? check('token-expiry', 'pass', `the token expires on ${expiry.at} (${String(daysLeft)} days)`)
    : check('token-expiry', 'warn', `the token expires within ${String(threshold)} day${threshold === 1 ? '' : 's'} (${expiry.at})`, 'rotate the token before it expires');
};

type HealthProbe = Result<z.output<typeof healthOutputSchema>, ProbeFailure>;

const migrationsCheck = (health: HealthProbe): DoctorCheck => {
  if (!health.ok) return check('migrations', 'skip', `skipped: /api/health did not answer (${health.error.message})`);
  const { migrations } = health.value;
  if (migrations === undefined) {
    return check('migrations', 'skip', health.value.database === 'down' ? 'skipped: the database is down' : 'the server does not report its migration state');
  }
  const counts = `${String(migrations.applied)} of ${String(migrations.expected)} migrations applied`;
  switch (migrations.state) {
    case 'current': return check('migrations', 'pass', counts);
    case 'pending': return check('migrations', 'fail', `pending: ${counts}`,
      'back up the database, run `pnpm run db:migrate` against the server\'s DATABASE_URL, then restart the server', 'unavailable');
    case 'ahead': return check('migrations', 'warn', `the database holds migrations this build does not know (${counts})`,
      'deploy the build that matches the database, or restore the backup taken before the upgrade');
    case 'unknown': return check('migrations', 'skip', 'the server could not read its migration state');
  }
};

const reachabilityCheck = (input: DoctorInput, health: HealthProbe): DoctorCheck => {
  if (!health.ok) {
    return input.server
      ? check('reachability', 'pass', `${input.origin} answers (database state unknown: ${health.error.message})`)
      : check('reachability', 'warn', `${input.origin} answers but /api/health did not: ${health.error.message}`, 'run `taskoid doctor --server` on the server host');
  }
  return health.value.database === 'up' || input.server
    ? check('reachability', 'pass', `${input.origin} answers (database ${health.value.database})`)
    : check('reachability', 'warn', `${input.origin} answers but its database is down`, 'run `taskoid doctor --server` on the server host and check DATABASE_URL');
};

const serverChecks = async (input: DoctorInput, timeoutMs: number): Promise<DoctorCheck[]> => {
  const [live, health, ready] = await Promise.all([
    probe((signal) => input.api.healthLive(signal), timeoutMs),
    probe((signal) => input.api.health(signal), timeoutMs),
    input.server ? probe((signal) => input.api.healthReady(signal), timeoutMs) : undefined,
  ]);
  if (!live.ok) {
    const skipped = (id: DoctorCheckId) => check(id, 'skip', 'skipped: the server is not reachable');
    return [
      failedCheck('reachability', unreachableMessage(live.error, input.origin, timeoutMs), unreachableFix(input.authMode), live.error),
      ...(input.server ? [skipped('readiness'), skipped('migrations')] : []),
      skipped('auth'),
    ];
  }
  return [
    reachabilityCheck(input, health),
    ...(ready === undefined ? [] : [
      ready.ok
        ? check('readiness', 'pass', 'the server and its database are ready')
        : failedCheck('readiness', `not ready: ${ready.error.message}`, 'check DATABASE_URL and that PostgreSQL accepts connections, then `pnpm run db:migrate`', ready.error),
      migrationsCheck(health),
    ]),
    await authCheck(input, timeoutMs),
  ];
};

export const runDoctor = async (input: DoctorInput): Promise<DoctorReport> => {
  const timeoutMs = input.timeoutMs ?? PROBE_TIMEOUT_MS;
  const checks = [configCheck(input), repoCheck(input), ...await serverChecks(input, timeoutMs), tokenExpiryCheck(input.tokenExpiry, input.now)];
  const inventory = input.outboxDir === undefined ? undefined : readOutbox(input.outboxDir);
  const outbox = inventory?.summary;
  if (outbox === null) checks.push(check('outbox', 'fail', 'Cannot read the hook outbox', 'check directory permissions', 'internal'));
  else if (outbox !== undefined) {
    const failed = outbox.parked > 0 || outbox.blocked > 0 || outbox.full;
    checks.push(check('outbox', failed ? 'fail' : outbox.pending > 0 ? 'warn' : 'pass', outboxLine(outbox),
      outbox.total === 0 ? null : inventory?.fix ?? 'inspect with `taskoid sync --list`', failed ? 'conflict' : null));
  }
  return { ...(outbox === undefined ? {} : { outbox }), healthy: checks.every((entry) => entry.status !== 'fail'), server: input.server, origin: input.origin, workspace: input.workspace, checks };
};

export const doctorResult = (report: DoctorReport): Result<DoctorReport, AppError> => {
  const failed = report.checks.filter((entry) => entry.status === 'fail');
  const first = failed[0];
  if (first === undefined) return ok(report);
  return err(appError(first.code ?? 'internal', `doctor: ${String(failed.length)} check${failed.length === 1 ? '' : 's'} failed (${failed.map((entry) => entry.id).join(', ')})`, report));
};

const STATUS_MARK: Record<DoctorCheckStatus, string> = { pass: 'ok  ', warn: 'warn', fail: 'FAIL', skip: 'skip', not_applicable: 'n/a ' };

const httpSuffix = ({ message, httpStatus }: DoctorCheck): string => {
  const label = httpStatus === null ? '' : `HTTP ${String(httpStatus)}`;
  return label === '' || message.includes(label) ? '' : ` (${label})`;
};

export const doctorLines = (report: DoctorReport): string => report.checks.flatMap((entry) => [
  `${STATUS_MARK[entry.status]} ${entry.id}: ${entry.message}${httpSuffix(entry)}`,
  ...(entry.fix === null || entry.status === 'pass' ? [] : [`     fix: ${entry.fix}`]),
]).join('\n');

const serverLine = (report: StatusReport): string => {
  if (!report.serverReachable) return 'server unreachable';
  const database = report.database === null ? '' : `, database ${report.database}`;
  return `server ${report.serverReady === false ? 'reachable, not ready' : 'reachable'}${database}`;
};

export const statusLines = (report: StatusReport): string => [
  `origin ${report.origin}${report.workspace === null ? '' : ` workspace ${report.workspace}`}`,
  serverLine(report),
  `route ${report.route.status === 'project' ? `project ${report.route.projectId}` : report.route.status}`,
  `worklog ${report.currentWorkLogId ?? 'none'}${report.workLogSource === null ? '' : ` (${report.workLogSource})`}`,
  `last sync ${report.lastSyncAt ?? 'never'}`,
  ...(report.outbox ? [outboxLine(report.outbox)] : []),
  ...report.warnings.map((warning) => `warning: ${warning}`),
].join('\n');
