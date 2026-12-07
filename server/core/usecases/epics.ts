import {
  appError, decodePublicId, encodePublicId, epicProgress, epicSchema, epicTransition, err, forbidden, generateKeyBetween, isTerminalCategory, ok,
  validateEpicDates, validation, validationDetails,
  type AppError, type AuditEvent, type Epic, type EpicAction, type EpicProgress, type Result, type Task,
} from '@taskoid/domain';
import {
  auditEventIdSchema, decodeRankCursor, emptyProjectInputSchema, epicBatchInputSchema, epicBatchResultSchema, epicRecordToWire, ifMatchSchema, encodeRankCursor, epicCloseInputSchema, epicCreateInputSchema, epicListQuerySchema, epicToWire,
  epicUpdateInputSchema, PAGE_LIMIT_DEFAULT, taskListItem, type EpicBatchResult, type EpicWriteResult,
} from '@taskoid/contract';
import { z } from 'zod';
import { authorize, authorizeTenant, mayOnProject, mayOnUnresolvedProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { EpicRepository } from '../ports.js';
import { catalogRank, isCatalogRetry, planCatalog, planCatalogBatch, taskCascadeSchema, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type AppliedWrite, type StoredResponse, type WriteRequest } from '../write.js';
import { inheritEpic, liveActor } from './task-update.js';
import { taskDescendants } from './task-tree.js';

export type EpicCommand = 'create' | 'update' | 'delete' | 'restore' | EpicAction;
type EpicKey = { id: string } | { ref: string };
type Parsed = z.output<typeof epicCreateInputSchema> | z.output<typeof epicUpdateInputSchema> | z.output<typeof epicCloseInputSchema>;
export interface EpicPlan { rows: CatalogRow[]; before: CatalogRow[]; epic: Epic; action: string; changed: Task[]; warnings: string[] }

const ACTION: Record<EpicCommand, string> = {
  create: 'create', update: 'update', delete: 'delete', restore: 'restore', start: 'started', complete: 'completed', cancel: 'cancelled', reopen: 'reopened',
};
const INPUT: Record<EpicCommand, z.ZodType<Parsed>> = {
  create: epicCreateInputSchema, update: epicUpdateInputSchema, complete: epicCloseInputSchema, cancel: epicCloseInputSchema,
  delete: emptyProjectInputSchema, restore: emptyProjectInputSchema, start: emptyProjectInputSchema, reopen: emptyProjectInputSchema,
};

const MAX_EPIC_REF_NUMBER = 2_147_483_647;
const epicKey = (idOrRef: string): Result<EpicKey, AppError> => {
  const id = decodePublicId('epc', idOrRef);
  if (id !== null) return ok({ id });
  if (!/^[eE]-[1-9][0-9]*$/.test(idOrRef)) return err(validation('Invalid epic id or ref'));
  return Number(idOrRef.slice(2)) > MAX_EPIC_REF_NUMBER ? err(appError('not_found', 'Epic not found')) : ok({ ref: idOrRef.toUpperCase() });
};
const matchesEpic = (epic: Epic, key: EpicKey) => 'id' in key ? epic.id === key.id : epic.ref === key.ref;
const readableProjects = (ctx: Ctx): readonly string[] | null => {
  if (authorize(ctx, 'task:read') !== null || ctx.identity.scopes?.includes('tasks:read') === false) return [];
  const access = ctx.identity.projectAccess;
  return access?.mode === 'listed' ? access.projectIds : null;
};
const progressFor = async (ctx: Ctx, tenantId: string, epics: readonly Epic[], deps: { epics: EpicRepository }) => {
  const projects = readableProjects(ctx);
  const buckets = epics.length === 0 || projects?.length === 0 ? [] : await deps.epics.progress(tenantId, epics.map((epic) => epic.id), projects);
  return (id: string) => epicProgress(buckets.filter((bucket) => bucket.epicId === id));
};

export const listEpics = async (ctx: Ctx, input: unknown, deps: { epics: EpicRepository }) => {
  const scope = authorizeTenant(ctx, 'epic:read');
  if (!scope.ok) return scope;
  const query = epicListQuerySchema.safeParse(input);
  if (!query.success) return err(validation('Invalid epic query', validationDetails(query.error)));
  const after = query.data.cursor === undefined ? null : decodeRankCursor(query.data.cursor);
  if (query.data.cursor !== undefined && after === null) return err(validation('Invalid cursor'));
  const limit = query.data.limit ?? PAGE_LIMIT_DEFAULT;
  const rows = await deps.epics.list(scope.value, { after, limit: limit + 1, state: query.data.state });
  const items = rows.slice(0, limit);
  const progress = await progressFor(ctx, scope.value, items, deps);
  const last = items.at(-1);
  return ok({ items: items.map((epic) => epicToWire(epic, progress(epic.id))), nextCursor: rows.length > limit && last ? encodeRankCursor(last.rank, last.id) : null });
};

export const getEpic = async (ctx: Ctx, idOrRef: string, deps: { epics: EpicRepository }) => {
  const scope = authorizeTenant(ctx, 'epic:read');
  if (!scope.ok) return scope;
  const key = epicKey(idOrRef);
  if (!key.ok) return key;
  const epic = await deps.epics.find(scope.value, 'id' in key.value ? key.value : { refNumber: Number(key.value.ref.slice(2)) });
  if (!epic) return err(appError('not_found', 'Epic not found'));
  return ok(epicToWire(epic, (await progressFor(ctx, scope.value, [epic], deps))(epic.id)));
};

const countedRoots = (ctx: Ctx, snapshot: CatalogSnapshot, tasks: readonly Task[], epicId: string) => {
  const live = new Set(snapshot.projects.filter((p) => p.deletedAt === null).map((p) => p.id));
  return tasks.filter((t) => t.deletedAt === null && t.parentId === null && t.epicId === epicId && live.has(t.projectId) && mayOnProject(ctx, 'task:read', t.projectId));
};
const snapshotProgress = (ctx: Ctx, snapshot: CatalogSnapshot, tasks: readonly Task[], epicId: string): EpicProgress => {
  const points = new Set(snapshot.projects.filter((p) => p.estimateScheme === 'points').map((p) => p.id));
  return epicProgress(countedRoots(ctx, snapshot, tasks, epicId).map((t) => ({
    root: true, statusCategory: t.statusCategory, pointsScheme: points.has(t.projectId), count: 1, estimate: t.estimate ?? 0, unestimated: t.estimate === null ? 1 : 0,
  })));
};

const relink = (tasks: readonly Task[], epicId: string | null, at: string, actorId: string, owner: string) => ({
  rows: tasks.map((task): CatalogRow => ({ kind: 'task-cascade', value: { ...taskCascadeSchema.parse(task), epicId, updatedAt: at, updatedByActorId: actorId, version: task.version + 1 }, causedBy: { kind: 'epic', id: owner } })),
  before: tasks.map((task): CatalogRow => ({ kind: 'task-cascade', value: taskCascadeSchema.parse(task) })),
  changed: tasks.map((task) => ({ ...task, epicId, updatedAt: at, updatedByActorId: actorId, version: task.version + 1 })),
});

const planReattach = (ctx: Ctx, snapshot: CatalogSnapshot, epicId: string, groupId: string, at: string, actorId: string) => {
  const records = snapshot.epicDetachments.filter((d) => d.groupId === groupId);
  const groupSeq = records.reduce((max, d) => BigInt(d.linkSeq) > max ? BigInt(d.linkSeq) : max, 0n);
  const live = snapshot.tasks.filter((t) => t.deletedAt === null);
  const subtrees = records.flatMap((record) => {
    const root = live.find((t) => t.id === record.taskId);
    if (!root || root.parentId !== null || root.epicId !== null || root.epicLinkSeq !== record.linkSeq) return [];
    const subtree = [root, ...taskDescendants(live, root.id)];
    return subtree.some((t) => t.epicLinkSeq !== null && BigInt(t.epicLinkSeq) > groupSeq) ? [] : [subtree];
  });
  const tasks = subtrees.flat().filter((t) => t.epicId !== epicId);
  if (tasks.some((t) => !mayOnProject(ctx, 'task:update', t.projectId))) return err(forbidden('Re-attaching needs update permission on every task it would change'));
  return ok(relink(tasks, epicId, at, actorId, epicId));
};

const closePlan = (ctx: Ctx, snapshot: CatalogSnapshot, epic: Epic, openTasks: 'keep' | 'detach' | undefined, at: string, actorId: string) => {
  const live = snapshot.tasks.filter((t) => t.deletedAt === null);
  const open = countedRoots(ctx, snapshot, live, epic.id).filter((t) => !isTerminalCategory(t.statusCategory));
  if (open.length > 0 && openTasks === undefined) return err(appError('conflict', 'The epic has open tasks; send openTasks: "keep" or "detach"', { reason: 'open_epic_tasks', openCount: open.length }));
  const detachable = openTasks === 'detach' ? open.filter((t) => mayOnProject(ctx, 'task:update', t.projectId)) : [];
  const kept = open.filter((t) => !detachable.includes(t));
  const detached = detachable.flatMap((root) => [root, ...taskDescendants(live, root.id)]).filter((t) => t.epicId === epic.id);
  return ok({ ...relink(detached, null, at, actorId, epic.id), warnings: kept.map((t) => `Keeps ${t.ref} (${encodePublicId('tsk', t.id) ?? ''}) linked`) });
};

const ownerOf = (snapshot: CatalogSnapshot, owner: string | null | undefined, current: string | null): Result<string | null, AppError> => {
  if (owner === undefined) return ok(current);
  if (owner === null) return ok(null);
  const id = decodePublicId('act', owner);
  return id !== null && (id === current || snapshot.actors.some((a) => a.id === id && a.disabledAt === null)) ? ok(id) : err(appError('not_found', 'Owner actor not found'));
};

const freeRank = (snapshot: CatalogSnapshot, epic: Epic) => {
  const ranks = snapshot.epics.filter((e) => e.deletedAt === null && e.id !== epic.id).map((e) => e.rank).sort();
  return ranks.includes(epic.rank) ? generateKeyBetween(ranks.at(-1) ?? null, null) : epic.rank;
};

const withEpic = (epic: Epic, extra: Partial<Pick<Extract<CatalogRow, { kind: 'epic' }>, 'detachGroup' | 'advanceEpicCounter' | 'workLogLinks' | 'workLogUnlinks'>> = {}): CatalogRow => ({ kind: 'epic', value: epic, ...extra });
const checkEpicVersion = (epic: Epic, ifMatch: string | undefined): Result<true, AppError> => {
  if (ifMatch === undefined) return ok(true);
  if (!ifMatchSchema.safeParse(ifMatch).success) return err(validation('Invalid If-Match validator'));
  return ifMatch === `"${epic.version}"` ? ok(true) : err(appError('precondition_failed', 'Epic version has changed', { current: epicRecordToWire(epic) }));
};

const planEpicChange = (ctx: Ctx, command: EpicCommand, key: EpicKey | null, input: Parsed, snapshot: CatalogSnapshot,
  reads: { at: string; nextId: () => string; ifMatch: string | undefined }): Result<EpicPlan, AppError> => {
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  if (command === 'delete' && actor.value.kind === 'agent') return err(appError('proposal_required', 'Deleting an epic requires a human-approved proposal', { hint: 'Ask a workspace member to delete the epic; Plans arrive in M4.' }));
  const { at } = reads;
  const stamp = { updatedAt: at, updatedByActorId: actor.value.id };
  if (command === 'create' || key === null) {
    if (!snapshot.workspaceId) return err(appError('not_found', 'Workspace not found'));
    const fields = epicCreateInputSchema.parse(input);
    const owner = ownerOf(snapshot, fields.ownerActorId, null);
    if (!owner.ok) return owner;
    const ranks = snapshot.epics.filter((e) => e.deletedAt === null).map((e) => e.rank).sort();
    const epic = epicSchema.parse({ ...fields, ownerActorId: owner.value, id: reads.nextId(), tenantId: scope.value, workspaceId: snapshot.workspaceId,
      ref: `E-${snapshot.nextEpicNumber}`, state: 'planned', rank: generateKeyBetween(ranks.at(-1) ?? null, null), startedAt: null, completedAt: null, cancelledAt: null,
      createdByActorId: actor.value.id, createdAt: at, deletedAt: null, deletionId: null, version: 1, ...stamp });
    return ok({ rows: [withEpic(epic, { advanceEpicCounter: true })], before: [], epic, action: 'create', changed: [], warnings: [] });
  }
  const target = snapshot.epics.find((e) => matchesEpic(e, key));
  if (!target || (command !== 'restore' && target.deletedAt !== null)) return err(appError('not_found', command === 'restore' ? 'Epic not found in the trash' : 'Epic not found'));
  if (command === 'restore' && target.deletedAt === null) return err(appError('conflict', 'Epic is not in the trash', { reason: 'not_trashed' }));
  const condition = checkEpicVersion(target, reads.ifMatch);
  if (!condition.ok) return condition;
  const base: Pick<EpicPlan, 'before' | 'action' | 'changed' | 'warnings'> = { before: [withEpic(target)], action: ACTION[command], changed: [], warnings: [] };
  const bumped = { ...target, ...stamp, version: target.version + 1 };
  switch (command) {
    case 'update': {
      const patch = epicUpdateInputSchema.parse(input);
      const dates = validateEpicDates({ startOn: patch.startOn === undefined ? target.startOn : patch.startOn, targetOn: patch.targetOn === undefined ? target.targetOn : patch.targetOn });
      if (!dates.ok) return dates;
      const { position, ownerActorId, ...fields } = patch;
      const owner = ownerOf(snapshot, ownerActorId, target.ownerActorId);
      if (!owner.ok) return owner;
      const rank = position === undefined ? ok(target.rank) : catalogRank(snapshot.epics, target.id, {
        lower: position.after === undefined ? undefined : decodePublicId('epc', position.after) ?? undefined,
        upper: position.before === undefined ? undefined : decodePublicId('epc', position.before) ?? undefined,
      });
      if (!rank.ok) return rank;
      const epic = epicSchema.parse({ ...bumped, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)), ownerActorId: owner.value, rank: rank.value });
      return ok({ ...base, rows: [withEpic(epic)], epic });
    }
    case 'start': case 'reopen': case 'complete': case 'cancel': {
      const transition = epicTransition(target, command, at);
      if (!transition.ok) return transition;
      const epic = epicSchema.parse({ ...bumped, ...transition.value });
      if (command !== 'complete' && command !== 'cancel') return ok({ ...base, rows: [withEpic(epic)], epic });
      const close = closePlan(ctx, snapshot, target, epicCloseInputSchema.parse(input).openTasks, at, actor.value.id);
      if (!close.ok) return close;
      const group = close.value.rows.length === 0 ? {} : { detachGroup: { groupId: reads.nextId(), taskIds: close.value.changed.map((t) => t.id) } };
      return ok({ ...base, rows: [withEpic(epic, group), ...close.value.rows], before: [...base.before, ...close.value.before], epic, changed: close.value.changed, warnings: close.value.warnings });
    }
    case 'delete': {
      const linked = snapshot.tasks.filter((t) => t.deletedAt === null && t.epicId === target.id);
      if (linked.some((t) => !mayOnProject(ctx, 'task:update', t.projectId))) return err(forbidden('Deleting an epic needs update permission on every linked task'));
      const groupId = reads.nextId();
      const epic = epicSchema.parse({ ...bumped, deletedAt: at, deletionId: groupId });
      const detach = relink(linked, null, at, actor.value.id, target.id);
      return ok({ ...base, rows: [withEpic(epic, linked.length === 0 ? {} : { detachGroup: { groupId, taskIds: linked.map((t) => t.id) } }), ...detach.rows], before: [...base.before, ...detach.before], epic, changed: detach.changed });
    }
    case 'restore': {
      const epic = epicSchema.parse({ ...bumped, deletedAt: null, deletionId: null, rank: freeRank(snapshot, target) });
      const attach = target.deletionId === null ? ok(relink([], target.id, at, actor.value.id, target.id)) : planReattach(ctx, snapshot, target.id, target.deletionId, at, actor.value.id);
      if (!attach.ok) return attach;
      return ok({ ...base, rows: [withEpic(epic), ...attach.value.rows], before: [...base.before, ...attach.value.before], epic, changed: attach.value.changed });
    }
  }
};

