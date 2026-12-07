import {
  allowsProject, appError, buildT3ThreadUrl, decodePublicId, deriveWorkLogOpen, detectSensitiveContent, err, forbidden, ok, parseT3ThreadUrl, stripUrlUserinfo, validation, validationDetails,
  WORK_LOG_STALLED_AFTER_MS, workLogAgentKindSchema, workLogIdentityTextSchema, workLogOpenSchema, workLogSchema,
  type AppError, type FieldChange, type PageRequest, type Result, type T3HostEnvironments, type WorkLog, type WorkLogEvent,
} from '@taskoid/domain';
import {
  encodeCursor, ifMatchSchema, pageQuerySchema, workLogEventInputSchema, workLogEventToWire, workLogLinkTaskInputSchema, workLogLinkThreadInputSchema, workLogRouteInputSchema,
  workLogGetQuerySchema, workLogsQuerySchema, workLogTaskLinkToWire, workLogToWire, workLogUpdateInputSchema, workLogUpsertInputSchema,
  type workLogEventResultSchema, type workLogLinkResultSchema, type workLogWriteResultSchema,
} from '@taskoid/contract';
import { z } from 'zod';
import { authorizeTenant, mayOnProject, mayOnUnresolvedProject, mayWithToken } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, IdGenerator } from '../ports.js';
import { isCatalogRetry } from '../project-catalog.js';
import type { ProjectSensitivity, StoredWorkLog, WorkLogListFilter, WorkLogRepository, WorkLogWrite } from '../work-log-port.js';
import { executePlan, type AppliedWrite, type DryRun, type StoredResponse, type WriteRequest } from '../write.js';
import { liveActor } from './task-update.js';

export interface WorkLogDeps { workLogs: WorkLogRepository; ids: IdGenerator; clock: Clock }
type WriteResult = z.infer<typeof workLogWriteResultSchema>;
type LinkResult = z.infer<typeof workLogLinkResultSchema>;
type EventResult = z.infer<typeof workLogEventResultSchema>;
type Outcome<O> = Result<AppliedWrite | DryRun<O>, AppError>;
type RouteChange = { projectId: string; sensitive: boolean } | null;
type ParentLink = NonNullable<WorkLogWrite['parent']>;

const DETAIL_EVENT_LIMIT = 200;
const PARENT_HOP_LIMIT = 64;
const REDACTED = '[sensitive]';
const missingLog = () => err(appError('not_found', 'Work log not found'));
const missingProject = () => err(appError('not_found', 'Project not found'));
const missingTask = () => err(appError('not_found', 'Task not found'));
const invalid = (message: string, error: z.ZodError) => err(validation(message, validationDetails(error)));

const listedAccess = (ctx: Ctx) => ctx.identity.projectAccess?.mode === 'listed';
const canReadSensitive = (ctx: Ctx) => ctx.identity.scopes?.includes('sensitive:read') !== false;
const projectVisible = (ctx: Ctx, projectId: string | null) =>
  projectId === null ? !listedAccess(ctx) : allowsProject(ctx.identity.projectAccess, projectId);
const mayOnLog = (ctx: Ctx, capability: 'worklog:read' | 'worklog:write', projectId: string | null) =>
  projectId === null ? mayOnUnresolvedProject(ctx, capability) : mayOnProject(ctx, capability, projectId);
const readable = (ctx: Ctx, log: WorkLog) => mayOnLog(ctx, 'worklog:read', log.projectId);
const writable = (ctx: Ctx, stored: StoredWorkLog | null): Result<StoredWorkLog | null, AppError> => {
  if (stored === null) return ok(null);
  if (!projectVisible(ctx, stored.log.projectId)) return missingLog();
  return mayOnLog(ctx, 'worklog:write', stored.log.projectId) ? ok(stored) : err(forbidden('Cannot write work logs in this project'));
};
const taskReadable = async (ctx: Ctx, deps: Pick<WorkLogDeps, 'workLogs'>, tenantId: string, taskId: string) => {
  const task = await deps.workLogs.liveTask(tenantId, taskId);
  return task && mayOnProject(ctx, 'task:read', task.projectId) ? ok(task) : missingTask();
};

const presentWorkLog = (log: WorkLog, sensitive: boolean, readSensitive: boolean, nowMs: number, hosts: T3HostEnvironments) => {
  const wire = workLogToWire(log, nowMs, hosts);
  return sensitive && !readSensitive ? { ...wire, summary: wire.summary === null ? null : REDACTED, artifacts: [] } : wire;
};
const viewer = (ctx: Ctx, sensitive: boolean, nowMs: number, hosts: T3HostEnvironments) => (log: WorkLog) =>
  presentWorkLog(log, sensitive, canReadSensitive(ctx), nowMs, hosts);
const hostEnvironments = async (deps: Pick<WorkLogDeps, 'workLogs'>, tenantId: string): Promise<T3HostEnvironments> =>
  new Map((await deps.workLogs.t3HostMappings(tenantId)).map((mapping) => [mapping.host, mapping.environmentId]));
