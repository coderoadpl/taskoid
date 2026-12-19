import { allowsProject, appError, decodePublicId, encodePublicId, generateKeyBetween, err, isTerminalCategory, ok, taskSchema, taskStatusAction, taskTransition, validation, validationDetails, type ApiTokenScope, type AppError, type Capability, type Result, type Task } from '@taskoid/domain';
import { ifMatchSchema, taskIdInputSchema, taskIntentInputSchema, taskToWire, taskUpdateInputSchema, type TaskUpdateInput, type taskWarningSchema } from '@taskoid/contract';
import type { z } from 'zod';
import { authorizeTenant } from '../authorize.js';
import { catalogTaskView, changedTaskView, guardDeclassifyingMove, redactedTaskChanges } from '../sensitive.js';
import type { Ctx } from '../context.js';
import { catalogRank, isCatalogRetry, planCatalog, taskCascadeSchema, type CascadeTask, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import type { JobRequest } from '../jobs.js';
import { rootOf, taskDescendants, validateTaskTree } from './task-tree.js';
import { checkEpicLink, subtaskEpicError } from './epic-links.js';
import { guardReplayedTaskWrite, guardTaskReplay } from '../task-replay.js';

export type Operation = 'update' | 'complete' | 'cancel' | 'reopen';
export const chooseStatus = (snapshot: CatalogSnapshot, projectId: string, category: Task['statusCategory'], preferDefault: boolean) => snapshot.statuses
  .filter((s) => s.projectId === projectId && s.deletedAt === null && s.archivedAt === null && s.category === category)
  .sort((a, b) => (preferDefault ? Number(b.isDefault) - Number(a.isDefault) : 0) || (a.rank < b.rank ? -1 : 1))[0];

const reopenStatus = (snapshot: CatalogSnapshot, projectId: string) => chooseStatus(snapshot, projectId, 'unstarted', false) ?? snapshot.statuses
  .filter((s) => s.projectId === projectId && s.deletedAt === null && s.archivedAt === null && !isTerminalCategory(s.category))
  .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || (a.rank < b.rank ? -1 : 1))[0];