const epicOutput = (ctx: Ctx, snapshot: CatalogSnapshot, planned: Pick<EpicPlan, 'epic' | 'changed'>, progress: EpicProgress | null): EpicWriteResult => {
  const changed = new Map(planned.changed.map((task) => [task.id, task]));
  const tasks = snapshot.tasks.map((task) => changed.get(task.id) ?? task);
  return {
    epic: epicToWire(planned.epic, progress ?? snapshotProgress(ctx, snapshot, tasks, planned.epic.id)),
    tasks: visibleTaskItems(ctx, snapshot.projects, planned.changed),
  };
};
export const concealedTasks = (ctx: Ctx, changed: readonly Task[]) => changed.filter((task) => !mayOnProject(ctx, 'task:read', task.projectId)).map((task) => encodePublicId('tsk', task.id) ?? '');

export const epicSelection = (idOrRef: string | null, groups: string[] = [], deletionGroup = false, tasks = true) => ({ epicWrite: { idOrRef, tasks, groups, deletionGroup } });
const TASK_WRITING_COMMANDS: ReadonlySet<EpicCommand> = new Set(['delete', 'restore', 'complete', 'cancel']);

export const writeEpic = async (ctx: Ctx, command: EpicCommand, idOrRef: string | null, input: unknown, deps: CatalogDeps & { epics: EpicRepository }, request: WriteRequest,
  serialize: (data: EpicWriteResult) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  if (command === 'delete' && actor.value.kind === 'agent') return err(appError('proposal_required', 'Deleting an epic requires a human-approved proposal', { hint: 'Ask a workspace member to delete the epic; Plans arrive in M4.' }));
  const parsed = INPUT[command].safeParse(input);
  if (!parsed.success) return err(validation('Invalid epic', validationDetails(parsed.error)));
  const key = idOrRef === null ? ok(null) : epicKey(idOrRef);
  if (!key.ok) return key;
  const writesTasks = TASK_WRITING_COMMANDS.has(command);
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, epicSelection(idOrRef, [], command === 'restore', writesTasks));
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const planned = planEpicChange(ctx, command, key.value, parsed.data, snapshot, { at: deps.clock.nowIso(), nextId: () => deps.ids.nextId(), ifMatch: request.ifMatch });
    if (!planned.ok) return planned;
    const epic = planned.value.epic;
    const progress = writesTasks || command === 'create' ? null : (await progressFor(ctx, scope.value, [epic], deps))(epic.id);
    const plan = { ...planCatalog(scope.value, planned.value.rows, planned.value.before, planned.value.action, deps), warnings: planned.value.warnings, concealed: concealedTasks(ctx, planned.value.changed) };
    const result = await executePlan(plan, request, () => epicOutput(ctx, snapshot, planned.value, progress), serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};