const redactsFor = (ctx: Ctx, sensitive: boolean) => sensitive && !canReadSensitive(ctx);
const readSensitivity = (stored: StoredWorkLog | null) => stored !== null && (stored.sensitive || stored.readSensitive);
const presentEvent = (event: WorkLogEvent, redact: boolean) => {
  const wire = workLogEventToWire(event);
  return redact ? { ...wire, data: {} } : wire;
};

const tokens = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (typeof value === 'number' || typeof value === 'bigint') return [String(value)];
  if (Array.isArray(value)) return value.flatMap(tokens);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, field]) => [key, ...tokens(field).map((text) => `${key}: ${text}`)]);
};
type Content = () => Promise<readonly unknown[]>;
const contentAllowed = async (ctx: Ctx, sensitive: boolean, content: Content): Promise<Result<true, AppError>> => {
  if (!sensitive || ctx.identity.actor?.kind !== 'agent') return ok(true);
  const matched = detectSensitiveContent((await content()).flatMap(tokens));
  return matched.length === 0 ? ok(true) : err(appError('sensitive_content_rejected', 'Sensitive project content policy rejected this write', { matched }));
};
const describedContent = (log: Pick<WorkLog, 'title' | 'summary' | 'artifacts'>) => [log.title, log.summary, log.artifacts];
const requestContent = (input: { title?: unknown; summary?: unknown; artifacts?: unknown }, ...extra: unknown[]): Content =>
  async () => [input.title, input.summary, input.artifacts, ...extra];
const routedContent = (deps: WorkLogDeps, tenantId: string, next: WorkLog, stored: boolean): Content =>
  async () => [...describedContent(next), ...(stored ? await deps.workLogs.eventData(tenantId, next.id) : [])];
const declassifies = (ctx: Ctx, currentSensitive: boolean, route: RouteChange | undefined) =>
  route !== undefined && currentSensitive && !(route?.sensitive ?? false) && !canReadSensitive(ctx);
const declassified = () => err(forbidden('Cannot move a sensitive work log out of its sensitive project'));
const redactedChange = <C extends FieldChange>(change: C): C => {
  if (change.field === 'summary') return { ...change, before: change.before === null ? null : REDACTED, after: change.after === null ? null : REDACTED };
  return change.field === 'artifacts' ? { ...change, before: [], after: [] } : change;
};

const logId = (id: string) => {
  const decoded = decodePublicId('wl', id);
  return decoded === null ? err(validation('Invalid work log id')) : ok(decoded);
};
const optionalId = (prefix: 'prj' | 'ins' | 'wl' | 'tsk' | 'epc', value: string | null | undefined): Result<string | null | undefined, AppError> => {
  if (value === undefined || value === null) return ok(value);
  const decoded = decodePublicId(prefix, value);
  return decoded === null ? err(validation(`Invalid ${prefix} id`)) : ok(decoded);
};

const checkIfMatch = (log: WorkLog | null, request: WriteRequest, present: (log: WorkLog) => unknown): Result<true, AppError> => {
  if (request.ifMatch === undefined) return ok(true);
  if (!ifMatchSchema.safeParse(request.ifMatch).success) return err(validation('Invalid If-Match validator'));
  if (log === null) return err(appError('precondition_failed', 'Resource version has changed'));
  return request.ifMatch === `"${log.version}"` ? ok(true) : err(appError('precondition_failed', 'Resource version has changed', { current: present(log) }));
};

const instant = (value: string | null | undefined) => (value === undefined || value === null ? value : new Date(value).toISOString());
const scrubbed = (value: string | null | undefined) => (value === undefined || value === null ? value : stripUrlUserinfo(value));
const defined = (value: object) => Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined));
const later = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b);

type Description = z.output<typeof workLogUpdateInputSchema>;
const described = (log: WorkLog, input: Description, parentWorkLogId: string | null | undefined, extra: Partial<WorkLog> = {}): WorkLog => workLogSchema.parse({
  ...log, ...defined({ ...input, parentWorkLogId, threadUrl: scrubbed(input.threadUrl), repositoryUrl: scrubbed(input.repositoryUrl),
    endedAt: instant(input.endedAt), lastActivityAt: instant(input.lastActivityAt) }), ...extra,
});

const json = (value: unknown) => JSON.parse(JSON.stringify(value ?? null));
const fieldChanges = (before: WorkLog | null, after: WorkLog): FieldChange[] => {
  const previous: Record<string, unknown> = before === null ? {} : workLogToWire(before);
  return Object.entries(workLogToWire(after))
    .filter(([field, value]) => field !== 'version' && field !== 'open' && (before === null || JSON.stringify(previous[field]) !== JSON.stringify(value)))
    .map(([field, value]) => ({ field, before: json(previous[field]), after: json(value) }));
};
const touched = (before: WorkLog, after: WorkLog, now: string, explicit: string | undefined): WorkLog =>
  explicit === undefined && fieldChanges(before, after).length > 0 ? { ...after, lastActivityAt: now } : after;

