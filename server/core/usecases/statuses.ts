import { isTerminalCategory, taskTransition, taskStatusAction, validationDetails, appError, decodePublicId, err, ok, validation, validateStatusSet, type Status } from '@taskoid/domain';
import { statusCreateInputSchema, statusUpdateInputSchema, statusDeleteInputSchema } from '@taskoid/contract';
import { authorizeTenant, reachesProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import { checkCatalogCondition, applyCatalog, catalogRank, isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type catalogWire } from '../project-catalog.js';
import type { StoredResponse, WriteRequest } from '../write.js';

export const writeStatus = async (ctx: Ctx, command: 'create' | 'update' | 'delete', id: string | null, input: unknown,
  deps: CatalogDeps, request: WriteRequest, serialize: (data: ReturnType<typeof catalogWire>) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'status:write');
  if (!scope.ok) return scope;
  if (command === 'delete' && ctx.identity.actor?.kind === 'agent') return err(appError('proposal_required', 'Deleting a status requires a human-approved proposal', { hint: 'Ask the workspace owner to delete the status; Plans arrive in M4.' }));
  const parsed = command === 'create' ? statusCreateInputSchema.safeParse(input) : command === 'update' ? statusUpdateInputSchema.safeParse(input) : statusDeleteInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid status', validationDetails(parsed.error)));
  const patch = parsed.data;
  const uuid = id === null ? deps.ids.nextId() : decodePublicId('sts', id);
  if (!uuid) return err(validation('Invalid status id'));
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, command === 'delete' ? { taskStatusId: uuid } : {});
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const before = snapshot.statuses.find((s) => s.id === uuid && s.deletedAt === null);
    if (command !== 'create' && (!before || !reachesProject(ctx, before.projectId))) return err(appError('not_found', 'Status not found'));
    if (before) {
      const condition = checkCatalogCondition({ kind: 'status', value: before }, request);
      if (!condition.ok) return condition;
    }
    const projectId = 'projectId' in patch ? decodePublicId('prj', patch.projectId) : before?.projectId;
    if (!projectId || !reachesProject(ctx, projectId) || !snapshot.projects.some((p) => p.id === projectId && p.deletedAt === null)) return err(appError('not_found', 'Project not found'));
    const statuses = snapshot.statuses.filter((s) => s.projectId === projectId);
    if ('position' in patch && patch.position !== undefined && ('before' in patch || 'after' in patch)) return err(validation('Do not mix position with legacy bounds'));
    const position = 'position' in patch ? patch.position : undefined;
    const lower = position?.after ?? ('before' in patch ? patch.before : undefined);
    const upper = position?.before ?? ('after' in patch ? patch.after : undefined);
    const anchors = { lower: lower ? decodePublicId('sts', lower) ?? undefined : undefined,
      upper: upper ? decodePublicId('sts', upper) ?? undefined : undefined };
    const rank = command === 'create' || 'position' in patch || 'before' in patch || 'after' in patch ? catalogRank(statuses, uuid, anchors) : ok(before?.rank ?? 'V');
    if (!rank.ok) return rank;
    const at = deps.clock.nowIso();
    const value: Status = {
      id: uuid, tenantId: scope.value, projectId, name: ('name' in patch ? patch.name : undefined) ?? before?.name ?? '',
      category: 'category' in patch ? patch.category : before?.category ?? 'unstarted',
      color: ('color' in patch ? patch.color : undefined) ?? before?.color ?? 'gray', rank: rank.value,
      isDefault: ('isDefault' in patch ? patch.isDefault : undefined) ?? before?.isDefault ?? false,
      wipLimit: 'wipLimit' in patch && patch.wipLimit !== undefined ? patch.wipLimit : before?.wipLimit ?? null,
      archivedAt: 'archived' in patch ? patch.archived ? at : null : before?.archivedAt ?? null,
      deletedAt: command === 'delete' ? at : null, createdAt: before?.createdAt ?? at, updatedAt: at, version: (before?.version ?? 0) + 1,
    };
    const rows: CatalogRow[] = [{ kind: 'status', value, ...(command === 'delete' ? { operation: 'delete' as const } : {}) }];
    const previous: CatalogRow[] = before ? [{ kind: 'status', value: before }] : [];
    if (value.isDefault && value.archivedAt === null && value.deletedAt === null) {
      for (const status of statuses.filter((s) => s.id !== uuid && s.isDefault && s.deletedAt === null)) {
        previous.push({ kind: 'status', value: status });
        rows.push({ kind: 'status', value: { ...status, isDefault: false, updatedAt: at, version: status.version + 1 } });
      }
    }
    const replacementId = 'replacementStatusId' in patch && patch.replacementStatusId ? decodePublicId('sts', patch.replacementStatusId) : undefined;
    if (replacementId && (replacementId === uuid || !statuses.some((s) => s.id === replacementId && s.deletedAt === null && s.archivedAt === null))) return err(validation('Replacement must be another live status in the same project'));
    if (command === 'delete' && before?.isDefault && replacementId) {
      const replacement = statuses.find((s) => s.id === replacementId);
      if (!replacement) return err(appError('not_found', 'Replacement status not found'));
      previous.push({ kind: 'status', value: replacement });
      rows.push({ kind: 'status', value: { ...replacement, isDefault: true, updatedAt: at, version: replacement.version + 1 } });
    }
    const resultingStatuses = statuses.filter((s) => !rows.some((r) => r.value.id === s.id));
    for (const row of rows) if (row.kind === 'status') resultingStatuses.push(row.value);
    const valid = validateStatusSet(resultingStatuses);
    if (!valid.ok) return valid;
    if (command === 'delete' && await deps.catalog.statusReferences(scope.value, uuid) > 0 && !replacementId) return err(appError('conflict', 'In-use status requires replacementStatusId; archive it instead'));
    const completingTaskIds = new Set<string>();
    if (command === 'delete' && replacementId) {
      const replacement = statuses.find((s) => s.id === replacementId);
      if (!replacement) return err(appError('not_found', 'Replacement status not found'));
      for (const task of snapshot.cascadeTasks.filter((t) => t.statusId === uuid && t.deletedAt === null)) {
        if (!ctx.identity.actor || ctx.identity.actor.disabledAt !== null) return err(appError('forbidden', 'A live workspace actor is required'));
        const transition = task.statusCategory === replacement.category ? ok({ completedAt: task.completedAt, cancelledAt: task.cancelledAt })
          : taskTransition(task.statusCategory, taskStatusAction(task.statusCategory, replacement.category), at, replacement.category);
        if (!transition.ok) return transition;
        if (task.statusCategory !== 'completed' && replacement.category === 'completed') completingTaskIds.add(task.id);
        previous.push({ kind: 'task-cascade', value: task });
        rows.push({ kind: 'task-cascade', value: { ...task, statusId: replacementId, statusCategory: replacement.category,
          ...transition.value,
          updatedAt: at, updatedByActorId: ctx.identity.actor.id, version: task.version + 1 } });
      }
    }
    const finalTasks = new Map(snapshot.taskTree.map((task) => [task.id, task]));
    for (const row of rows) if (row.kind === 'task-cascade') finalTasks.set(row.value.id, row.value);
    const remainingOpenAncestors = new Set<string>();
    for (const task of finalTasks.values()) if (!isTerminalCategory(task.statusCategory)) {
      let parentId = task.parentId;
      while (parentId !== null && !remainingOpenAncestors.has(parentId)) {
        remainingOpenAncestors.add(parentId);
        parentId = finalTasks.get(parentId)?.parentId ?? null;
      }
    }
    if ([...completingTaskIds].some((id) => remainingOpenAncestors.has(id))) return err(appError('conflict', 'Task has open subtasks', { reason: 'open_subtasks' }));
    const plan = planCatalog(scope.value, rows, previous, command === 'update' && 'archived' in patch ? patch.archived ? 'archive' : 'unarchive' : command, deps);
    const result = await applyCatalog(plan, snapshot, deps, request, serialize);
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Status order is changing; retry the request'));
};