type EpicBatchProposal = z.output<typeof epicBatchInputSchema>['proposals'][number];

const groupTasks = (tasks: readonly Task[], field: 'parentId' | 'epicId') => {
  const groups = new Map<string | null, Task[]>();
  for (const task of tasks) {
    const group = groups.get(task[field]);
    if (group) group.push(task);
    else groups.set(task[field], [task]);
  }
  return groups;
};

const resolveEpicBatch = (ctx: Ctx, tenantId: string, snapshot: CatalogSnapshot, proposals: readonly EpicBatchProposal[]) => {
  const projects = new Map(snapshot.projects.filter((p) => p.tenantId === tenantId && p.deletedAt === null).map((p) => [p.id, p]));
  const tasks = snapshot.tasks.filter((task) => task.tenantId === tenantId && task.deletedAt === null);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const children = groupTasks(tasks, 'parentId');
  const resolved: { proposal: EpicBatchProposal; trees: { root: Task; descendants: Task[] }[] }[] = [];
  for (const proposal of proposals) {
    if (proposal.projectId != null) {
      const id = decodePublicId('prj', proposal.projectId);
      const project = id === null ? undefined : projects.get(id);
      if (id === null || !project || !mayOnProject(ctx, 'project:read', id)) return err(appError('not_found', 'Project not found'));
      if (!mayOnProject(ctx, 'epic:create', id)) return err(forbidden('Cannot create an epic for this project'));
      if (project.archivedAt !== null) return err(appError('conflict', 'Cannot create an epic for an archived project'));
    }
    const trees: { root: Task; descendants: Task[] }[] = [];
    for (const publicId of proposal.rootTaskIds) {
      const root = byId.get(decodePublicId('tsk', publicId) ?? '');
      if (!root || !mayOnProject(ctx, 'task:read', root.projectId)) return err(appError('not_found', 'Task not found'));
      if (!mayOnProject(ctx, 'task:update', root.projectId)) return err(forbidden('Cannot link a task in this project'));
      if (root.parentId !== null || projects.get(root.projectId)?.archivedAt !== null) return err(appError('conflict', 'A proposed task must be a live root task in an active project'));
      const descendants = [...children.get(root.id) ?? []];
      for (const child of descendants) for (const nested of children.get(child.id) ?? []) descendants.push(nested);
      if (descendants.some((task) => !mayOnProject(ctx, 'task:update', task.projectId))) return err(forbidden('Cannot link a subtask in this project'));
      trees.push({ root, descendants });
    }
    resolved.push({ proposal, trees });
  }
  return ok(resolved);
};