const sensitivity = (sensitive: boolean): ProjectSensitivity => (sensitive ? 'sensitive' : 'normal');
const projectWrite = (projectId: string | null, sensitive: boolean, route: RouteChange | undefined): Pick<WorkLogWrite, 'routeTo' | 'projectGuard'> => ({
  ...(projectId === null ? {} : { projectGuard: { projectId, expectedSensitivity: sensitivity(sensitive) } }),
  ...(route === undefined ? {} : { routeTo: route === null ? null : { projectId: route.projectId, expectedSensitivity: sensitivity(route.sensitive) } }),
});

const scopedRequest = (request: WriteRequest): WriteRequest =>
  request.actorId ? { ...request, principal: `${request.principal}:actor:${request.actorId}` } : request;

const replayBodySchema = z.looseObject({
  data: z.looseObject({
    workLog: z.looseObject({ id: z.string(), projectId: z.string().nullable(), summary: z.string().nullable(), open: z.unknown().optional() }),
    event: z.looseObject({}).optional(),
  }),
});
const replayOpenSourceSchema = workLogSchema.pick({
  agentKind: true, nativeSessionId: true, nativeThreadId: true, t3EnvironmentId: true, t3ThreadId: true, threadUrl: true, host: true, cwd: true, repoRoot: true,
});
const replayedWorkLog = async (deps: WorkLogDeps, tenantId: string, workLog: z.infer<typeof replayBodySchema>['data']['workLog'], stored: WorkLog) => {
  if (workLogOpenSchema.safeParse(workLog.open).success) return workLog;
  const source = replayOpenSourceSchema.safeParse(workLog);
  return { ...workLog, open: deriveWorkLogOpen(source.success ? source.data : stored, await hostEnvironments(deps, tenantId)) };
};
const replayWith = (replay: AppliedWrite, body: unknown): AppliedWrite => ({ ...replay, response: { ...replay.response, body: JSON.stringify(body) } });
const parseBody = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};
const authorizeReplay = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, replay: AppliedWrite, extraTaskId?: string): Promise<Result<AppliedWrite, AppError>> => {
  const parsed = replayBodySchema.safeParse(parseBody(replay.response.body));
  if (!parsed.success) return missingLog();
  const id = decodePublicId('wl', parsed.data.data.workLog.id);
  const stored = id === null ? null : await deps.workLogs.find(tenantId, id);
  const access = writable(ctx, stored);
  if (!access.ok) return access;
  if (access.value === null) return missingLog();
  const historical = optionalId('prj', parsed.data.data.workLog.projectId);
  if (!historical.ok) return missingLog();
  const historicalProject = historical.value ?? null;
  if (!projectVisible(ctx, historicalProject)) return missingLog();
  if (!mayOnLog(ctx, 'worklog:write', historicalProject)) return err(forbidden('Cannot write work logs in this project'));
  if (extraTaskId !== undefined) {
    const task = await taskReadable(ctx, deps, tenantId, extraTaskId);
    if (!task.ok) return task;
  }
  const historicalSensitive = historicalProject !== null && await deps.workLogs.projectSensitivity(tenantId, historicalProject) !== 'normal';
  const { data } = parsed.data;
  const replayed = await replayedWorkLog(deps, tenantId, data.workLog, access.value.log);
  if (!redactsFor(ctx, readSensitivity(access.value) || historicalSensitive)) {
    return ok(replayed === data.workLog ? replay : replayWith(replay, { ...parsed.data, data: { ...data, workLog: replayed } }));
  }
  const workLog = { ...replayed, summary: replayed.summary === null ? null : REDACTED, artifacts: [] };
  return ok(replayWith(replay, { ...parsed.data, data: { ...data, workLog, ...(data.event ? { event: { ...data.event, data: {} } } : {}) } }));
};

interface Planned<O> {
  before: WorkLog | null;
  next: WorkLog;
  action: string;
  extra?: FieldChange[];
  write: WorkLogWrite;
  sensitive: boolean;
  output: (log: WorkLog) => O;
}
interface Commit { ctx: Ctx; deps: WorkLogDeps; tenantId: string; request: WriteRequest; extraTaskId?: string }
const commit = async <O>({ ctx, deps, tenantId, request, extraTaskId }: Commit, planned: Planned<O>, serialize: (data: O) => StoredResponse) => {
  const changes = [...fieldChanges(planned.before, planned.next), ...(planned.extra ?? [])];
  const current = planned.before;
  const result: Outcome<O> = current !== null && changes.length === 0
    ? await executePlan({ tenantId, result: current, rows: [], audit: [] }, request, planned.output, serialize,
      (write) => deps.workLogs.recordReceipt(tenantId, current, planned.write, request, write.response))
    : await (async () => {
      const log = { ...planned.next, version: (current?.version ?? 0) + 1 };
      const audit = [{ id: deps.ids.nextId(), entityType: 'work_log', entityId: workLogToWire(log).id, action: planned.action, changes }];
      return executePlan({ tenantId, result: log, rows: [log], audit }, request, planned.output, serialize, (write) => deps.workLogs.write(write, planned.write));
    })();
  if (isCatalogRetry(result)) return 'retry' as const;
  if (result.ok && 'dryRun' in result.value && redactsFor(ctx, planned.sensitive)) {
    return ok({ ...result.value, changes: result.value.changes.map(redactedChange) });
  }
  return result.ok && 'replayed' in result.value && result.value.replayed ? authorizeReplay(ctx, deps, tenantId, result.value, extraTaskId) : result;
};