const changedTask = (ctx: Ctx, current: Task, patch: TaskUpdateInput, snapshot: CatalogSnapshot, at: string, operation: Operation): Result<Task, AppError> => {
  const projectId = patch.projectId === undefined ? current.projectId : decodePublicId('prj', patch.projectId);
  const project = snapshot.projects.find((p) => p.id === projectId && p.deletedAt === null && p.archivedAt === null);
  if (!project || !allowsProject(ctx.identity.projectAccess, project.id)) return err(appError('not_found', 'Project not found'));
  const declassify = guardDeclassifyingMove(ctx, snapshot.projects, current.projectId, project.id);
  if (!declassify.ok) return declassify;
  const moving = project.id !== current.projectId;
  const category = operation === 'complete' ? 'completed' : operation === 'cancel' ? 'cancelled' : operation === 'reopen' ? 'unstarted' : current.statusCategory;
  const status = patch.statusId !== undefined
    ? snapshot.statuses.find((s) => s.id === decodePublicId('sts', patch.statusId) && s.projectId === project.id && s.deletedAt === null && s.archivedAt === null)
    : operation === 'reopen' ? reopenStatus(snapshot, project.id) : moving || operation !== 'update' ? chooseStatus(snapshot, project.id, category, moving && operation === 'update') : snapshot.statuses.find((s) => s.id === current.statusId);
  if (!status) return err(appError('not_found', 'Target project has no matching live status'));
  if (operation === 'complete' && status.category !== 'completed' || operation === 'cancel' && status.category !== 'cancelled' || operation === 'reopen' && isTerminalCategory(status.category)) return err(validation('Status does not match the task intent'));
  let timestamps = { completedAt: current.completedAt, cancelledAt: current.cancelledAt };
  if (status.category !== current.statusCategory || operation !== 'update') {
    if (isTerminalCategory(current.statusCategory) || isTerminalCategory(status.category)) {
      const permission = authorizeTenant(ctx, 'task:complete', 'tasks:complete');
      if (!permission.ok) return permission;
    }
    const transition = taskTransition(current.statusCategory, operation === 'update' ? taskStatusAction(current.statusCategory, status.category) : operation, at, status.category);
    if (!transition.ok) return transition;
    timestamps = transition.value;
  }
  const sectionId = patch.sectionId === undefined ? moving ? null : current.sectionId : patch.sectionId === null ? null : decodePublicId('sec', patch.sectionId);
  if ((patch.sectionId !== undefined || moving) && sectionId !== null && !snapshot.sections.some((s) => s.id === sectionId && s.projectId === project.id && s.deletedAt === null && s.archivedAt === null)) return err(appError('not_found', 'Section not found'));
  const labelChange = patch.labelIds;
  const labelIds = labelChange === undefined ? current.labelIds : Array.isArray(labelChange) ? labelChange.map((id) => decodePublicId('lbl', id))
    : [...new Set([...current.labelIds, ...(labelChange.add ?? []).map((id) => decodePublicId('lbl', id))])].filter((id) => !(labelChange.remove ?? []).some((remove) => decodePublicId('lbl', remove) === id));
  if (labelIds.some((id) => !snapshot.labels.some((l) => l.id === id && l.deletedAt === null))) return err(appError('not_found', 'Label not found'));
  const assigneeActorId = patch.assigneeActorId === undefined ? current.assigneeActorId : patch.assigneeActorId === null ? null : decodePublicId('act', patch.assigneeActorId);
  if (patch.assigneeActorId != null && !snapshot.actors.some((a) => a.id === assigneeActorId && a.disabledAt === null)) return err(appError('not_found', 'Assignee not found'));
  const parentId = patch.parentId === undefined ? current.parentId : patch.parentId === null ? null : decodePublicId('tsk', patch.parentId);
  const epicId = nextEpicId(current, patch, parentId, snapshot);
  if (!epicId.ok) return epicId;
  const position = patch.position;
  const rank = position !== undefined || moving ? catalogRank(snapshot.taskTree.filter((t) => t.projectId === project.id), current.id, {
    lower: position?.after === undefined ? undefined : decodePublicId('tsk', position.after) ?? undefined,
    upper: position?.before === undefined ? undefined : decodePublicId('tsk', position.before) ?? undefined,
  }) : ok(current.rank);
  if (!rank.ok) return rank;
  const next = taskSchema.safeParse({ ...current, ...patch, ...timestamps, projectId: project.id, statusId: status.id, statusCategory: status.category,
    sectionId, parentId, labelIds, assigneeActorId, epicId: epicId.value, rank: rank.value, ref: moving ? `${project.key}-${snapshot.refNumbers[project.id] ?? 1}` : current.ref,
    updatedAt: at, updatedByActorId: ctx.identity.actor?.id, version: current.version + 1 });
  if (!next.success) return err(validation('Invalid task update', validationDetails(next.error)));
  const refs = externalRefOwnership(ctx, snapshot, current.id, next.data.externalRefs);
  return refs.ok ? ok(next.data) : refs;
};

const externalRefOwnership = (ctx: Ctx, snapshot: CatalogSnapshot, taskId: string, refs: Task['externalRefs']): Result<true, AppError> => {
  const owners = snapshot.externalRefOwners.filter((owner) => owner.taskId !== taskId && refs.some((ref) => ref.source === owner.source && ref.id === owner.id));
  const ownerProject = (owner: CatalogSnapshot['externalRefOwners'][number]) => snapshot.tasks.find((t) => t.id === owner.taskId)?.projectId ?? owner.projectId ?? '';
  if (owners.some((owner) => !allowsProject(ctx.identity.projectAccess, ownerProject(owner)))) return err(appError('not_found', 'Task not found'));
  return owners.length > 0 ? err(appError('conflict', 'External reference belongs to another task')) : ok(true);
};