type WorkLogLink = { workLogId: string; taskId: string };
const readsSensitive = (ctx: Ctx) => ctx.identity.scopes?.includes('sensitive:read') !== false;
const workLogAccess = (ctx: Ctx, snapshot: CatalogSnapshot, workLogId: string) => {
  const log = snapshot.workLogs.find((candidate) => candidate.id === workLogId);
  if (!log) return err(appError('not_found', 'Work log not found'));
  if (log.projectId === null) {
    if (!mayOnUnresolvedProject(ctx, 'worklog:read')) return err(appError('not_found', 'Work log not found'));
    return mayOnUnresolvedProject(ctx, 'worklog:write') ? ok(log) : err(forbidden('Cannot link an unrouted work log'));
  }
  const project = snapshot.projects.find((p) => p.id === log.projectId);
  if (!mayOnProject(ctx, 'worklog:read', log.projectId) || (project?.sensitivity === 'sensitive' && !readsSensitive(ctx))) return err(appError('not_found', 'Work log not found'));
  return mayOnProject(ctx, 'worklog:write', log.projectId) ? ok(log) : err(forbidden('Cannot link a work log in this project'));
};
const workLogWriteGrant = (ctx: Ctx) => authorize(ctx, 'worklog:write') === null && ctx.identity.scopes?.includes('worklogs:write') !== false;
const newWorkLogLinks = (ctx: Ctx, snapshot: CatalogSnapshot, links: readonly WorkLogLink[]): Result<WorkLogLink[], AppError> => {
  const created: WorkLogLink[] = [];
  for (const link of links) {
    const log = workLogAccess(ctx, snapshot, link.workLogId);
    if (!log.ok) return log;
    if (!log.value.links.some((existing) => existing.taskId === link.taskId)) created.push(link);
  }
  return ok(created);
};
export const workLogLinksWire = (links: readonly WorkLogLink[]) => links.map((link) => ({ workLogId: encodePublicId('wl', link.workLogId), taskId: encodePublicId('tsk', link.taskId) }));
const workLogLinksChangeSchema = z.array(z.object({ workLogId: z.string(), taskId: z.string() }));
export const batchWorkLogLinks = (event: AuditEvent): WorkLogLink[] => {
  const parsed = workLogLinksChangeSchema.safeParse(event.changes.find((change) => change.field === 'workLogLinks')?.after);
  return (parsed.success ? parsed.data : []).flatMap((link) => {
    const workLogId = decodePublicId('wl', link.workLogId);
    const taskId = decodePublicId('tsk', link.taskId);
    return workLogId === null || taskId === null ? [] : [{ workLogId, taskId }];
  });
};