const retrying = async <T>(attempt: () => Promise<Result<T, AppError> | 'retry'>): Promise<Result<T, AppError>> => {
  for (let tries = 0; tries < 32; tries++) {
    const result = await attempt();
    if (result !== 'retry') return result;
  }
  return err(appError('conflict', 'Work log is changing; retry the request'));
};

const replayed = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, request: WriteRequest, extraTaskId?: string) => {
  const replay = await deps.workLogs.replay(tenantId, request);
  if (!replay.ok || replay.value === null) return replay;
  const authorized = await authorizeReplay(ctx, deps, tenantId, replay.value, extraTaskId);
  return authorized.ok ? ok(authorized.value) : authorized;
};
const earlyReplay = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, request: WriteRequest): Promise<Result<AppliedWrite | null, AppError>> =>
  (request.idempotencyKey !== null && !request.dryRun ? replayed(ctx, deps, tenantId, request) : ok(null));

const routeTarget = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, target: string | null): Promise<Result<RouteChange, AppError>> => {
  if (target === null) return listedAccess(ctx) ? err(forbidden('A project-scoped token cannot unroute a work log')) : ok(null);
  if (!mayOnProject(ctx, 'worklog:write', target)) return missingProject();
  const project = await deps.workLogs.liveProject(tenantId, target);
  return project ? ok({ projectId: target, sensitive: project.sensitive }) : missingProject();
};

const validateParent = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, selfId: string | null,
  parentId: string | null | undefined): Promise<Result<ParentLink | null, AppError>> => {
  if (parentId === undefined || parentId === null) return ok(null);
  if (parentId === selfId) return err(validation('A work log cannot be its own parent'));
  const catalogVersion = await deps.workLogs.catalogVersion(tenantId);
  const parent = await deps.workLogs.find(tenantId, parentId);
  if (!parent || !projectVisible(ctx, parent.log.projectId)) return err(validation('Unknown parent work log'));
  const visited = new Set([parentId]);
  let ancestor = parent.log.parentWorkLogId;
  for (let hops = 0; ancestor !== null; hops++) {
    if (hops >= PARENT_HOP_LIMIT || ancestor === selfId || visited.has(ancestor)) return err(validation('Parent work log would create a cycle'));
    visited.add(ancestor);
    ancestor = (await deps.workLogs.find(tenantId, ancestor))?.log.parentWorkLogId ?? null;
  }
  return ok({ id: parentId, expectedProjectId: parent.log.projectId, catalogVersion });
};
const parentWrite = (parent: ParentLink | null): Pick<WorkLogWrite, 'parent'> => (parent === null ? {} : { parent });
const readGuard = (redacted: boolean): Pick<WorkLogWrite, 'expectedReadSensitive'> => (redacted ? {} : { expectedReadSensitive: false });

export const readScope = (ctx: Ctx, scope: Result<string, AppError>) => {
  if (!scope.ok) return scope;
  return ctx.identity.scopes?.includes('worklogs:read') === false ? err(forbidden('The token cannot read work logs')) : scope;
};
export const writeScope = (ctx: Ctx, scope: Result<string, AppError>) => {
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('worklogs:write') === false) return err(forbidden('The token cannot write work logs'));
  const actor = liveActor(ctx, scope.value);
  return actor.ok ? ok({ tenantId: scope.value, actorId: actor.value.id }) : actor;
};

