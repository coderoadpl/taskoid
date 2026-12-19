import { allowsProject, appError, err, generateKeyBetween, ok, taskSchema, validation, validationDetails, type AppError, type Result, type Task } from '@taskoid/domain';
import { emptyProjectInputSchema, type taskToWire } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import { catalogTaskView, redactedTaskChanges } from '../sensitive.js';
import type { Ctx } from '../context.js';
import { trashPurgeJob } from '../jobs.js';
import { isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import { checkTaskVersion, chooseStatus, liveActor, matchesTask, recordingEvent, taskKey, type TaskPlan } from './task-update.js';
import { rootOf, taskDescendants, validateTaskTree } from './task-tree.js';
import { guardReplayedTaskWrite, guardTaskReplay } from '../task-replay.js';

export const planTaskDelete = (ctx: Ctx, idOrRef: string, snapshot: CatalogSnapshot, at: string, ifMatch: string | undefined, deletionId: string): Result<TaskPlan, AppError> => {
  const scope = authorizeTenant(ctx, 'task:delete', 'tasks:delete');
  if (!scope.ok) return scope;
  if (ctx.identity.actor?.kind === 'agent') return err(appError('proposal_required', 'Deleting a task requires a human-approved proposal', { hint: 'Ask a workspace member to delete the task; Plans arrive in M4.' }));
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  const live = snapshot.tasks.filter((t) => t.deletedAt === null);
  const current = live.find((t) => matchesTask(t, key.value));
  if (!current || !allowsProject(ctx.identity.projectAccess, current.projectId)) return err(appError('not_found', 'Task not found'));
  const condition = checkTaskVersion(current, ifMatch, catalogTaskView(ctx, snapshot.projects));
  if (!condition.ok) return condition;
  const removed = [current, ...taskDescendants(live, current.id)];
  const trashed = removed.map((task) => ({ ...task, deletedAt: at, deletionId, updatedAt: at, updatedByActorId: actor.value.id, version: task.version + 1 }));
  const rows: CatalogRow[] = trashed.map((value) => ({ kind: 'task', value }));
  return ok({ rows, before: removed.map((value) => ({ kind: 'task', value })), task: trashed[0] ?? current, action: 'delete', jobs: [trashPurgeJob(at)] });
};

const restoredStatus = (snapshot: CatalogSnapshot, task: Task) => {
  const kept = snapshot.statuses.find((s) => s.id === task.statusId && s.projectId === task.projectId && s.deletedAt === null);
  return kept ?? chooseStatus(snapshot, task.projectId, task.statusCategory, true)
    ?? snapshot.statuses.find((s) => s.projectId === task.projectId && s.deletedAt === null && s.archivedAt === null && s.isDefault);
};

export const planTaskRestore = (ctx: Ctx, idOrRef: string, snapshot: CatalogSnapshot, at: string, ifMatch: string | undefined): Result<TaskPlan, AppError> => {
  const scope = authorizeTenant(ctx, 'task:delete', 'tasks:delete');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  const trashed = snapshot.tasks.filter((t) => t.deletedAt !== null);
  const target = 'id' in key.value ? snapshot.tasks.find((t) => matchesTask(t, key.value))
    : trashed.filter((t) => matchesTask(t, key.value)).sort((a, b) => (b.deletedAt ?? '').localeCompare(a.deletedAt ?? ''))[0];
  if (!target || !allowsProject(ctx.identity.projectAccess, target.projectId)) return err(appError('not_found', 'Task not found in the trash'));
  if (target.deletedAt === null) return err(appError('conflict', 'Task is not in the trash', { reason: 'not_trashed' }));
  const condition = checkTaskVersion(target, ifMatch, catalogTaskView(ctx, snapshot.projects));
  if (!condition.ok) return condition;
  const project = snapshot.projects.find((p) => p.id === target.projectId && p.deletedAt === null);
  if (!project) return err(appError('conflict', 'The task project was deleted; restore the project first', { reason: 'project_deleted' }));
  const liveTree = new Map(snapshot.taskTree.map((t) => [t.id, t]));
  if (target.parentId !== null && !liveTree.has(target.parentId)) return err(appError('conflict', 'The parent task is still in the trash; restore it first', { reason: 'parent_trashed' }));
  const group = target.deletionId === null ? [target] : [target, ...taskDescendants(trashed.filter((t) => t.deletionId === target.deletionId), target.id)];
  const takenRefs = new Set(snapshot.taskTree.flatMap((t) => t.ref ?? []));
  const takenRanks = new Set(snapshot.taskTree.filter((t) => t.projectId === project.id).map((t) => t.rank));
  let lastRank = [...takenRanks].sort().at(-1) ?? null;
  let nextRef = snapshot.refNumbers[project.id] ?? 1;
  const labels = new Set(snapshot.labels.filter((l) => l.deletedAt === null).map((l) => l.id));
  const groupEpic = target.parentId !== null ? rootOf(snapshot.taskTree, target.parentId)?.epicId ?? null
    : target.epicId !== null && snapshot.epicStates.some((e) => e.id === target.epicId && e.deletedAt === null) ? target.epicId : null;
  const restored: Task[] = [];
  for (const task of group) {
    const status = restoredStatus(snapshot, task);
    if (!status) return err(appError('conflict', 'The task project has no live status to restore into', { reason: 'no_status' }));
    const ref = takenRefs.has(task.ref) || !task.ref.startsWith(project.key + '-') ? `${project.key}-${nextRef++}` : task.ref;
    takenRefs.add(ref);
    const rank = takenRanks.has(task.rank) ? generateKeyBetween(lastRank, null) : task.rank;
    takenRanks.add(rank);
    if (lastRank === null || rank > lastRank) lastRank = rank;
    const sameCategory = status.category === task.statusCategory;
    const value = taskSchema.safeParse({ ...task, statusId: status.id, statusCategory: status.category,
      completedAt: sameCategory ? task.completedAt : status.category === 'completed' ? at : null,
      cancelledAt: sameCategory ? task.cancelledAt : status.category === 'cancelled' ? at : null,
      sectionId: task.sectionId !== null && snapshot.sections.some((s) => s.id === task.sectionId && s.projectId === project.id && s.deletedAt === null) ? task.sectionId : null,
      labelIds: task.labelIds.filter((id) => labels.has(id)), ref, rank, epicId: groupEpic,
      deletedAt: null, deletionId: null, updatedAt: at, updatedByActorId: actor.value.id, version: task.version + 1 });
    if (!value.success) return err(validation('Task cannot be restored', validationDetails(value.error)));
    restored.push(value.data);
  }
  const tree = validateTaskTree([...liveTree.values(), ...restored]);
  if (!tree.ok) return tree;
  const result = restored[0];
  if (!result) return err(appError('not_found', 'Task not found in the trash'));
  return ok({ rows: restored.map((value) => ({ kind: 'task', value, epicLink: 'keep' })), before: group.map((value) => ({ kind: 'task', value })), task: result, action: 'restore', jobs: [] });
};

type TrashOperation = 'delete' | 'restore';
export const trashTask = async (ctx: Ctx, operation: TrashOperation, idOrRef: string, input: unknown, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: { task: ReturnType<typeof taskToWire> }) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'task:delete', 'tasks:delete');
  if (!scope.ok) return scope;
  const parsed = emptyProjectInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Expected an empty object', validationDetails(parsed.error)));
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, { taskBulk: operation === 'delete' ? { live: [idOrRef], trashed: [], externalRefs: [] } : { live: [idOrRef], trashed: [idOrRef], externalRefs: [] } });
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return guardTaskReplay(ctx, scope.value, deps, replay.value);
    const at = deps.clock.nowIso();
    const planned = operation === 'delete' ? planTaskDelete(ctx, idOrRef, snapshot, at, request.ifMatch, deps.ids.nextId()) : planTaskRestore(ctx, idOrRef, snapshot, at, request.ifMatch);
    if (!planned.ok) return planned;
    const plan = { ...planCatalog(scope.value, planned.value.rows, planned.value.before, planned.value.action, deps), jobs: planned.value.jobs,
      redacted: redactedTaskChanges(ctx, snapshot.projects, [...planned.value.rows, ...planned.value.before]) };
    const result = await executePlan(plan, request, recordingEvent(plan, request, catalogTaskView(ctx, snapshot.projects)), serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return guardReplayedTaskWrite(ctx, scope.value, deps, result);
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