const REDACTED = '[sensitive]';
export const visibleTaskItems = (ctx: Ctx, projects: CatalogSnapshot['projects'], tasks: readonly Task[]) => {
  const sensitive = new Set(projects.filter((p) => p.sensitivity === 'sensitive').map((p) => p.id));
  const sensitiveReader = readsSensitive(ctx);
  return tasks.filter((task) => mayOnProject(ctx, 'task:read', task.projectId)).map((task) => {
    const item = taskListItem(task);
    return sensitiveReader || !sensitive.has(task.projectId) ? item : { ...item, blockedReason: item.blockedReason === null ? null : REDACTED, externalRefs: [] };
  });
};

const storedEnvelopeSchema = z.looseObject({ ok: z.boolean(), data: z.unknown() });
const jsonOf = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
};
const storedEnvelope = (replay: AppliedWrite) => storedEnvelopeSchema.safeParse(jsonOf(replay.response.body));
export const replayData = <T>(replay: AppliedWrite, schema: z.ZodType<T>): Result<T | null, AppError> => {
  const stored = storedEnvelope(replay);
  if (stored.success && !stored.data.ok) return ok(null);
  const data = schema.safeParse(stored.success ? stored.data.data : null);
  return data.success ? ok(data.data) : err(appError('conflict', 'The stored receipt can no longer be read'));
};
export const withReplayData = (replay: AppliedWrite, data: unknown): AppliedWrite => {
  const stored = storedEnvelope(replay);
  return { ...replay, response: { ...replay.response, body: JSON.stringify({ ...(stored.success ? stored.data : { ok: true }), data }) } };
};

