import { allowsProject, appError, decodePublicId, err, isOpenBlocker, normalizeTaskRelation, ok, sameTaskRelation, validateRelationGraph, validation, validationDetails,
  type AppError, type AuditEvent, type Result, type TaskRelation } from '@taskoid/domain';
import { emptyProjectInputSchema, taskRelationCreateInputSchema, taskRelationFromWire, taskRelationToWire, taskRelationView,
  type TaskRelationWriteResult } from '@taskoid/contract';
import { z } from 'zod';
import { authorizeTenant, mayOnProject, mayWithToken } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { TaskRepository } from '../ports.js';
import { isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type AppliedWrite, type StoredResponse, type WriteRequest } from '../write.js';
import { liveActor, taskKey } from './task-update.js';

const missingTask = () => err(appError('not_found', 'Task not found'));
const missingEdge = () => err(appError('not_found', 'Task relation not found'));
const stale = () => err(appError('conflict', 'The relation cannot be reverted in its current state', { reason: 'stale_revert' }));

type TaskKey = { id: string } | { ref: string };
const endpoint = (snapshot: CatalogSnapshot, key: TaskKey) => snapshot.relationEndpoints.find((row) =>
  'id' in key ? row.id === key.id : row.deletedAt === null && row.ref === key.ref);
const endpoints = (snapshot: CatalogSnapshot, edge: Pick<TaskRelation, 'fromTaskId' | 'toTaskId'>) => ({
  from: endpoint(snapshot, { id: edge.fromTaskId }), to: endpoint(snapshot, { id: edge.toTaskId }),
});
const canRead = (ctx: Ctx, task: { projectId: string }) => mayOnProject(ctx, 'task:read', task.projectId);
const canEdit = (ctx: Ctx, from: { projectId: string }) => mayOnProject(ctx, 'task:update', from.projectId)
  ? ok(true) : err(appError('forbidden', 'Cannot update relations from this task'));

const visibleRelations = async (ctx: Ctx, tenantId: string, taskId: string, tasks: TaskRepository) =>
  (await tasks.relations(tenantId, [taskId])).filter(({ other }) => canRead(ctx, other))
    .map(({ relation, other }) => taskRelationView(taskId, relation, other));

export const readTaskWithRelations = async (tenantId: string, ctx: Ctx, idOrRef: string, tasks: TaskRepository) => {
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  const found = await tasks.find(tenantId, key.value);
  if (!found || !canRead(ctx, found.task)) return missingTask();
  return ok({ ...found, relations: await visibleRelations(ctx, tenantId, found.task.id, tasks) });
};

export const readRelations = async (ctx: Ctx, idOrRef: string, deps: { tasks: TaskRepository }) => {
  const scope = authorizeTenant(ctx, 'task:read');
  if (!scope.ok) return scope;
  const result = await readTaskWithRelations(scope.value, ctx, idOrRef, deps.tasks);
  return result.ok ? ok({ relations: result.value.relations }) : result;
};

export const summarizeBlockers = (relations: readonly (Parameters<typeof isOpenBlocker>[0] & { task: { ref: string } })[]) => {
  const open = relations.filter(isOpenBlocker);
  return { openBlockerCount: open.length, openBlockerRef: open[0]?.task.ref ?? null };
};

export const taskBlockers = async (tenantId: string, ctx: Ctx, taskIds: readonly string[], tasks: TaskRepository) => {
  const byTask = new Map<string, ReturnType<typeof summarizeBlockers>>();
  for (const { taskId, other } of await tasks.relations(tenantId, taskIds, true)) {
    if (!canRead(ctx, other) || !isOpenBlocker({ kind: 'blocked_by', task: other })) continue;
    const entry = byTask.get(taskId) ?? { openBlockerCount: 0, openBlockerRef: other.ref };
    entry.openBlockerCount++;
    byTask.set(taskId, entry);
  }
  return byTask;
};

