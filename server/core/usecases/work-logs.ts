import {
  appError, decodePublicId, err, forbidden, ok, stripUrlUserinfo, validation, validationDetails, workLogAgentKindSchema, workLogIdentityTextSchema, workLogSchema,
  type AppError, type FieldChange, type PageRequest, type Result, type WorkLog, type WorkLogEvent,
} from '@taskoid/domain';
import {
  encodeCursor, ifMatchSchema, pageQuerySchema, workLogEventInputSchema, workLogEventToWire, workLogLinkTaskInputSchema, workLogRouteInputSchema,
  workLogsQuerySchema, workLogTaskLinkToWire, workLogToWire, workLogUpdateInputSchema, workLogUpsertInputSchema,
  type workLogEventResultSchema, type workLogLinkResultSchema, type workLogWriteResultSchema,
} from '@taskoid/contract';
import type { z } from 'zod';
import { authorizeTenant, mayOnProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, IdGenerator } from '../ports.js';
import { isCatalogRetry } from '../project-catalog.js';
import type { WorkLogListFilter, WorkLogRepository, WorkLogWrite } from '../work-log-port.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import { liveActor } from './task-update.js';

export interface WorkLogDeps { workLogs: WorkLogRepository; ids: IdGenerator; clock: Clock }
type WriteResult = z.infer<typeof workLogWriteResultSchema>;
type LinkResult = z.infer<typeof workLogLinkResultSchema>;
type EventResult = z.infer<typeof workLogEventResultSchema>;

const DETAIL_EVENT_LIMIT = 200;
const missingLog = () => err(appError('not_found', 'Work log not found'));
const missingProject = () => err(appError('not_found', 'Project not found'));
const missingTask = () => err(appError('not_found', 'Task not found'));
const invalid = (message: string, error: z.ZodError) => err(validation(message, validationDetails(error)));

const readable = (ctx: Ctx, log: WorkLog) => log.projectId === null || mayOnProject(ctx, 'worklog:read', log.projectId);
const writable = (ctx: Ctx, log: WorkLog | null): Result<WorkLog | null, AppError> => log === null ? ok(null) : !readable(ctx, log) ? missingLog()
  : log.projectId === null || mayOnProject(ctx, 'worklog:write', log.projectId) ? ok(log) : err(forbidden('Cannot write work logs in this project'));

const readScope = (ctx: Ctx, scope: Result<string, AppError>) => {
  if (!scope.ok) return scope;
  return ctx.identity.scopes?.includes('worklogs:read') === false ? err(forbidden('The token cannot read work logs')) : scope;
};
const writeScope = (ctx: Ctx, scope: Result<string, AppError>) => {
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('worklogs:write') === false) return err(forbidden('The token cannot write work logs'));
  const actor = liveActor(ctx, scope.value);
  return actor.ok ? ok({ tenantId: scope.value, actorId: actor.value.id }) : actor;
};

const logId = (id: string) => {
  const decoded = decodePublicId('wl', id);
  return decoded === null ? err(validation('Invalid work log id')) : ok(decoded);
};
const optionalId = (prefix: 'prj' | 'ins' | 'wl' | 'tsk', value: string | null | undefined): Result<string | null | undefined, AppError> => {
  if (value === undefined || value === null) return ok(value);
  const decoded = decodePublicId(prefix, value);
  return decoded === null ? err(validation(`Invalid ${prefix} id`)) : ok(decoded);
};

const checkIfMatch = (log: WorkLog | null, request: WriteRequest): Result<true, AppError> => {
  if (request.ifMatch === undefined) return ok(true);
  if (!ifMatchSchema.safeParse(request.ifMatch).success) return err(validation('Invalid If-Match validator'));
  if (log === null) return err(appError('precondition_failed', 'Resource version has changed'));
  return request.ifMatch === `"${log.version}"` ? ok(true) : err(appError('precondition_failed', 'Resource version has changed', { current: workLogToWire(log) }));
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
    .filter(([field, value]) => field !== 'version' && (before === null || JSON.stringify(previous[field]) !== JSON.stringify(value)))
    .map(([field, value]) => ({ field, before: json(previous[field]), after: json(value) }));
};
const touched = (before: WorkLog, after: WorkLog, now: string, explicit: string | undefined): WorkLog =>
  explicit === undefined && fieldChanges(before, after).length > 0 ? { ...after, lastActivityAt: now } : after;