const replayEpicBatch = (ctx: Ctx, snapshot: CatalogSnapshot, replay: AppliedWrite): Result<AppliedWrite, AppError> => {
  const data = replayData(replay, epicBatchResultSchema);
  if (!data.ok || data.value === null) return data.ok ? ok(replay) : data;
  return ok(withReplayData(replay, epicBatchResultSchema.parse({
    ...data.value, epics: data.value.epics.map((epic) => ({ ...epic, progress: snapshotProgress(ctx, snapshot, snapshot.tasks, decodePublicId('epc', epic.id) ?? '') })),
  })));
};

export const epicBatchRequest = (ctx: Ctx, request: WriteRequest): WriteRequest => {
  const projects = readableProjects(ctx);
  return { ...request, requestHash: JSON.stringify([request.requestHash, ctx.identity.actor?.id, ctx.identity.staffRole, projects === null ? null : [...projects].sort()]) };
};

export const commitEpicBatch = async (ctx: Ctx, input: unknown, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: EpicBatchResult) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'epic:create');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const grants = ctx.identity.scopes;
  if (grants && (!grants.includes('epics:write') || !grants.includes('projects:read'))) return err(forbidden('Epic batches require epics:write and projects:read'));
  const parsed = epicBatchInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid epic batch', validationDetails(parsed.error)));
  if (request.ifMatch !== undefined) return err(validation('If-Match is not supported on an epic batch'));
  const { proposals } = parsed.data;
  const rootIds = proposals.flatMap((p) => p.rootTaskIds.flatMap((id) => decodePublicId('tsk', id) ?? []));
  if (rootIds.length > 0 && (authorize(ctx, 'task:update') !== null || grants?.includes('tasks:update') === false)) return err(forbidden('Linking tasks requires tasks:update'));
  const requestedLinks = parsed.data.workLogLinks.flatMap((link) => {
    const workLogId = decodePublicId('wl', link.workLogId);
    const taskId = decodePublicId('tsk', link.taskId);
    return workLogId === null || taskId === null ? [] : [{ workLogId, taskId }];
  });
  if (requestedLinks.length > 0 && !workLogWriteGrant(ctx)) return err(forbidden('Linking work logs requires worklogs:write'));
  const writeRequest = epicBatchRequest(ctx, request);
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, { epicBatch: { rootIds }, workLogs: [...new Set(requestedLinks.map((link) => link.workLogId))] });
    const resolved = resolveEpicBatch(ctx, scope.value, snapshot, proposals);
    if (!resolved.ok) return resolved;
    const createdLinks = newWorkLogLinks(ctx, snapshot, requestedLinks);
    if (!createdLinks.ok) return createdLinks;
    const replay = await deps.catalog.replay(scope.value, writeRequest);
    if (!replay.ok) return replay;
    if (replay.value) return replayEpicBatch(ctx, snapshot, replay.value);
    if (!snapshot.workspaceId) return err(appError('not_found', 'Workspace not found'));
    if (snapshot.nextEpicNumber + proposals.length > MAX_EPIC_REF_NUMBER) return err(appError('conflict', 'Workspace epic reference range is exhausted'));
    const at = deps.clock.nowIso();
    const stamp = { updatedAt: at, updatedByActorId: actor.value.id };
    const rows: CatalogRow[] = [];
    const before: CatalogRow[] = [];
    const linked: Task[] = [];
    const epics: EpicBatchResult['epics'] = [];
    const ids: [string, string][] = [];
    let rank = snapshot.epics.filter((e) => e.deletedAt === null).map((e) => e.rank).sort().at(-1) ?? null;
    let ref = snapshot.nextEpicNumber;
    for (const { proposal, trees } of resolved.value) {
      const state = proposal.state ?? 'planned';
      rank = generateKeyBetween(rank, null);
      const epic = epicSchema.parse({ id: deps.ids.nextId(), tenantId: scope.value, workspaceId: snapshot.workspaceId, ref: `E-${ref++}`, rank, state,
        name: proposal.name, description: proposal.summary ?? '', ownerActorId: null, color: 'gray', startOn: proposal.startOn ?? null, targetOn: proposal.targetOn ?? null,
        startedAt: state === 'active' ? at : null, completedAt: state === 'completed' ? at : null, cancelledAt: state === 'cancelled' ? at : null,
        createdAt: at, createdByActorId: actor.value.id, deletedAt: null, deletionId: null, version: 1, ...stamp });
      const roots: Task[] = [];
      const proposalRoots = new Set(trees.map(({ root }) => root.id));
      const epicLinks = createdLinks.value.filter((link) => proposalRoots.has(link.taskId));
      rows.push(withEpic(epic, { advanceEpicCounter: true, ...(epicLinks.length === 0 ? {} : { workLogLinks: epicLinks }) }));
      for (const { root, descendants } of trees) {
        if ([root, ...descendants].some((task) => task.epicId !== null)) return err(appError('conflict', 'A proposed task is already linked to an epic', { reason: 'epic_already_linked' }));
        const next = { ...root, ...stamp, epicId: epic.id, version: root.version + 1 };
        roots.push(next);
        linked.push(root, ...descendants);
        const treeRows: CatalogRow[] = [{ kind: 'task', value: next }];
        before.push({ kind: 'task', value: root });
        inheritEpic(treeRows, before, descendants, next, at, actor.value.id);
        for (const row of treeRows) rows.push(row);
      }
      const wire = epicToWire(epic, snapshotProgress(ctx, snapshot, roots, epic.id));
      epics.push(wire);
      ids.push([proposal.key, wire.id]);
    }
    const id = deps.ids.nextId();
    const revertAuditId = auditEventIdSchema.parse(encodePublicId('aud', id));
    const plan = planCatalogBatch(scope.value, rows, before, { id, entityType: 'epic_batch', entityId: revertAuditId, action: 'epic_batch.create',
      changes: [{ field: 'epicIds', before: null, after: epics.map((e) => e.id) }, { field: 'epicByProposal', before: null, after: Object.fromEntries(ids) },
        ...(createdLinks.value.length === 0 ? [] : [{ field: 'workLogLinks', before: null, after: workLogLinksWire(createdLinks.value) }])] }, deps);
    const data = epicBatchResultSchema.parse({ epics, epicIds: Object.fromEntries(ids), revertAuditId });
    const result = await executePlan({ ...plan, concealed: concealedTasks(ctx, linked) }, writeRequest, () => data, serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};