type Input = { id: string; kind: 'delete' } | { id: string; kind: Parameters<typeof normalizeTaskRelation>[0] };
const parseInput = (relationId: string | null, input: unknown): Result<Input, AppError> => {
  if (relationId === null) {
    const parsed = taskRelationCreateInputSchema.safeParse(input);
    if (!parsed.success) return err(validation('Invalid task relation', validationDetails(parsed.error)));
    const id = decodePublicId('tsk', parsed.data.taskId);
    return id === null ? err(validation('Invalid target task id')) : ok({ id, kind: parsed.data.kind });
  }
  const parsed = emptyProjectInputSchema.safeParse(input);
  const id = decodePublicId('rel', relationId);
  return parsed.success && id !== null ? ok({ id, kind: 'delete' }) : err(validation('Invalid relation ID or delete body'));
};

const relationRow = (value: TaskRelation, operation?: 'delete'): Extract<CatalogRow, { kind: 'task_relation' }> =>
  ({ kind: 'task_relation', value, ...(operation === undefined ? {} : { operation }) });
const addRelation = (ctx: Ctx, base: TaskKey, input: Exclude<Input, { kind: 'delete' }>, snapshot: CatalogSnapshot,
  record: Pick<TaskRelation, 'id' | 'createdAt' | 'createdByActorId'>) => {
  const requested = endpoint(snapshot, base);
  const other = endpoint(snapshot, { id: input.id });
  if (!requested || !other || requested.deletedAt !== null || other.deletedAt !== null || !canRead(ctx, requested) || !canRead(ctx, other) || !snapshot.workspaceId) return missingTask();
  const normalized = normalizeTaskRelation(input.kind, requested.id, other.id);
  if (!normalized.ok) return normalized;
  const allowed = canEdit(ctx, normalized.value.fromTaskId === requested.id ? requested : other);
  if (!allowed.ok) return allowed;
  const existing = snapshot.relations.find((edge) => sameTaskRelation(edge, normalized.value));
  if (existing) return ok({ row: relationRow(existing), duplicate: true });
  const graph = validateRelationGraph(normalized.value, snapshot.relations);
  return graph.ok ? ok({ row: relationRow({ ...record, ...normalized.value, workspaceId: snapshot.workspaceId }), duplicate: false }) : graph;
};

const removeRelation = (ctx: Ctx, base: TaskKey, relationId: string, snapshot: CatalogSnapshot) => {
  const requested = endpoint(snapshot, base);
  const edge = snapshot.relations.find((row) => row.id === relationId);
  if (!requested || !edge || (requested.id !== edge.fromTaskId && requested.id !== edge.toTaskId)) return missingEdge();
  const { from, to } = endpoints(snapshot, edge);
  if (!from || !to || from.deletedAt !== null || to.deletedAt !== null || !canRead(ctx, from) || !canRead(ctx, to)) return missingEdge();
  const allowed = canEdit(ctx, from);
  return allowed.ok ? ok({ row: relationRow(edge, 'delete'), duplicate: false }) : allowed;
};

export const writeTaskRelation = async (ctx: Ctx, idOrRef: string, relationId: string | null, body: unknown, deps: CatalogDeps,
  request: WriteRequest, serialize: (data: TaskRelationWriteResult) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'task:update');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('tasks:update') === false) return err(appError('forbidden', 'The token cannot update tasks'));
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  const parsed = parseInput(relationId, body);
  if (!parsed.ok) return parsed;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const input = parsed.value;
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, { relationWrite: input.kind === 'delete'
      ? { keys: [key.value], relationId: input.id }
      : { keys: [key.value, { id: input.id }], checkGraph: input.kind === 'blocks' || input.kind === 'blocked_by' } });
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const planned = input.kind === 'delete' ? removeRelation(ctx, key.value, input.id, snapshot)
      : addRelation(ctx, key.value, input, snapshot, { id: deps.ids.nextId(), createdByActorId: actor.value.id, createdAt: deps.clock.nowIso() });
    if (!planned.ok) return planned;
    const { row, duplicate } = planned.value;
    const plan = duplicate ? { tenantId: scope.value, result: row, rows: [], audit: [] }
      : planCatalog(scope.value, [row], input.kind === 'delete' ? [relationRow(row.value)] : [], input.kind === 'delete' ? 'delete' : 'create', deps);
    const result = await executePlan(plan, request, () => ({ relation: taskRelationToWire(row.value) }), serialize, (write) => duplicate
      ? deps.catalog.recordReceipt(scope.value, snapshot.revision, [row.value.id], request, write.response)
      : deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};