const nextEpicId = (current: Task, patch: TaskUpdateInput, parentId: string | null, snapshot: CatalogSnapshot): Result<string | null, AppError> => {
  if (patch.epicId !== undefined) {
    if (parentId !== null) return err(subtaskEpicError());
    const explicit = patch.epicId === null ? null : decodePublicId('epc', patch.epicId);
    if (explicit === null) return ok(null);
    const link = checkEpicLink(snapshot, explicit);
    return link.ok ? ok(explicit) : link;
  }
  if (parentId === null || parentId === current.parentId) return ok(current.epicId);
  return ok(rootOf(snapshot.taskTree, parentId)?.epicId ?? null);
};
export const inheritEpic = (rows: CatalogRow[], before: CatalogRow[], descendants: readonly CascadeTask[], owner: { id: string; epicId: string | null }, at: string, actorId: string) => {
  for (const child of descendants) {
    if (child.epicId === owner.epicId) continue;
    const index = rows.findIndex((row) => row.value.id === child.id);
    const existing = rows[index];
    if (existing?.kind === 'task') { rows[index] = { kind: 'task', value: { ...existing.value, epicId: owner.epicId }, causedBy: { kind: 'task', id: owner.id } }; continue; }
    if (existing?.kind === 'task-cascade') { rows[index] = { ...existing, value: { ...existing.value, epicId: owner.epicId }, causedBy: { kind: 'task', id: owner.id } }; continue; }
    rows.push({ kind: 'task-cascade', value: { ...taskCascadeSchema.parse(child), epicId: owner.epicId, updatedAt: at, updatedByActorId: actorId, version: child.version + 1 }, causedBy: { kind: 'task', id: owner.id } });
    before.push({ kind: 'task-cascade', value: taskCascadeSchema.parse(child) });
  }
};

type TaskKey = { id: string } | { ref: string };
export const taskKey = (idOrRef: string): Result<TaskKey, AppError> => {
  const id = taskIdInputSchema.safeParse(idOrRef);
  if (id.success) return ok({ id: id.data });
  return /^[a-zA-Z]{2,6}-[1-9][0-9]*$/.test(idOrRef) ? ok({ ref: idOrRef.toUpperCase() }) : err(validation('Invalid task id or ref'));
};
export const matchesTask = (task: Task, key: TaskKey) => 'id' in key ? task.id === key.id : task.ref === key.ref;
export const checkTaskVersion = (task: Task, ifMatch: string | undefined, view: (task: Task) => Task): Result<true, AppError> => {
  if (ifMatch === undefined) return ok(true);
  if (!ifMatchSchema.safeParse(ifMatch).success) return err(validation('Invalid If-Match validator'));
  return ifMatch === `"${task.version}"` ? ok(true) : err(appError('precondition_failed', 'Task version has changed', { current: taskToWire(view(task)) }));
};
const COMPLETE_GRANT = { capability: 'task:complete', scope: 'tasks:complete' } as const;
const OPERATION_GRANTS = {
  update: { capability: 'task:update', scope: 'tasks:update' }, complete: COMPLETE_GRANT, cancel: COMPLETE_GRANT, reopen: COMPLETE_GRANT,
} as const satisfies Record<Operation, { capability: Capability; scope: ApiTokenScope }>;
export const liveActor = (ctx: Ctx, tenantId: string): Result<NonNullable<Ctx['identity']['actor']>, AppError> => {
  const actor = ctx.identity.actor;
  return !actor || actor.disabledAt !== null || actor.tenantId !== tenantId ? err(appError('forbidden', 'A live workspace actor is required')) : ok(actor);
};
export interface TaskPlan { rows: CatalogRow[]; before: CatalogRow[]; task: Task; action: string; jobs: JobRequest[] }
const taskSelection = (operation: Operation, idOrRef: string, patch: TaskUpdateInput) => ({ taskWrite: { idOrRef, externalRefs: patch.externalRefs ?? [],
  descendants: operation !== 'update' || patch.statusId !== undefined || patch.projectId !== undefined || patch.epicId !== undefined || patch.parentId !== undefined,
  tree: patch.projectId !== undefined || patch.parentId !== undefined || patch.position !== undefined },
  ...(operation !== 'update' || patch.statusId !== undefined || patch.projectId !== undefined ? { wipCounts: { idOrRef, projectId: patch.projectId === undefined ? null : decodePublicId('prj', patch.projectId) } } : {}) });