interface Planned<O> {
  before: WorkLog | null;
  next: WorkLog;
  action: string;
  extra?: FieldChange[];
  write: WorkLogWrite;
  output: (log: WorkLog) => O;
}
const commit = async <O>(tenantId: string, deps: WorkLogDeps, request: WriteRequest, planned: Planned<O>, serialize: (data: O) => StoredResponse) => {
  const changes = [...fieldChanges(planned.before, planned.next), ...(planned.extra ?? [])];
  const current = planned.before;
  const result = current !== null && changes.length === 0
    ? await executePlan({ tenantId, result: current, rows: [], audit: [] }, request, planned.output, serialize,
      (write) => deps.workLogs.recordReceipt(tenantId, current, request, write.response))
    : await (async () => {
      const log = { ...planned.next, version: (current?.version ?? 0) + 1 };
      const audit = [{ id: deps.ids.nextId(), entityType: 'work_log', entityId: workLogToWire(log).id, action: planned.action, changes }];
      return executePlan({ tenantId, result: log, rows: [log], audit }, request, planned.output, serialize, (write) => deps.workLogs.write(write, planned.write));
    })();
  return isCatalogRetry(result) ? 'retry' as const : result;
};

const retrying = async <T>(attempt: () => Promise<Result<T, AppError> | 'retry'>): Promise<Result<T, AppError>> => {
  for (let tries = 0; tries < 32; tries++) {
    const result = await attempt();
    if (result !== 'retry') return result;
  }
  return err(appError('conflict', 'Work log is changing; retry the request'));
};

const replayed = async (deps: WorkLogDeps, tenantId: string, request: WriteRequest) => deps.workLogs.replay(tenantId, request);

const routeTarget = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, current: string | null, target: string | null | undefined) => {
  if (target === undefined || target === null || target === current) return ok(true);
  return mayOnProject(ctx, 'worklog:write', target) && await deps.workLogs.liveProject(tenantId, target) ? ok(true) : missingProject();
};
const parentExists = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, parentId: string | null | undefined) => {
  if (parentId === undefined || parentId === null) return ok(true);
  const parent = await deps.workLogs.find(tenantId, parentId);
  return parent !== null && readable(ctx, parent) ? ok(true) : err(validation('Unknown parent work log'));
};

const toWrite = (log: WorkLog): WriteResult => ({ workLog: workLogToWire(log) });

export const listWorkLogs = async (ctx: Ctx, query: unknown, deps: Pick<WorkLogDeps, 'workLogs'>) => {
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
  const empty = ok({ items: [], nextCursor: null });
  if (projectId.value && !mayOnProject(ctx, 'worklog:read', projectId.value)) return empty;
  if (taskId.value) {
    const task = await deps.workLogs.liveTask(scope.value, taskId.value);
    if (!task || !mayOnProject(ctx, 'task:read', task.projectId)) return empty;
  }
  const { state, agentKind, unrouted } = parsed.data;
  const filter: PageRequest & WorkLogListFilter = {
    ...page.data,
    ...(projectId.value ? { projectId: projectId.value } : {}),
    ...(taskId.value ? { taskId: taskId.value } : {}),
    ...(state ? { state } : {}),
    ...(agentKind ? { agentKind } : {}),
    ...(unrouted ? { unrouted: unrouted === 'true' } : {}),
  };
  const access = ctx.identity.projectAccess;
  const result = await deps.workLogs.list(scope.value, filter, access?.mode === 'listed' ? access.projectIds : null);
  return ok({ items: result.items.map(workLogToWire), nextCursor: result.next === null ? null : encodeCursor(result.next) });
};

