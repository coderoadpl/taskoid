import { rootOf, validateTaskTree } from './task-tree.js';
import { checkEpicLink, subtaskEpicError } from './epic-links.js';
import {
  allowsProject, appError, decodePublicId, err, generateKeyBetween, newTaskSchema, ok, taskSchema, validation, validationDetails,
  type AppError, type QuickAddMetadata, type Result, type Task,
} from '@taskoid/domain';
import { labelToWire, encodeCursor, pageQuerySchema, taskCreateInputSchema, taskListItem, tasksFilterSchema, taskToWire } from '@taskoid/contract';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import { authorizeTenant, mayWithToken } from '../authorize.js';
import { catalogTaskView, projectTaskView, redactedTaskChanges } from '../sensitive.js';
import { readTaskWithRelations, summarizeBlockers, taskBlockers } from './task-relations.js';
import { guardReplayedTaskWrite, guardTaskReplay } from '../task-replay.js';
import type { Ctx } from '../context.js';
import type { TaskRepository } from '../ports.js';
import { isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';

export interface TaskDeps extends CatalogDeps { tasks: TaskRepository }
export const listTasks = async (ctx: Ctx, input: unknown, deps: TaskDeps) => {
  const scope = authorizeTenant(ctx, 'task:read');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('tasks:read') === false) return err(appError('forbidden', 'The token cannot read tasks'));
  const projectAccess = ctx.identity.projectAccess;
  const query = tasksFilterSchema.safeParse(input);
  const page = pageQuerySchema.safeParse(input);
  if (!query.success || !page.success) return err(validation('Invalid task query'));
  const result = await deps.tasks.listPageByTenant(scope.value, { ...page.data,
    ...(projectAccess?.mode === 'listed' ? { allowedProjectIds: projectAccess.projectIds } : {}),
    projectId: query.data.projectId ? decodePublicId('prj', query.data.projectId) ?? undefined : undefined,
    epicId: query.data.epicId ? decodePublicId('epc', query.data.epicId) ?? undefined : undefined,
    statusId: query.data.statusId ? decodePublicId('sts', query.data.statusId) ?? undefined : undefined,
    labelId: query.data.labelId ? decodePublicId('lbl', query.data.labelId) ?? undefined : undefined,
    dueFrom: query.data.dueFrom, dueTo: query.data.dueTo, deadlineFrom: query.data.deadlineFrom, deadlineTo: query.data.deadlineTo,
    hasDue: query.data.hasDue === undefined ? undefined : query.data.hasDue === 'true', open: query.data.open === undefined ? undefined : query.data.open === 'true',
  });
  const blockers = await taskBlockers(scope.value, ctx, result.items.map((task) => task.id), deps.tasks);
  const view = await projectTaskView(ctx, scope.value, result.items.map((task) => task.projectId), deps.catalog);
  return ok({ items: result.items.map((task) => ({ ...taskListItem(view(task)), ...(blockers.get(task.id) ?? { openBlockerCount: 0, openBlockerRef: null }) })), nextCursor: result.next === null ? null : encodeCursor(result.next) });
};
export const getTask = async (ctx: Ctx, idOrRef: string, deps: TaskDeps) => {
  const scope = authorizeTenant(ctx, 'task:read');
  if (!scope.ok) return scope;
  const found = await readTaskWithRelations(scope.value, ctx, idOrRef, deps.tasks);
  if (!found.ok) return found;
  const { task, labels, relations } = found.value;
  const view = await projectTaskView(ctx, scope.value, [task.projectId], deps.catalog);
  return ok({ task: { ...taskToWire(view(task)), ...summarizeBlockers(relations) }, labels: labels.map(labelToWire), relations });
};
export const matchExternalRefs = (ctx: Ctx, snapshot: CatalogSnapshot, refs: readonly { source: string; id: string }[]): Result<Task | null, AppError> => {
  const named = (ref: { source: string; id: string }) => refs.some((r) => r.source === ref.source && r.id === ref.id);
  const live = snapshot.tasks.filter((t) => t.deletedAt === null && t.externalRefs.some(named));
  const owners = new Set([...snapshot.externalRefOwners.filter(named).map((owner) => owner.taskId), ...live.map((t) => t.id)]);
  const ownerProject = (taskId: string) => live.find((t) => t.id === taskId)?.projectId ?? snapshot.externalRefOwners.find((o) => o.taskId === taskId && o.projectId !== null)?.projectId ?? '';
  if ([...owners].some((taskId) => !allowsProject(ctx.identity.projectAccess, ownerProject(taskId)))) return err(appError('not_found', 'Task not found'));
  if (owners.size > 1) return err(appError('conflict', 'External refs identify different tasks'));
  const [owner] = owners;
  if (owner === undefined) return ok(null);
  const existing = live.find((t) => t.id === owner);
  if (existing) return ok(existing);
  return err(appError('conflict', 'External reference belongs to a task in the trash; restore that task instead', { reason: 'external_ref_trashed' }));
};
export const disclosableMatch = (ctx: Ctx, task: Task): Result<Task, AppError> => {
  if (!allowsProject(ctx.identity.projectAccess, task.projectId)) return err(appError('not_found', 'Task not found'));
  return mayWithToken(ctx, 'task:read') ? ok(task) : err(appError('conflict', 'A task with this external reference already exists', { reason: 'external_ref_exists' }));
};
export const planTask = (ctx: Ctx, input: unknown, snapshot: CatalogSnapshot, reads: { id: string; auditId: string; at: string }, quickAdd?: QuickAddMetadata): Result<ReturnType<typeof planCatalog>, AppError> => {
  const scope = authorizeTenant(ctx, 'task:write');
  if (!scope.ok) return scope;
  const parsed = taskCreateInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid task', validationDetails(parsed.error)));
  const wire = parsed.data;
  const actor = ctx.identity.actor;
  if (!actor || actor.disabledAt !== null || actor.tenantId !== scope.value) return err(appError('forbidden', 'A live workspace actor is required'));
  const project = snapshot.projects.find((p) => p.deletedAt === null && p.archivedAt === null && (wire.projectId ? p.id === decodePublicId('prj', wire.projectId) : p.isInbox));
  if (!project || !snapshot.workspaceId || !allowsProject(ctx.identity.projectAccess, project.id)) return err(appError('not_found', 'Project not found'));
  const status = snapshot.statuses.find((s) => s.projectId === project.id && s.deletedAt === null && s.archivedAt === null && (wire.statusId ? s.id === decodePublicId('sts', wire.statusId) : s.isDefault));
  if (!status) return err(appError('not_found', 'Status not found'));
  const sectionId = wire.sectionId === null ? null : decodePublicId('sec', wire.sectionId);
  if (wire.sectionId !== null && !snapshot.sections.some((s) => s.id === sectionId && s.projectId === project.id && s.deletedAt === null && s.archivedAt === null)) return err(appError('not_found', 'Section not found'));
  const labelIds = wire.labelIds.map((id) => decodePublicId('lbl', id));
  if (labelIds.some((id) => !snapshot.labels.some((l) => l.id === id && l.deletedAt === null))) return err(appError('not_found', 'Label not found'));
  const assigneeActorId = wire.assigneeActorId === null ? null : decodePublicId('act', wire.assigneeActorId);
  if (wire.assigneeActorId !== null && !snapshot.actors.some((a) => a.id === assigneeActorId && a.disabledAt === null)) return err(appError('not_found', 'Assignee not found'));
  if (['completed', 'cancelled'].includes(status.category) && !wire.allowTerminal) return err(validation('Creating in a terminal status requires allowTerminal: true'));
  if (wire.completedAt !== undefined && (status.category !== 'completed' || Date.parse(wire.completedAt) > Date.parse(reads.at))) {
    return err(validation('completedAt requires a completed status and cannot be in the future'));
  }
  const parentId = wire.parentId === null ? null : decodePublicId('tsk', wire.parentId);
  if (wire.epicId !== undefined && parentId !== null) return err(subtaskEpicError());
  const explicitEpic = wire.epicId == null ? null : decodePublicId('epc', wire.epicId);
  if (explicitEpic !== null) {
    const link = checkEpicLink(snapshot, explicitEpic);
    if (!link.ok) return link;
  }
  const epicId = parentId === null ? explicitEpic : rootOf(snapshot.taskTree, parentId)?.epicId ?? null;
  const domain = newTaskSchema.parse({ ...wire, parentId, epicId, projectId: project.id, statusId: status.id, sectionId, labelIds, assigneeActorId });
  const at = reads.at;
  const value = taskSchema.parse({ ...domain, id: reads.id, tenantId: scope.value, workspaceId: snapshot.workspaceId,
    ref: `${project.key}-${snapshot.refNumbers[project.id] ?? 1}`, statusCategory: status.category,
    rank: generateKeyBetween(snapshot.lastTaskRanks[project.id] ?? null, null),
    createdBy: ctx.identity.userId, createdByActorId: actor.id, updatedByActorId: actor.id, createdAt: at, updatedAt: at, deletedAt: null,
    completedAt: status.category !== 'completed' ? null : wire.completedAt === undefined ? at : new Date(wire.completedAt).toISOString(),
    cancelledAt: status.category === 'cancelled' ? at : null, version: 1,
  });
  const tree = validateTaskTree([...snapshot.taskTree, value]);
  if (!tree.ok) return tree;
  return ok(planCatalog(scope.value, [{ kind: 'task', value, ...(quickAdd ? { quickAdd } : {}) }], [], 'create', { ids: { nextId: () => reads.auditId } }));
};
const expiredReceipt = (error: AppError) => error.code === 'conflict'
  && typeof error.details === 'object' && error.details !== null && 'reason' in error.details && error.details.reason === 'idempotency_receipt_retained';