export const listWorkLogs = async (ctx: Ctx, query: unknown, deps: Pick<WorkLogDeps, 'workLogs' | 'clock'>) => {
  const scope = readScope(ctx, authorizeTenant(ctx, 'worklog:read'));
  if (!scope.ok) return scope;
  const parsed = workLogsQuerySchema.safeParse(query);
  if (!parsed.success) return invalid('Invalid work log query', parsed.error);
  const page = pageQuerySchema.safeParse(defined({ cursor: parsed.data.cursor, limit: parsed.data.limit }));
  if (!page.success) return invalid('Invalid work log page', page.error);
  const projectId = optionalId('prj', parsed.data.projectId);
  if (!projectId.ok) return projectId;
  const taskId = optionalId('tsk', parsed.data.taskId);
  if (!taskId.ok) return taskId;
  const epicId = optionalId('epc', parsed.data.epicId);
  if (!epicId.ok) return epicId;
  const { state, agentKind, unrouted } = parsed.data;
  const empty = ok({ items: [], nextCursor: null });
  if (projectId.value && !mayOnProject(ctx, 'worklog:read', projectId.value)) return empty;
  if (unrouted === 'true' && listedAccess(ctx)) return empty;
  if (taskId.value && !(await taskReadable(ctx, deps, scope.value, taskId.value)).ok) return empty;
  if (epicId.value && !mayWithToken(ctx, 'task:read')) return empty;
  const nowMs = Date.parse(deps.clock.nowIso());
  const filter: PageRequest & WorkLogListFilter = {
    ...page.data,
    stalledBefore: new Date(nowMs - WORK_LOG_STALLED_AFTER_MS).toISOString(),
    ...(projectId.value ? { projectId: projectId.value } : {}),
    ...(taskId.value ? { taskId: taskId.value } : {}),
    ...(epicId.value ? { epicId: epicId.value } : {}),
    ...(state ? { state } : {}),
    ...(agentKind ? { agentKind } : {}),
    ...(unrouted ? { unrouted: unrouted === 'true' } : {}),
  };
  const access = ctx.identity.projectAccess;
  const result = await deps.workLogs.list(scope.value, filter, access?.mode === 'listed' ? access.projectIds : null);
  const readSensitive = canReadSensitive(ctx);
  const hosts = await hostEnvironments(deps, scope.value);
  return ok({
    items: result.items.map((stored) => presentWorkLog(stored.log, readSensitivity(stored), readSensitive, nowMs, hosts)),
    nextCursor: result.next === null ? null : encodeCursor(result.next),
  });
};

const detailEvents = async (deps: Pick<WorkLogDeps, 'workLogs'>, tenantId: string, workLogId: string, sourceEventId: string | undefined) => {
  if (sourceEventId === undefined) return deps.workLogs.events(tenantId, workLogId, DETAIL_EVENT_LIMIT);
  const event = await deps.workLogs.findEvent(tenantId, workLogId, sourceEventId);
  return event === null ? [] : [event];
};

export const getWorkLog = async (ctx: Ctx, id: string, deps: Pick<WorkLogDeps, 'workLogs' | 'clock'>, query: unknown = {}) => {
  const scope = readScope(ctx, authorizeTenant(ctx, 'worklog:read'));
  if (!scope.ok) return scope;
  const parsed = workLogGetQuerySchema.safeParse(query);
  if (!parsed.success) return invalid('Invalid work log query', parsed.error);
  const key = logId(id);
  if (!key.ok) return key;
  const stored = await deps.workLogs.find(scope.value, key.value);
  if (!stored || !readable(ctx, stored.log)) return missingLog();
  const { log } = stored;
  const hidden = readSensitivity(stored);
  const redact = redactsFor(ctx, hidden);
  if (parsed.data.sourceEventId !== undefined && redact) return err(forbidden('Cannot inspect work log events without sensitive:read'));
  const [links, events, latestEventReceivedAt, hosts] = await Promise.all([
    deps.workLogs.tasks(scope.value, log.id),
    redact ? Promise.resolve([]) : detailEvents(deps, scope.value, log.id, parsed.data.sourceEventId),
    deps.workLogs.latestEventReceivedAt(scope.value, log.id),
    hostEnvironments(deps, scope.value),
  ]);
  return ok({
    ...presentWorkLog(log, hidden, !redact, Date.parse(deps.clock.nowIso()), hosts),
    tasks: links.filter((link) => mayOnProject(ctx, 'task:read', link.projectId)).map(workLogTaskLinkToWire),
    events: events.map(workLogEventToWire),
    latestEventReceivedAt,
  });
};

const staleSequence = (localSequence: number) =>
  err(appError('conflict', 'A newer update from this session is already stored', { reason: 'stale_local_sequence', localSequence }));