export const getWorkLog = async (ctx: Ctx, id: string, deps: Pick<WorkLogDeps, 'workLogs'>) => {
  const scope = readScope(ctx, authorizeTenant(ctx, 'worklog:read'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const log = await deps.workLogs.find(scope.value, key.value);
  if (!log || !readable(ctx, log)) return missingLog();
  const [links, events] = await Promise.all([deps.workLogs.tasks(scope.value, log.id), deps.workLogs.events(scope.value, log.id, DETAIL_EVENT_LIMIT)]);
  return ok({
    ...workLogToWire(log),
    tasks: links.filter((link) => mayOnProject(ctx, 'task:read', link.projectId)).map(workLogTaskLinkToWire),
    events: events.map(workLogEventToWire),
  });
};

export const upsertWorkLog = async (ctx: Ctx, agentKind: string, nativeSessionId: string, body: unknown, deps: WorkLogDeps,
  request: WriteRequest, serialize: (data: WriteResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const kind = workLogAgentKindSchema.safeParse(agentKind);
  if (!kind.success) return invalid('Invalid agent kind', kind.error);
  const session = workLogIdentityTextSchema.safeParse(nativeSessionId);
  if (!session.success) return invalid('Invalid native session id', session.error);
  const parsed = workLogUpsertInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid work log', parsed.error);
  const { installationId, nativeThreadId, agentId, host, startedAt, localSequence, projectId, parentWorkLogId, ...description } = parsed.data;
  const installation = optionalId('ins', installationId);
  if (!installation.ok) return installation;
  const project = optionalId('prj', projectId);
  if (!project.ok) return project;
  const parent = optionalId('wl', parentWorkLogId);
  if (!parent.ok) return parent;
  const { tenantId } = scope.value;
  const key = { installationId: installation.value ?? null, agentKind: kind.data, nativeSessionId: session.data, nativeThreadId: nativeThreadId ?? null, agentId: agentId ?? null };
  return retrying(async () => {
    const replay = await replayed(deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const found = writable(ctx, await deps.workLogs.findBySession(tenantId, key));
    if (!found.ok) return found;
    const existing = found.value;
    const match = checkIfMatch(existing, request);
    if (!match.ok) return match;
    if (existing && localSequence !== undefined && localSequence < existing.localSequence) {
      return err(appError('conflict', 'A newer update from this session is already stored', { reason: 'stale_local_sequence', localSequence: existing.localSequence }));
    }
    const route = await routeTarget(ctx, deps, tenantId, existing?.projectId ?? null, project.value);
    if (!route.ok) return route;
    const parentCheck = await parentExists(ctx, deps, tenantId, parent.value);
    if (!parentCheck.ok) return parentCheck;
    const now = deps.clock.nowIso();
    const base = existing ?? workLogSchema.parse({
      id: deps.ids.nextId(), tenantId, projectId: null, actorId: scope.value.actorId, tokenId: null, installationId: key.installationId,
      agentKind: key.agentKind, provider: null, nativeSessionId: key.nativeSessionId, nativeThreadId: key.nativeThreadId, rootSessionId: null,
      forkedFromThreadId: null, agentId: key.agentId, agentType: null, parentWorkLogId: null, t3EnvironmentId: null, t3ThreadId: null, threadUrl: null,
      host, cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null, commitSha: null, worktreePath: null, resume: null, modelRequested: null,
      modelServed: null, title: null, summary: null, artifacts: [], state: 'active', evidenceLevel: 'client-reported',
      startedAt: instant(startedAt) ?? now, lastActivityAt: now, endedAt: null, localSequence: 0, version: 1,
    });
    const merged = described(base, description, parent.value, {
      host, localSequence: Math.max(base.localSequence, localSequence ?? 0), ...(project.value === undefined ? {} : { projectId: project.value }),
    });
    const next = existing ? touched(existing, merged, now, description.lastActivityAt) : merged;
    const routeTo = project.value !== undefined && project.value !== (existing?.projectId ?? null) ? { routeTo: project.value } : {};
    return commit(tenantId, deps, request, {
      before: existing, next, action: existing ? 'work_log.update' : 'work_log.create',
      write: { expectedVersion: existing?.version ?? null, ...routeTo }, output: toWrite,
    }, serialize);
  });
};

const loadWritable = async (ctx: Ctx, deps: WorkLogDeps, tenantId: string, id: string, request: WriteRequest) => {
  const log = await deps.workLogs.find(tenantId, id);
  if (!log) return missingLog();
  const found = writable(ctx, log);
  if (!found.ok) return found;
  const match = checkIfMatch(log, request);
  return match.ok ? ok(log) : match;
};

export const updateWorkLog = async (ctx: Ctx, id: string, body: unknown, deps: WorkLogDeps, request: WriteRequest,
  serialize: (data: WriteResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const parsed = workLogUpdateInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid work log update', parsed.error);
  const { parentWorkLogId, ...description } = parsed.data;
  const parent = optionalId('wl', parentWorkLogId);
  if (!parent.ok) return parent;
  if (parent.value === key.value) return err(validation('A work log cannot be its own parent'));
  const { tenantId } = scope.value;
  return retrying(async () => {
    const replay = await replayed(deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const log = await loadWritable(ctx, deps, tenantId, key.value, request);
    if (!log.ok) return log;
    const parentCheck = await parentExists(ctx, deps, tenantId, parent.value);
    if (!parentCheck.ok) return parentCheck;
    const next = touched(log.value, described(log.value, description, parent.value), deps.clock.nowIso(), description.lastActivityAt);
    return commit(tenantId, deps, request, { before: log.value, next, action: 'work_log.update', write: { expectedVersion: log.value.version }, output: toWrite }, serialize);
  });
};

export const linkWorkLogTask = async (ctx: Ctx, id: string, taskRef: string, body: unknown, deps: WorkLogDeps, request: WriteRequest,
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
  const link = { taskId, relation: parsed.data.relation };
  return retrying(async () => {
    const replay = await replayed(deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const log = await loadWritable(ctx, deps, tenantId, key.value, request);
    if (!log.ok) return log;
    const task = await deps.workLogs.liveTask(tenantId, taskId);
    if (!task || !mayOnProject(ctx, 'task:read', task.projectId)) return missingTask();
    const current = (await deps.workLogs.tasks(tenantId, log.value.id)).find((row) => row.taskId === taskId);
    const extra = current?.relation === link.relation ? [] : [{ field: 'tasks', before: current ? json(workLogTaskLinkToWire(current)) : null, after: json(workLogTaskLinkToWire(link)) }];
    return commit(tenantId, deps, request, {
      before: log.value, next: log.value, action: 'work_log.link_task', extra, write: { expectedVersion: log.value.version, link },
      output: (saved): LinkResult => ({ workLog: workLogToWire(saved), link: workLogTaskLinkToWire(link) }),
    }, serialize);
  });
};

export const addWorkLogEvent = async (ctx: Ctx, id: string, body: unknown, deps: WorkLogDeps, request: WriteRequest,
  serialize: (data: EventResult) => StoredResponse) => {
  const scope = writeScope(ctx, authorizeTenant(ctx, 'worklog:write'));
  if (!scope.ok) return scope;
  const key = logId(id);
  if (!key.ok) return key;
  const parsed = workLogEventInputSchema.safeParse(body);
  if (!parsed.success) return invalid('Invalid work log event', parsed.error);
  const { sourceEventId, eventName, occurredAt, data, ...description } = parsed.data;
  const { tenantId } = scope.value;
  return retrying(async () => {
    const replay = await replayed(deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const log = await loadWritable(ctx, deps, tenantId, key.value, request);
    if (!log.ok) return log;
    const duplicate = await deps.workLogs.findEvent(tenantId, log.value.id, sourceEventId);
    if (duplicate) {
      return commit(tenantId, deps, request, {
        before: log.value, next: log.value, action: 'work_log.event', write: { expectedVersion: log.value.version },
        output: (saved): EventResult => ({ workLog: workLogToWire(saved), event: workLogEventToWire(duplicate), duplicate: true }),
      }, serialize);
    }
    const now = deps.clock.nowIso();
    const event: WorkLogEvent = { id: deps.ids.nextId(), workLogId: log.value.id, eventName, sourceEventId, occurredAt: instant(occurredAt) ?? now, receivedAt: now, data: data ?? {} };
    const next = described(log.value, description, undefined,
      description.lastActivityAt === undefined ? { lastActivityAt: later(log.value.lastActivityAt, event.occurredAt) } : {});
    return commit(tenantId, deps, request, {
      before: log.value, next, action: 'work_log.event', extra: [{ field: 'event', before: null, after: { sourceEventId, eventName } }],
      write: { expectedVersion: log.value.version, event },
      output: (saved): EventResult => ({ workLog: workLogToWire(saved), event: workLogEventToWire(event), duplicate: false }),
    }, serialize);
  });
};

export const routeWorkLog = async (ctx: Ctx, id: string, body: unknown, deps: WorkLogDeps, request: WriteRequest,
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
  return retrying(async () => {
    const replay = await replayed(deps, tenantId, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const log = await loadWritable(ctx, deps, tenantId, key.value, request);
    if (!log.ok) return log;
    const route = await routeTarget(ctx, deps, tenantId, log.value.projectId, target);
    if (!route.ok) return route;
    return commit(tenantId, deps, request, {
      before: log.value, next: { ...log.value, projectId: target }, action: 'work_log.route',
      write: { expectedVersion: log.value.version, routeTo: target }, output: toWrite,
    }, serialize);
  });
};