export const addTask = async (ctx: Ctx, input: unknown, deps: TaskDeps, request: WriteRequest,
  serialize: (data: { task: ReturnType<typeof taskToWire> }) => StoredResponse, quickAdd?: QuickAddMetadata) => {
  const scope = authorizeTenant(ctx, 'task:write');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('tasks:create') === false) return err(appError('forbidden', 'The token cannot create tasks'));
  const actor = ctx.identity.actor;
  if (!actor || actor.disabledAt !== null || actor.tenantId !== scope.value) return err(appError('forbidden', 'A live workspace actor is required'));
  const parsed = taskCreateInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid task', validationDetails(parsed.error)));
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, { taskTree: parsed.data.parentId !== null, taskCreate: {
      projectId: parsed.data.projectId ? decodePublicId('prj', parsed.data.projectId) ?? undefined : undefined,
      labelIds: parsed.data.labelIds.map((id) => decodePublicId('lbl', id) ?? ''),
      assigneeActorId: parsed.data.assigneeActorId ? decodePublicId('act', parsed.data.assigneeActorId) : null,
      externalRefs: parsed.data.externalRefs,
    } });
    const replay = await deps.catalog.replay(scope.value, request);
    const match = matchExternalRefs(ctx, snapshot, parsed.data.externalRefs);
    if (!replay.ok) {
      if (!expiredReceipt(replay.error) || !match.ok || match.value === null) return replay;
      const disclosed = disclosableMatch(ctx, match.value);
      if (!disclosed.ok) return disclosed;
      const matchView = await projectTaskView(ctx, scope.value, [disclosed.value.projectId], deps.catalog);
      return ok({ response: serialize({ task: taskToWire(matchView(disclosed.value)) }), replayed: false });
    }
    if (replay.value) return guardTaskReplay(ctx, scope.value, deps, replay.value);
    if (!match.ok) return match;
    if (match.value) {
      const existing = disclosableMatch(ctx, match.value);
      if (!existing.ok) return existing;
      const matchView = await projectTaskView(ctx, scope.value, [existing.value.projectId], deps.catalog);
      const data = { task: taskToWire(matchView(existing.value)) };
      if (request.dryRun) return ok({ dryRun: true as const, result: data, changes: [], warnings: [] });
      const response = serialize(data);
      if (request.idempotencyKey === null) return ok({ response, replayed: false });
      const receipt = await deps.catalog.recordReceipt(scope.value, snapshot.revision, [data.task.id], request, response);
      if (isCatalogRetry(receipt)) continue;
      return guardReplayedTaskWrite(ctx, scope.value, deps, receipt);
    }
    const plan = planTask(ctx, parsed.data, snapshot, { id: deps.ids.nextId(), auditId: deps.ids.nextId(), at: deps.clock.nowIso() }, quickAdd);
    if (!plan.ok) return plan;
    const view = catalogTaskView(ctx, snapshot.projects);
    const output = (row: CatalogRow) => { if (row.kind !== 'task') throw new Error('Expected task plan'); return { task: taskToWire(view(row.value)) }; };
    const redacted = redactedTaskChanges(ctx, snapshot.projects, plan.value.rows);
    const result = await executePlan({ ...plan.value, redacted }, request, output, serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return guardReplayedTaskWrite(ctx, scope.value, deps, result);
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