export const upsertWorkLog = async (ctx: Ctx, agentKind: string, nativeSessionId: string, body: unknown, deps: WorkLogDeps,
  rawRequest: WriteRequest, serialize: (data: WriteResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const kind = workLogAgentKindSchema.safeParse(agentKind);
  if (!kind.success) return invalid('Invalid agent kind', kind.error);
  const session = workLogIdentityTextSchema.safeParse(nativeSessionId);
  if (!session.success) return invalid('Invalid native session id', session.error);
  const { tenantId } = scope.value;
  const request = scopedRequest(rawRequest);
  const early = await earlyReplay(ctx, deps, tenantId, request);
  if (!early.ok) return early;
  if (early.value) return ok(early.value);
  const parsed = workLogUpsertInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid work log', parsed.error);
  const { installationId, nativeThreadId, agentId, host, startedAt, localSequence, projectId, parentWorkLogId, ...description } = parsed.data;
  const installation = optionalId('ins', installationId);
  if (!installation.ok) return installation;
  const project = optionalId('prj', projectId);
  if (!project.ok) return project;
  const parentRef = optionalId('wl', parentWorkLogId);
  if (!parentRef.ok) return parentRef;
  const key = { installationId: installation.value ?? null, agentKind: kind.data, nativeSessionId: session.data, nativeThreadId: nativeThreadId ?? null, agentId: agentId ?? null };
  return retrying(async () => {
    const replay = await replayed(ctx, deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const found = writable(ctx, await deps.workLogs.findBySession(tenantId, key));
    if (!found.ok) return found;
    const stored = found.value;
    const existing = stored?.log ?? null;
    if (!existing && (project.value === undefined || project.value === null) && listedAccess(ctx)) {
      return err(forbidden('A project-scoped token must target an allowed project'));
    }
    const now = deps.clock.nowIso();
    const nowMs = Date.parse(now);
    const hosts = await hostEnvironments(deps, tenantId);
    const tainted = readSensitivity(stored);
    const match = checkIfMatch(existing, request, viewer(ctx, tainted, nowMs, hosts));
    if (!match.ok) return match;
    if (existing && ((localSequence !== undefined && localSequence < existing.localSequence) || (localSequence === undefined && existing.localSequence > 0))) {
      return staleSequence(existing.localSequence);
    }
    const routing = project.value !== undefined && project.value !== (existing?.projectId ?? null);
    const route = routing ? await routeTarget(ctx, deps, tenantId, project.value ?? null) : ok(undefined);
    if (!route.ok) return route;
    const currentSensitive = stored?.sensitive ?? false;
    if (declassifies(ctx, currentSensitive, route.value)) return declassified();
    const parent = existing && parentRef.value === existing.parentWorkLogId ? ok(null) : await validateParent(ctx, deps, tenantId, existing?.id ?? null, parentRef.value);
    if (!parent.ok) return parent;
    const base = existing ?? workLogSchema.parse({
      id: deps.ids.nextId(), tenantId, projectId: null, actorId: scope.value.actorId, tokenId: null, installationId: key.installationId,
      agentKind: key.agentKind, provider: null, nativeSessionId: key.nativeSessionId, nativeThreadId: key.nativeThreadId, rootSessionId: null,
      forkedFromThreadId: null, agentId: key.agentId, agentType: null, parentWorkLogId: null, t3EnvironmentId: null, t3ThreadId: null, threadUrl: null,
      host, cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null, commitSha: null, worktreePath: null, resume: null, modelRequested: null,
      modelServed: null, title: null, summary: null, artifacts: [], state: 'active', evidenceLevel: 'client-reported',
      startedAt: instant(startedAt) ?? now, lastActivityAt: now, endedAt: null, localSequence: 0, version: 1,
    });
    const merged = described(base, description, parentRef.value, {
      host, localSequence: Math.max(base.localSequence, localSequence ?? 0), ...(project.value === undefined ? {} : { projectId: project.value }),
    });
    const next = existing ? touched(existing, merged, now, description.lastActivityAt) : merged;
    const sensitive = route.value === undefined ? currentSensitive : route.value?.sensitive ?? false;
    const content = await contentAllowed(ctx, sensitive, route.value === undefined
      ? requestContent(description) : routedContent(deps, tenantId, next, existing !== null));
    if (!content.ok) return content;
    const present = viewer(ctx, sensitive || tainted, nowMs, hosts);
    return commit({ ctx, deps, tenantId, request }, {
      before: existing, next, action: existing ? 'work_log.update' : 'work_log.create', sensitive: currentSensitive || sensitive || tainted,
      write: { expectedVersion: existing?.version ?? null, ...readGuard(existing === null || tainted), ...projectWrite(existing?.projectId ?? null, currentSensitive, route.value), ...parentWrite(parent.value) },
      output: (saved): WriteResult => ({ workLog: present(saved) }),
    }, serialize);
  });
};

const loadWritable = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, id: string): Promise<Result<StoredWorkLog, AppError>> => {
  const found = writable(ctx, await deps.workLogs.find(tenantId, id));
  if (!found.ok) return found;
  return found.value === null ? missingLog() : ok(found.value);
};

export const updateWorkLog = async (ctx: Ctx, id: string, body: unknown, deps: WorkLogDeps, rawRequest: WriteRequest,
  serialize: (data: WriteResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const { tenantId } = scope.value;
  const request = scopedRequest(rawRequest);
  if (request.idempotencyKey !== null && !request.dryRun) {
    const target = await loadWritable(ctx, deps, tenantId, key.value);
    if (!target.ok) return target;
    const early = await replayed(ctx, deps, tenantId, request);
    if (!early.ok) return early;
    if (early.value) return ok(early.value);
  }
  const parsed = workLogUpdateInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid work log update', parsed.error);
  const { parentWorkLogId, ...description } = parsed.data;
  const parentRef = optionalId('wl', parentWorkLogId);
  if (!parentRef.ok) return parentRef;
  return retrying(async () => {
    const loaded = await loadWritable(ctx, deps, tenantId, key.value);
    if (!loaded.ok) return loaded;
    const replay = await replayed(ctx, deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const { log, sensitive } = loaded.value;
    const hidden = readSensitivity(loaded.value);
    const now = deps.clock.nowIso();
    const present = viewer(ctx, hidden, Date.parse(now), await hostEnvironments(deps, tenantId));
    const match = checkIfMatch(log, request, present);
    if (!match.ok) return match;
    const parent = parentRef.value === log.parentWorkLogId ? ok(null) : await validateParent(ctx, deps, tenantId, log.id, parentRef.value);
    if (!parent.ok) return parent;
    const next = touched(log, described(log, description, parentRef.value), now, description.lastActivityAt);
    const content = await contentAllowed(ctx, sensitive, requestContent(description));
    if (!content.ok) return content;
    return commit({ ctx, deps, tenantId, request }, {
      before: log, next, action: 'work_log.update', sensitive: hidden,
      write: { expectedVersion: log.version, ...readGuard(hidden), ...projectWrite(log.projectId, sensitive, undefined), ...parentWrite(parent.value) },
      output: (saved): WriteResult => ({ workLog: present(saved) }),
    }, serialize);
  });
};

export const linkWorkLogTask = async (ctx: Ctx, id: string, taskRef: string, body: unknown, deps: WorkLogDeps, rawRequest: WriteRequest,
  serialize: (data: LinkResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const taskId = decodePublicId('tsk', taskRef);
  if (taskId === null) return err(validation('Invalid task id'));
  const parsed = workLogLinkTaskInputSchema.safeParse(body ?? {});
  if (!parsed.success) return invalid('Invalid work log task link', parsed.error);
  const { tenantId } = scope.value;
  const request = scopedRequest(rawRequest);
  const link = { taskId, relation: parsed.data.relation };
  return retrying(async () => {
    const loaded = await loadWritable(ctx, deps, tenantId, key.value);
    if (!loaded.ok) return loaded;
    const task = await taskReadable(ctx, deps, tenantId, taskId);
    if (!task.ok) return task;
    const replay = await replayed(ctx, deps, tenantId, request, taskId);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const { log, sensitive } = loaded.value;
    const hidden = readSensitivity(loaded.value) || task.value.sensitive;
    const present = viewer(ctx, hidden, Date.parse(deps.clock.nowIso()), await hostEnvironments(deps, tenantId));
    const match = checkIfMatch(log, request, present);
    if (!match.ok) return match;
    const current = (await deps.workLogs.tasks(tenantId, log.id)).find((row) => row.taskId === taskId);
    const extra = current?.relation === link.relation ? [] : [{ field: 'tasks', before: current ? json(workLogTaskLinkToWire(current)) : null, after: json(workLogTaskLinkToWire(link)) }];
    return commit({ ctx, deps, tenantId, request, extraTaskId: taskId }, {
      before: log, next: log, action: 'work_log.link_task', extra, sensitive: hidden,
      write: {
        expectedVersion: log.version, ...readGuard(hidden), ...projectWrite(log.projectId, sensitive, undefined),
        link: { ...link, expectedProjectId: task.value.projectId, expectedSensitivity: sensitivity(task.value.sensitive) },
      },
      output: (saved): LinkResult => ({ workLog: present(saved), link: workLogTaskLinkToWire(link) }),
    }, serialize);
  });
};

const expiredReceipt = (error: AppError) =>
  error.code === 'conflict' && z.object({ reason: z.literal('idempotency_receipt_retained') }).safeParse(error.details).success;

const staleEvent = (log: WorkLog, localSequence: number | undefined) =>
  (localSequence !== undefined && localSequence < log.localSequence) || (localSequence === undefined && log.localSequence > 0);

export const addWorkLogEvent = async (ctx: Ctx, id: string, body: unknown, deps: WorkLogDeps, rawRequest: WriteRequest,
  serialize: (data: EventResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const parsed = workLogEventInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid work log event', parsed.error);
  const { sourceEventId, eventName, occurredAt, data, localSequence, ...description } = parsed.data;
  const { tenantId } = scope.value;
  const request = scopedRequest(rawRequest);
  return retrying(async () => {
    const loaded = await loadWritable(ctx, deps, tenantId, key.value);
    if (!loaded.ok) return loaded;
    const replay = await replayed(ctx, deps, tenantId, request);
    if (!replay.ok && !expiredReceipt(replay.error)) return replay;
    if (replay.ok && replay.value) return ok(replay.value);
    const { log, sensitive } = loaded.value;
    const hidden = readSensitivity(loaded.value);
    const now = deps.clock.nowIso();
    const present = viewer(ctx, hidden, Date.parse(now), await hostEnvironments(deps, tenantId));
    const redact = redactsFor(ctx, hidden);
    if (!replay.ok) {
      const recorded = await deps.workLogs.findEvent(tenantId, log.id, sourceEventId);
      if (!recorded) return replay;
      return ok({ response: serialize({ workLog: present(log), event: presentEvent(recorded, redact), duplicate: true }), replayed: true });
    }
    const match = checkIfMatch(log, request, present);
    if (!match.ok) return match;
    const guard = { ...readGuard(hidden), ...projectWrite(log.projectId, sensitive, undefined) };
    const duplicate = await deps.workLogs.findEvent(tenantId, log.id, sourceEventId);
    if (duplicate) {
      const redactDuplicate = redact || (request.dryRun && !canReadSensitive(ctx));
      return commit({ ctx, deps, tenantId, request }, {
        before: log, next: log, action: 'work_log.event', write: { expectedVersion: log.version, ...guard }, sensitive: hidden,
        output: (saved): EventResult => ({ workLog: present(saved), event: presentEvent(duplicate, redactDuplicate), duplicate: true }),
      }, serialize);
    }
    const event: WorkLogEvent = { id: deps.ids.nextId(), workLogId: log.id, eventName, sourceEventId, occurredAt: instant(occurredAt) ?? now, receivedAt: now, data: data ?? {} };
    const next = staleEvent(log, localSequence) ? log : described(log, description, undefined, {
      ...(description.lastActivityAt === undefined ? { lastActivityAt: later(log.lastActivityAt, event.occurredAt) } : {}),
      localSequence: Math.max(log.localSequence, localSequence ?? 0),
    });
    const content = await contentAllowed(ctx, sensitive, requestContent(description, event.data));
    if (!content.ok) return content;
    return commit({ ctx, deps, tenantId, request }, {
      before: log, next, action: 'work_log.event', extra: [{ field: 'event', before: null, after: { sourceEventId, eventName } }], sensitive: hidden,
      write: { expectedVersion: log.version, ...guard, event },
      output: (saved): EventResult => ({ workLog: present(saved), event: presentEvent(event, redact), duplicate: false }),
    }, serialize);
  });
};

export const routeWorkLog = async (ctx: Ctx, id: string, body: unknown, deps: WorkLogDeps, rawRequest: WriteRequest,
  serialize: (data: WriteResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const parsed = workLogRouteInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid work log route', parsed.error);
  const project = optionalId('prj', parsed.data.projectId);
  if (!project.ok) return project;
  const target = project.value ?? null;
  const { tenantId } = scope.value;
  const request = scopedRequest(rawRequest);
  return retrying(async () => {
    const loaded = await loadWritable(ctx, deps, tenantId, key.value);
    if (!loaded.ok) return loaded;
    const { log, sensitive: currentSensitive } = loaded.value;
    const route = target === log.projectId ? ok(undefined) : await routeTarget(ctx, deps, tenantId, target);
    if (!route.ok) return route;
    const replay = await replayed(ctx, deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const nowMs = Date.parse(deps.clock.nowIso());
    const hosts = await hostEnvironments(deps, tenantId);
    const tainted = readSensitivity(loaded.value);
    const match = checkIfMatch(log, request, viewer(ctx, tainted, nowMs, hosts));
    if (!match.ok) return match;
    if (declassifies(ctx, currentSensitive, route.value)) return declassified();
    const sensitive = route.value === undefined ? currentSensitive : route.value?.sensitive ?? false;
    const next = { ...log, projectId: target };
    const content = await contentAllowed(ctx, sensitive, route.value === undefined ? requestContent({}) : routedContent(deps, tenantId, next, true));
    if (!content.ok) return content;
    const present = viewer(ctx, sensitive || tainted, nowMs, hosts);
    return commit({ ctx, deps, tenantId, request }, {
      before: log, next, action: 'work_log.route', sensitive: currentSensitive || sensitive || tainted,
      write: { expectedVersion: log.version, ...readGuard(tainted), ...projectWrite(log.projectId, currentSensitive, route.value) },
      output: (saved): WriteResult => ({ workLog: present(saved) }),
    }, serialize);
  });
};

export const linkWorkLogThread = async (ctx: Ctx, id: string, body: unknown, deps: WorkLogDeps, rawRequest: WriteRequest,
  serialize: (data: WriteResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const parsed = workLogLinkThreadInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid T3 thread link', parsed.error);
  const thread = parseT3ThreadUrl(parsed.data.url);
  if (thread === null) return err(validation('Invalid T3 thread link'));
  const { tenantId } = scope.value;
  const request = scopedRequest(rawRequest);
  return retrying(async () => {
    const loaded = await loadWritable(ctx, deps, tenantId, key.value);
    if (!loaded.ok) return loaded;
    const replay = await replayed(ctx, deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const { log, sensitive } = loaded.value;
    const hidden = readSensitivity(loaded.value);
    const present = viewer(ctx, hidden, Date.parse(deps.clock.nowIso()), await hostEnvironments(deps, tenantId));
    const match = checkIfMatch(log, request, present);
    if (!match.ok) return match;
    const next = workLogSchema.parse({
      ...log, t3EnvironmentId: thread.environmentId, t3ThreadId: thread.threadId, threadUrl: buildT3ThreadUrl(thread.environmentId, thread.threadId),
    });
    return commit({ ctx, deps, tenantId, request }, {
      before: log, next, action: 'work_log.link_thread', sensitive: hidden,
      write: { expectedVersion: log.version, ...readGuard(hidden), ...projectWrite(log.projectId, sensitive, undefined) },
      output: (saved): WriteResult => ({ workLog: present(saved) }),
    }, serialize);
  });
};