const EPIC_REVERTED_FIELDS = new Set(['name', 'description', 'ownerActorId', 'startOn', 'targetOn', 'color', 'rank', 'state', 'startedAt', 'completedAt', 'cancelledAt']);
export const detachGroupOf = (event: AuditEvent) => {
  const value = event.changes.find((change) => change.field === 'detachGroupId')?.after;
  return typeof value === 'string' ? value : null;
};
const stale = (message: string) => err(appError('conflict', message, { reason: 'stale_revert' }));

const batchWorkLogUnlinks = (ctx: Ctx, event: AuditEvent, snapshot: CatalogSnapshot): Result<WorkLogLink[], AppError> => {
  const links = batchWorkLogLinks(event);
  if (links.length > 0 && !workLogWriteGrant(ctx)) return err(forbidden('Reverting work log links requires worklogs:write'));
  const unchanged: WorkLogLink[] = [];
  for (const link of links) {
    const current = snapshot.workLogs.find((log) => log.id === link.workLogId)?.links.find((existing) => existing.taskId === link.taskId);
    if (current?.relation !== 'supporting') continue;
    const access = workLogAccess(ctx, snapshot, link.workLogId);
    if (!access.ok) return err(forbidden('Reverting an epic batch needs write permission on every work log it would unlink'));
    unchanged.push(link);
  }
  return ok(unchanged);
};

