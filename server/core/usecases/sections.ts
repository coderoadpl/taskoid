import { validationDetails, appError, decodePublicId, err, ok, validation, type Section } from '@taskoid/domain';
import { sectionCreateInputSchema, sectionUpdateInputSchema, emptyProjectInputSchema } from '@taskoid/contract';
import { authorizeTenant, reachesProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import { checkCatalogCondition, applyCatalog, catalogRank, isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type catalogWire } from '../project-catalog.js';
import type { StoredResponse, WriteRequest } from '../write.js';

export const writeSection = async (ctx: Ctx, command: 'create' | 'update' | 'delete' | 'archive', id: string | null, input: unknown,
  deps: CatalogDeps, request: WriteRequest, serialize: (data: ReturnType<typeof catalogWire>) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'section:write');
  if (!scope.ok) return scope;
  const parsed = command === 'create' ? sectionCreateInputSchema.safeParse(input) : command === 'update' ? sectionUpdateInputSchema.safeParse(input) : emptyProjectInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid section', validationDetails(parsed.error)));
  const patch = parsed.data;
  const uuid = id === null ? deps.ids.nextId() : decodePublicId('sec', id);
  if (!uuid) return err(validation('Invalid section id'));
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, command === 'delete' ? { taskSectionId: uuid } : {});
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const before = snapshot.sections.find((s) => s.id === uuid && s.deletedAt === null);
    if (command !== 'create' && (!before || !reachesProject(ctx, before.projectId))) return err(appError('not_found', 'Section not found'));
    if (before) {
      const condition = checkCatalogCondition({ kind: 'section', value: before }, request);
      if (!condition.ok) return condition;
    }
    const projectId = 'projectId' in patch ? decodePublicId('prj', patch.projectId) : before?.projectId;
    if (!projectId || !reachesProject(ctx, projectId) || !snapshot.projects.some((p) => p.id === projectId && p.deletedAt === null)) return err(appError('not_found', 'Project not found'));
    if ('position' in patch && patch.position !== undefined && ('before' in patch || 'after' in patch)) return err(validation('Do not mix position with legacy bounds'));
    const position = 'position' in patch ? patch.position : undefined;
    const lower = position?.after ?? ('before' in patch ? patch.before : undefined);
    const upper = position?.before ?? ('after' in patch ? patch.after : undefined);
    const anchors = { lower: lower ? decodePublicId('sec', lower) ?? undefined : undefined,
      upper: upper ? decodePublicId('sec', upper) ?? undefined : undefined };
    const rank = command === 'create' || 'position' in patch || 'before' in patch || 'after' in patch ? catalogRank(snapshot.sections.filter((s) => s.projectId === projectId), uuid, anchors) : ok(before?.rank ?? 'V');
    if (!rank.ok) return rank;
    const at = deps.clock.nowIso();
    const value: Section = { id: uuid, tenantId: scope.value, projectId, name: ('name' in patch ? patch.name : undefined) ?? before?.name ?? '', rank: rank.value,
      archivedAt: command === 'archive' ? at : before?.archivedAt ?? null, deletedAt: command === 'delete' ? at : null,
      createdAt: before?.createdAt ?? at, updatedAt: at, version: (before?.version ?? 0) + 1 };
    const rows: CatalogRow[] = [{ kind: 'section', value, ...(command === 'delete' ? { operation: 'delete' as const } : {}) }];
    const previous: CatalogRow[] = before ? [{ kind: 'section', value: before }] : [];
    if (command === 'delete') for (const task of snapshot.cascadeTasks.filter((t) => t.sectionId === uuid && t.deletedAt === null)) {
      const actor = ctx.identity.actor;
      if (!actor || actor.disabledAt !== null || actor.tenantId !== scope.value) return err(appError('forbidden', 'A live workspace actor is required'));
      previous.push({ kind: 'task-cascade', value: task });
      rows.push({ kind: 'task-cascade', value: { ...task, sectionId: null, updatedAt: at, updatedByActorId: actor.id, version: task.version + 1 } });
    }
    const plan = planCatalog(scope.value, rows, previous, command, deps);
    const result = await applyCatalog(plan, snapshot, deps, request, serialize);
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Section order is changing; retry the request'));
};
