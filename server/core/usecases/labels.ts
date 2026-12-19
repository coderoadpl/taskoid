import { appError, decodePublicId, err, generateKeyBetween, labelSchema, labelUpdateSchema, newLabelSchema, ok, validation, validationDetails } from '@taskoid/domain';
import { emptyProjectInputSchema, encodeCursor, labelIdSchema, labelToWire, pageQuerySchema } from '@taskoid/contract';
import { authorizeTenant, listedTokenDenial } from '../authorize.js';
import type { Ctx } from '../context.js';
import { checkCatalogCondition, applyCatalog, isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type catalogWire } from '../project-catalog.js';
import type { StoredResponse, WriteRequest } from '../write.js';

export const listLabels = async (ctx: Ctx, input: unknown, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, 'label:read');
  if (!scope.ok) return scope;
  const page = pageQuerySchema.safeParse(input);
  if (!page.success) return err(validation('Invalid label query'));
  const rows = await deps.catalog.listLabels(scope.value, page.data);
  const items = rows.slice(0, page.data.limit);
  const last = items.at(-1);
  return ok({ items: items.map(labelToWire), nextCursor: rows.length > items.length && last ? encodeCursor(last) : null });
};
export const getLabel = async (ctx: Ctx, id: string, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, 'label:read');
  if (!scope.ok) return scope;
  if (!labelIdSchema.safeParse(id).success) return err(validation('Invalid label id'));
  const label = await deps.catalog.findLabel(scope.value, decodePublicId('lbl', id) ?? '');
  return label ? ok(labelToWire(label)) : err(appError('not_found', 'Label not found'));
};
export const writeLabel = async (ctx: Ctx, command: 'create' | 'update' | 'delete' | 'restore', id: string | null, input: unknown, deps: CatalogDeps,
  request: WriteRequest, serialize: (data: ReturnType<typeof catalogWire>) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'label:write');
  if (!scope.ok) return scope;
  const listed = listedTokenDenial(ctx, 'change workspace-wide labels');
  if (listed) return err(listed);
  const actor = ctx.identity.actor;
  if (!actor || actor.disabledAt !== null || actor.tenantId !== scope.value) return err(appError('forbidden', 'A live workspace actor is required'));
  if (command === 'delete' && ctx.identity.actor?.kind === 'agent') return err(appError('proposal_required', 'Deleting a label requires a human-approved proposal'));
  const parsed = command === 'create' ? newLabelSchema.safeParse(input) : command === 'update' ? labelUpdateSchema.safeParse(input) : emptyProjectInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid label', validationDetails(parsed.error)));
  const uuid = id === null ? deps.ids.nextId() : decodePublicId('lbl', id);
  if (!uuid) return err(validation('Invalid label id'));
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, command === 'delete' ? { taskLabelId: uuid } : command === 'restore' ? { trashedLabelId: uuid } : {});
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const before = snapshot.labels.find((l) => l.id === uuid && (command === 'restore' ? l.deletedAt !== null : l.deletedAt === null));
    if (command !== 'create' && !before) return err(appError('not_found', command === 'restore' ? 'Label not found in the trash' : 'Label not found'));
    const liveRanks = snapshot.labels.filter((l) => l.deletedAt === null && l.id !== uuid).map((l) => l.rank).sort();
    if (before) {
      const condition = checkCatalogCondition({ kind: 'label', value: before }, request);
      if (!condition.ok) return condition;
    }
    const at = deps.clock.nowIso();
    const value = labelSchema.parse({ ...before, ...parsed.data, id: uuid, tenantId: scope.value, workspaceId: snapshot.workspaceId,
      rank: before && !liveRanks.includes(before.rank) ? before.rank : generateKeyBetween(liveRanks.at(-1) ?? null, null),
      createdAt: before?.createdAt ?? at, updatedAt: at, deletedAt: command === 'delete' ? at : null, version: (before?.version ?? 0) + 1,
    });
    if (command !== 'delete') {
      const nameExists = await deps.catalog.labelNameExists(scope.value, value.name, uuid, snapshot.revision);
      if (nameExists === null) continue;
      if (nameExists) return err(appError('conflict', 'Label name is already in use'));
    }
    const rows: CatalogRow[] = [{ kind: 'label', value }];
    const previous: CatalogRow[] = before ? [{ kind: 'label', value: before }] : [];
    if (command === 'delete') for (const task of snapshot.cascadeTasks.filter((t) => t.labelIds.includes(uuid) && t.deletedAt === null)) {
      previous.push({ kind: 'task-cascade', value: task });
      rows.push({ kind: 'task-cascade', value: { ...task, labelIds: task.labelIds.filter((l) => l !== uuid), updatedAt: at, updatedByActorId: actor.id, version: task.version + 1 } });
    }
    const plan = planCatalog(scope.value, rows, previous, command, deps);
    const result = await applyCatalog(plan, snapshot, deps, request, serialize);
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