export const planEpicBatchRevert = (ctx: Ctx, event: AuditEvent, epicIds: readonly string[], snapshot: CatalogSnapshot, reads: { at: string; nextId: () => string }) => {
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  if (ctx.identity.scopes?.includes('epics:write') === false) return err(forbidden('Reverting an epic batch requires epics:write'));
  if (actor.value.kind === 'agent') return err(appError('proposal_required', 'Deleting epics requires a human-approved proposal'));
  const epics = new Map(snapshot.epics.filter((e) => e.tenantId === scope.value && e.deletedAt === null).map((e) => [e.id, e]));
  const links = groupTasks(snapshot.tasks.filter((t) => t.tenantId === scope.value && t.deletedAt === null), 'epicId');
  const rows: CatalogRow[] = [];
  const before: CatalogRow[] = [];
  const changed: Task[] = [];
  const seq = BigInt(event.seq);
  const unlinks = batchWorkLogUnlinks(ctx, event, snapshot);
  if (!unlinks.ok) return unlinks;
  for (const id of epicIds) {
    const epic = epics.get(id);
    if (!epic || epic.version !== 1) return stale('An epic changed after batch creation');
    const tasks = links.get(id) ?? [];
    if (tasks.some((t) => !mayOnProject(ctx, 'task:update', t.projectId))) return err(forbidden('Reverting an epic batch needs update permission on every task it would detach'));
    if (tasks.some((t) => t.epicLinkSeq === null || BigInt(t.epicLinkSeq) >= seq)) return stale('An epic acquired a newer task link');
    const at = reads.at;
    const deletionId = reads.nextId();
    rows.push(withEpic({ ...epic, updatedAt: at, updatedByActorId: actor.value.id, version: epic.version + 1, deletedAt: at, deletionId }, {
      ...(tasks.length === 0 ? {} : { detachGroup: { groupId: deletionId, taskIds: tasks.map((t) => t.id) } }),
      ...(rows.length === 0 && unlinks.value.length > 0 ? { workLogUnlinks: unlinks.value } : {}),
    }));
    before.push(withEpic(epic));
    const detach = relink(tasks, null, at, actor.value.id, id);
    for (const row of detach.rows) rows.push(row);
    for (const row of detach.before) before.push(row);
    for (const task of detach.changed) changed.push(task);
  }
  return ok({ rows, before, changed, unlinked: unlinks.value });
};

export const planEpicRevert = (ctx: Ctx, event: AuditEvent, epicId: string, snapshot: CatalogSnapshot, reads: { at: string; nextId: () => string }): Result<EpicPlan, AppError> => {
  const field = (name: string) => event.changes.find((change) => change.field === name);
  const current = snapshot.epics.find((e) => e.id === epicId);
  if (!current || current.version !== field('version')?.after) return stale('The epic changed after this event');
  const deleted = field('deletedAt');
  const key = { id: epicId };
  if (field('version')?.before === null || (deleted?.before !== null && deleted?.after === null)) return planEpicChange(ctx, 'delete', key, {}, snapshot, { ...reads, ifMatch: undefined });
  if (deleted?.before === null && deleted.after !== null) return planEpicChange(ctx, 'restore', key, {}, snapshot, { ...reads, ifMatch: undefined });
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const restored: Record<string, unknown> = { ...current, updatedAt: reads.at, updatedByActorId: actor.value.id, version: current.version + 1 };
  for (const change of event.changes) if (EPIC_REVERTED_FIELDS.has(change.field)) restored[change.field] = change.field === 'ownerActorId' && typeof change.before === 'string' ? decodePublicId('act', change.before) : change.before;
  const parsed = epicSchema.safeParse(restored);
  if (!parsed.success || !validateEpicDates(parsed.data).ok) return stale('The epic can no longer hold these values');
  if (parsed.data.ownerActorId !== null && parsed.data.ownerActorId !== current.ownerActorId && !snapshot.actors.some((a) => a.id === parsed.data.ownerActorId && a.disabledAt === null)) return stale('The previous owner is no longer active');
  const epic = { ...parsed.data, rank: freeRank(snapshot, parsed.data) };
  const group = detachGroupOf(event);
  const attach = group === null ? ok(relink([], epicId, reads.at, actor.value.id, epicId)) : planReattach(ctx, snapshot, epicId, group, reads.at, actor.value.id);
  if (!attach.ok) return attach;
  return ok({ rows: [withEpic(epic), ...attach.value.rows], before: [withEpic(current), ...attach.value.before], epic, action: 'revert', changed: attach.value.changed, warnings: [] });
};