const wipWarnings = (snapshot: CatalogSnapshot, previousStatusId: string | undefined, task: Task): z.infer<typeof taskWarningSchema>[] => {
  if (task.parentId !== null || task.statusId === previousStatusId) return [];
  const status = snapshot.statuses.find((s) => s.id === task.statusId);
  const statusId = status === undefined ? null : encodePublicId('sts', status.id);
  if (status === undefined || status.wipLimit === null || statusId === null) return [];
  const count = 1 + (snapshot.wipCounts[task.statusId] ?? 0);
  return count > status.wipLimit ? [{ code: 'wip_exceeded', statusId, count, limit: status.wipLimit }] : [];
};

export const planTaskChange = (ctx: Ctx, operation: Operation, idOrRef: string, input: unknown, snapshot: CatalogSnapshot, at: string, ifMatch: string | undefined): Result<TaskPlan, AppError> => {
  const scope = authorizeTenant(ctx, OPERATION_GRANTS[operation].capability, OPERATION_GRANTS[operation].scope);
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const parsed = (operation === 'update' ? taskUpdateInputSchema : taskIntentInputSchema).safeParse(input);
  if (!parsed.success) return err(validation('Invalid task update', validationDetails(parsed.error)));
  const patch: TaskUpdateInput = parsed.data;
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  const current = snapshot.tasks.find((t) => t.deletedAt === null && matchesTask(t, key.value));
  if (!current || !allowsProject(ctx.identity.projectAccess, current.projectId)) return err(appError('not_found', 'Task not found'));
  const condition = checkTaskVersion(current, ifMatch, catalogTaskView(ctx, snapshot.projects));
  if (!condition.ok) return condition;
  const next = changedTask(ctx, current, parsed.data, snapshot, at, operation);
  if (!next.ok) return next;
  const descendants = taskDescendants(snapshot.cascadeTasks.filter((t) => t.deletedAt === null), current.id);
  const completing = next.value.statusCategory === 'completed' && current.statusCategory !== 'completed';
  if (parsed.data.cascade !== undefined && !completing) return err(validation('Cascade is only valid when completing a parent'));
  const open = descendants.filter((t) => !isTerminalCategory(t.statusCategory));
  if (completing && open.length > 0 && parsed.data.cascade === undefined) return err(appError('conflict', 'Task has open subtasks', { reason: 'open_subtasks' }));
  const rows: CatalogRow[] = [{ kind: 'task', value: next.value }];
  const before: CatalogRow[] = [{ kind: 'task', value: current }];
  const moving = current.projectId !== next.value.projectId;
  let nextRef = Number(next.value.ref.split('-')[1]) + 1;
  let lastRank = next.value.rank;
  for (const task of snapshot.taskTree) if (task.projectId === next.value.projectId && task.id !== current.id && task.rank > lastRank) lastRank = task.rank;
  for (const child of descendants) {
    const cascade = parsed.data.cascade !== undefined && !isTerminalCategory(child.statusCategory) ? parsed.data.cascade : 'update';
    if (!moving && cascade === 'update') continue;
    const category = cascade === 'complete' ? 'completed' : cascade === 'cancel' ? 'cancelled' : child.statusCategory;
    const status = moving || cascade !== 'update' ? chooseStatus(snapshot, next.value.projectId, category, cascade === 'update') : snapshot.statuses.find((s) => s.id === child.statusId);
    if (!status) return err(appError('not_found', 'Target project has no matching live status'));
    const timestamps = cascade === 'update' ? ok({ completedAt: child.completedAt, cancelledAt: child.cancelledAt }) : taskTransition(child.statusCategory, cascade, at, status.category);
    if (!timestamps.ok) return timestamps;
    const rank = moving ? generateKeyBetween(lastRank, null) : child.rank;
    lastRank = rank;
    const updated = { ...child, ...timestamps.value, projectId: next.value.projectId, statusId: status.id, statusCategory: status.category,
      sectionId: moving ? null : child.sectionId, rank, ref: moving ? next.value.ref.split('-')[0] + '-' + nextRef++ : child.ref,
      updatedAt: at, updatedByActorId: actor.value.id, version: child.version + 1 };
    rows.push({ kind: 'task-cascade', value: updated, advanceRefCounter: moving, ...(moving ? { causedBy: { kind: 'task' as const, id: current.id } } : {}) }); before.push({ kind: 'task-cascade', value: child });
  }
  if (next.value.epicId !== current.epicId || next.value.parentId !== current.parentId) inheritEpic(rows, before, descendants, next.value, at, actor.value.id);
  const treeRows = new Map(snapshot.taskTree.map((t) => [t.id, t]));
  for (const row of rows) if (row.kind === 'task' || row.kind === 'task-cascade') treeRows.set(row.value.id, row.value);
  const tree = patch.parentId !== undefined || patch.projectId !== undefined ? validateTaskTree([...treeRows.values()]) : ok(true);
  if (!tree.ok) return tree;
  const action = operation === 'update' && current.statusCategory !== next.value.statusCategory ? taskStatusAction(current.statusCategory, next.value.statusCategory) : operation;
  return ok({ rows, before, task: next.value, action, jobs: [] });
};

