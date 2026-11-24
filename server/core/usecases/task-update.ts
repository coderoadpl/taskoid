import { appError, decodePublicId, err, isTerminalCategory, ok, taskSchema, taskStatusAction, taskTransition, validation, validationDetails, type AppError, type Result, type Task } from '@taskoid/domain';
import { ifMatchSchema, taskIdInputSchema, taskIntentInputSchema, taskToWire, taskUpdateInputSchema, type TaskUpdateInput } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import { catalogRank, isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import { taskDescendants, validateTaskTree } from './task-tree.js';

type Operation = 'update' | 'complete' | 'cancel' | 'reopen';
const chooseStatus = (snapshot: CatalogSnapshot, projectId: string, category: Task['statusCategory'], preferDefault: boolean) => snapshot.statuses
  .filter((s) => s.projectId === projectId && s.deletedAt === null && s.archivedAt === null && s.category === category)
  .sort((a, b) => (preferDefault ? Number(b.isDefault) - Number(a.isDefault) : 0) || (a.rank < b.rank ? -1 : 1))[0];

const changedTask = (ctx: Ctx, current: Task, patch: TaskUpdateInput, snapshot: CatalogSnapshot, at: string, operation: Operation): Result<Task, AppError> => {
  const projectId = patch.projectId === undefined ? current.projectId : decodePublicId('prj', patch.projectId);
  const project = snapshot.projects.find((p) => p.id === projectId && p.deletedAt === null && p.archivedAt === null);
  if (!project) return err(appError('not_found', 'Project not found'));
  const moving = project.id !== current.projectId;
  const category = operation === 'complete' ? 'completed' : operation === 'cancel' ? 'cancelled' : operation === 'reopen' ? 'unstarted' : current.statusCategory;
  const status = patch.statusId !== undefined
    ? snapshot.statuses.find((s) => s.id === decodePublicId('sts', patch.statusId) && s.projectId === project.id && s.deletedAt === null && s.archivedAt === null)
    : moving || operation !== 'update' ? chooseStatus(snapshot, project.id, category, moving && operation === 'update') : snapshot.statuses.find((s) => s.id === current.statusId);
  if (!status) return err(appError('not_found', 'Target project has no matching live status'));
  if (operation === 'complete' && status.category !== 'completed' || operation === 'cancel' && status.category !== 'cancelled' || operation === 'reopen' && isTerminalCategory(status.category)) return err(validation('Status does not match the task intent'));
  let timestamps = { completedAt: current.completedAt, cancelledAt: current.cancelledAt };
  if (status.category !== current.statusCategory || operation !== 'update') {
    if (isTerminalCategory(current.statusCategory) || isTerminalCategory(status.category)) {
      const permission = authorizeTenant(ctx, 'task:complete');
      if (!permission.ok) return permission;
    }
    const transition = taskTransition(current.statusCategory, operation === 'update' ? taskStatusAction(current.statusCategory, status.category) : operation, at);
    if (!transition.ok) return transition;
    timestamps = transition.value;
  }
  const sectionId = patch.sectionId === undefined ? moving ? null : current.sectionId : patch.sectionId === null ? null : decodePublicId('sec', patch.sectionId);
  if (sectionId !== null && !snapshot.sections.some((s) => s.id === sectionId && s.projectId === project.id && s.deletedAt === null && s.archivedAt === null)) return err(appError('not_found', 'Section not found'));
  const labelChange = patch.labelIds;
  const labelIds = labelChange === undefined ? current.labelIds : Array.isArray(labelChange) ? labelChange.map((id) => decodePublicId('lbl', id))
    : [...new Set([...current.labelIds, ...(labelChange.add ?? []).map((id) => decodePublicId('lbl', id))])].filter((id) => !(labelChange.remove ?? []).some((remove) => decodePublicId('lbl', remove) === id));
  if (labelIds.some((id) => !snapshot.labels.some((l) => l.id === id && l.deletedAt === null))) return err(appError('not_found', 'Label not found'));
  const assigneeActorId = patch.assigneeActorId === undefined ? current.assigneeActorId : patch.assigneeActorId === null ? null : decodePublicId('act', patch.assigneeActorId);
  if (patch.assigneeActorId != null && !snapshot.actors.some((a) => a.id === assigneeActorId && a.disabledAt === null)) return err(appError('not_found', 'Assignee not found'));
  const parentId = patch.parentId === undefined ? current.parentId : patch.parentId === null ? null : decodePublicId('tsk', patch.parentId);
  const position = patch.position;
  const rank = position !== undefined || moving ? catalogRank(snapshot.taskTree.filter((t) => t.projectId === project.id), current.id, {
    before: position?.after === undefined ? undefined : decodePublicId('tsk', position.after) ?? undefined,
    after: position?.before === undefined ? undefined : decodePublicId('tsk', position.before) ?? undefined,
  }) : ok(current.rank);
  if (!rank.ok) return rank;
  const next = taskSchema.safeParse({ ...current, ...patch, ...timestamps, projectId: project.id, statusId: status.id, statusCategory: status.category,
    sectionId, parentId, labelIds, assigneeActorId, rank: rank.value, ref: moving ? `${project.key}-${snapshot.refNumbers[project.id] ?? 1}` : current.ref,
    updatedAt: at, updatedByActorId: ctx.identity.actor?.id, version: current.version + 1 });
  if (!next.success) return err(validation('Invalid task update', validationDetails(next.error)));
  if (next.data.externalRefs.some((ref) => snapshot.externalRefOwners.some((r) => r.taskId !== current.id && r.source === ref.source && r.id === ref.id))) return err(appError('conflict', 'External reference belongs to another task'));
  return ok(next.data);
};

export const writeTask = async (ctx: Ctx, operation: Operation, idOrRef: string, input: unknown, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: { task: ReturnType<typeof taskToWire> }) => StoredResponse) => {
  const scope = authorizeTenant(ctx, operation === 'update' ? 'task:update' : 'task:complete');
  if (!scope.ok) return scope;
  const actor = ctx.identity.actor;
  if (!actor || actor.disabledAt !== null || actor.tenantId !== scope.value) return err(appError('forbidden', 'A live workspace actor is required'));
  const parsed = (operation === 'update' ? taskUpdateInputSchema : taskIntentInputSchema).safeParse(input);
  if (!parsed.success) return err(validation('Invalid task update', validationDetails(parsed.error)));
  const patch: TaskUpdateInput = parsed.data;
  const condition = ifMatchSchema.optional().safeParse(request.ifMatch);
  if (!condition.success) return err(validation('Invalid If-Match validator'));
  const id = taskIdInputSchema.safeParse(idOrRef);
  if (!id.success && !/^[a-zA-Z]{2,6}-[1-9][0-9]*$/.test(idOrRef)) return err(validation('Invalid task id or ref'));
  for (let attempt = 0; attempt < 128; attempt++) {
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const snapshot = await deps.catalog.snapshot(scope.value, { taskWrite: { idOrRef, externalRefs: patch.externalRefs ?? [] } });
    const current = snapshot.tasks.find((t) => t.deletedAt === null && (id.success ? t.id === id.data : t.ref === idOrRef.toUpperCase()));
    if (!current) return err(appError('not_found', 'Task not found'));
    if (condition.data !== undefined && condition.data !== `"${current.version}"`) return err(appError('precondition_failed', 'Task version has changed', { current: taskToWire(current) }));
    const at = deps.clock.nowIso();
    const next = changedTask(ctx, current, parsed.data, snapshot, at, operation);
    if (!next.ok) return next;
    const descendants = taskDescendants(snapshot.tasks, current.id);
    const completing = next.value.statusCategory === 'completed' && current.statusCategory !== 'completed';
    const open = descendants.filter((t) => !isTerminalCategory(t.statusCategory));
    if (completing && open.length > 0 && parsed.data.cascade === undefined) return err(appError('conflict', 'Task has open subtasks', { reason: 'open_subtasks' }));
    const rows: CatalogRow[] = [{ kind: 'task', value: next.value }];
    const before: CatalogRow[] = [{ kind: 'task', value: current }];
    const moving = current.projectId !== next.value.projectId;
    const working = structuredClone(snapshot);
    working.tasks = working.tasks.map((t) => t.id === current.id ? next.value : t);
    working.taskTree = working.taskTree.map((t) => t.id === current.id ? next.value : t);
    working.refNumbers[next.value.projectId] = Number(next.value.ref.split('-')[1]) + 1;
    for (const child of descendants) {
      const cascade = parsed.data.cascade !== undefined && !isTerminalCategory(child.statusCategory) ? parsed.data.cascade : 'update';
      if (!moving && cascade === 'update') continue;
      const updated = changedTask(ctx, child, moving ? { projectId: taskToWire(next.value).projectId } : {}, working, at, cascade);
      if (!updated.ok) return updated;
      rows.push({ kind: 'task', value: updated.value }); before.push({ kind: 'task', value: child });
      working.tasks = working.tasks.map((t) => t.id === child.id ? updated.value : t);
      working.taskTree = working.taskTree.map((t) => t.id === child.id ? updated.value : t);
      working.refNumbers[updated.value.projectId] = Number(updated.value.ref.split('-')[1]) + 1;
    }
    const tree = validateTaskTree(working.taskTree);
    if (!tree.ok) return tree;
    const action = operation === 'update' && current.statusCategory !== next.value.statusCategory ? taskStatusAction(current.statusCategory, next.value.statusCategory) : operation;
    const plan = planCatalog(scope.value, rows, before, action, deps);
    for (const event of plan.audit) {
      const row = rows.find((r) => r.kind === 'task' && taskToWire(r.value).id === event.entityId);
      const previous = before.find((r) => r.kind === 'task' && taskToWire(r.value).id === event.entityId);
      if (row?.kind !== 'task' || previous?.kind !== 'task' || row.value.statusCategory === previous.value.statusCategory) continue;
      const intent = taskStatusAction(previous.value.statusCategory, row.value.statusCategory);
      event.action = intent === 'complete' ? 'task.completed' : intent === 'cancel' ? 'task.cancelled' : intent === 'reopen' ? 'task.reopened' : 'task.update';
    }
    const result = await executePlan(plan, request, (row) => {
      if (row.kind !== 'task') throw new Error('Expected task plan');
      return { task: taskToWire(row.value) };
    }, serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