const deletedEdge = (event: AuditEvent) => taskRelationFromWire(Object.fromEntries(event.changes.map((change) => [change.field, change.before])));
export const taskRelationRevertSelection = (event: AuditEvent, id: string) => {
  const deleted = event.action === 'task_relation.delete' ? deletedEdge(event) : null;
  return { relationWrite: { relationId: id, keys: deleted ? [{ id: deleted.fromTaskId }, { id: deleted.toTaskId }] : [], checkGraph: deleted?.kind === 'blocks', includeTrashed: event.action === 'task_relation.create' } };
};

const revertReceiptSchema = z.object({ data: z.object({ entity: z.unknown() }) });
export const guardTaskRelationReplay = async (ctx: Ctx, tenantId: string, deps: Pick<CatalogDeps, 'catalog'>, replay: AppliedWrite): Promise<Result<AppliedWrite, AppError>> => {
  const receipt = revertReceiptSchema.safeParse(JSON.parse(replay.response.body));
  const edge = receipt.success ? taskRelationFromWire(receipt.data.data.entity) : null;
  if (!edge) return missingEdge();
  const snapshot = await deps.catalog.snapshot(tenantId, { relationWrite: { keys: [{ id: edge.fromTaskId }, { id: edge.toTaskId }], relationId: edge.id, includeTrashed: true } });
  const { from, to } = endpoints(snapshot, edge);
  if (!from || !to || !allowsProject(ctx.identity.projectAccess, from.projectId) || !allowsProject(ctx.identity.projectAccess, to.projectId)) return missingEdge();
  if (!mayWithToken(ctx, 'task:read')) return err(appError('conflict', 'This request was already applied; the token cannot read the stored relation', { reason: 'already_applied' }));
  return ok(replay);
};

export const planTaskRelationRevert = (ctx: Ctx, event: AuditEvent, id: string, snapshot: CatalogSnapshot,
  record: Pick<TaskRelation, 'createdAt' | 'createdByActorId'>) => {
  const current = snapshot.relations.find((edge) => edge.id === id);
  if (event.action === 'task_relation.create' && current) {
    const { from, to } = endpoints(snapshot, current);
    if (!from || !to || !canRead(ctx, from) || !canRead(ctx, to)) return stale();
    const allowed = canEdit(ctx, from);
    return allowed.ok ? ok({ rows: [relationRow(current, 'delete')], before: [relationRow(current)], jobs: [] }) : allowed;
  }
  const edge = event.action === 'task_relation.delete' ? deletedEdge(event) : null;
  if (current || !edge || edge.id !== id || edge.workspaceId !== snapshot.workspaceId || snapshot.relations.some((row) => sameTaskRelation(row, edge))) return stale();
  const { from, to } = endpoints(snapshot, edge);
  if (!from || !to || from.deletedAt !== null || to.deletedAt !== null || !canRead(ctx, from) || !canRead(ctx, to)) return stale();
  const allowed = canEdit(ctx, from);
  if (!allowed.ok) return allowed;
  const graph = validateRelationGraph(edge, snapshot.relations);
  return graph.ok ? ok({ rows: [relationRow({ ...edge, createdAt: record.createdAt, createdByActorId: record.createdByActorId })], before: [], jobs: [] }) : graph;
};