const taskOutput = (row: CatalogRow, view: (task: Task) => Task) => {
  if (row.kind !== 'task') throw new Error('Expected task plan');
  return { task: taskToWire(view(row.value)) };
};

export const recordingEvent = (plan: { audit: readonly { id: string }[] }, request: WriteRequest, view: (task: Task) => Task) => {
  const auditEventId = encodePublicId('aud', plan.audit[0]?.id);
  return (row: CatalogRow) => ({ ...taskOutput(row, view), ...(request.dryRun || auditEventId === null ? {} : { auditEventId }) });
};

export const writeTask = async (ctx: Ctx, operation: Operation, idOrRef: string, input: unknown, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: { task: ReturnType<typeof taskToWire> }) => StoredResponse) => {
  const scope = authorizeTenant(ctx, OPERATION_GRANTS[operation].capability, OPERATION_GRANTS[operation].scope);
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const parsed = (operation === 'update' ? taskUpdateInputSchema : taskIntentInputSchema).safeParse(input);
  if (!parsed.success) return err(validation('Invalid task update', validationDetails(parsed.error)));
  const condition = ifMatchSchema.optional().safeParse(request.ifMatch);
  if (!condition.success) return err(validation('Invalid If-Match validator'));
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  for (let attempt = 0; attempt < 128; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, taskSelection(operation, idOrRef, parsed.data));
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return guardTaskReplay(ctx, scope.value, deps, replay.value);
    const planned = planTaskChange(ctx, operation, idOrRef, parsed.data, snapshot, deps.clock.nowIso(), condition.data);
    if (!planned.ok) return planned;
    const plan = { ...planCatalog(scope.value, planned.value.rows, planned.value.before, planned.value.action, deps),
      redacted: redactedTaskChanges(ctx, snapshot.projects, [...planned.value.rows, ...planned.value.before]) };
    const warnings = wipWarnings(snapshot, snapshot.tasks.find((t) => t.id === planned.value.task.id)?.statusId, planned.value.task);
    const recorded = recordingEvent(plan, request, changedTaskView(ctx, snapshot.projects, plan.redacted));
    const output = (row: CatalogRow) => ({ ...recorded(row), ...(warnings.length === 0 ? {} : { warnings }) });
    const result = await executePlan(plan, request, output, serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return guardReplayedTaskWrite(ctx, scope.value, deps, result);
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
