import { allowsProject, appError, decodePublicId, err, ok, type AppError, type Result } from '@taskoid/domain';
import { taskRelationFromWire } from '@taskoid/contract';
import { z } from 'zod';
import { mayWithToken } from './authorize.js';
import type { Ctx } from './context.js';
import type { CatalogDeps, CatalogSnapshot } from './project-catalog.js';
import { catalogHidesSensitive, readsSensitive } from './sensitive.js';
import { redactTaskFields } from './task-redaction.js';
import type { AppliedWrite } from './write.js';

const storedTaskSchema = z.looseObject({ id: z.string().startsWith('tsk_'), projectId: z.string().startsWith('prj_') });
type StoredTask = z.infer<typeof storedTaskSchema>;
const listSchema = z.array(z.unknown());
const objectSchema = z.record(z.string(), z.unknown());

const mapTasks = (value: unknown, visit: (task: StoredTask) => Readonly<Record<string, unknown>>): unknown => {
  const list = listSchema.safeParse(value);
  if (list.success) return list.data.map((item) => mapTasks(item, visit));
  const object = objectSchema.safeParse(value);
  if (!object.success) return value;
  const mapped = Object.fromEntries(Object.entries(object.data).map(([key, child]) => [key, mapTasks(child, visit)]));
  const task = storedTaskSchema.safeParse(mapped);
  return task.success ? visit(task.data) : mapped;
};

export const guardTaskReplay = async (ctx: Ctx, tenantId: string, deps: Pick<CatalogDeps, 'catalog'>, replay: AppliedWrite): Promise<Result<AppliedWrite, AppError>> => {
  const access = ctx.identity.projectAccess;
  const readsTasks = mayWithToken(ctx, 'task:read');
  if (readsTasks && readsSensitive(ctx) && access?.mode !== 'listed') return ok(replay);
  const body: unknown = JSON.parse(replay.response.body);
  const stored: StoredTask[] = [];
  mapTasks(body, (task) => { stored.push(task); return task; });
  if (stored.length === 0) return ok(replay);
  const ids = [...new Set(stored.map((task) => task.id))];
  const snapshot = await deps.catalog.snapshot(tenantId, { taskBulk: { live: ids, trashed: ids, externalRefs: [] } });
  const projectsOf = (task: StoredTask) => {
    const recorded = decodePublicId('prj', task.projectId) ?? '';
    const taskId = decodePublicId('tsk', task.id);
    return { recorded, current: snapshot.tasks.find((candidate) => candidate.id === taskId)?.projectId ?? recorded };
  };
  if (stored.some((task) => !allowsProject(access, projectsOf(task).current))) return err(appError('not_found', 'Task not found'));
  if (!readsTasks) return err(appError('conflict', 'This request was already applied; the token cannot read the stored task', { reason: 'already_applied' }));
  const hidden = (task: StoredTask) => Object.values(projectsOf(task)).some((projectId) => catalogHidesSensitive(ctx, snapshot.projects, projectId));
  if (!stored.some(hidden)) return ok(replay);
  const redacted = mapTasks(body, (task) => hidden(task) ? redactTaskFields(task) : task);
  return ok({ ...replay, response: { ...replay.response, body: JSON.stringify(redacted) } });
};

const isReplayed = (value: AppliedWrite | { dryRun: true }): value is AppliedWrite => 'replayed' in value && value.replayed;

export const guardReplayedTaskWrite = async <V extends AppliedWrite | { dryRun: true }>(ctx: Ctx, tenantId: string, deps: Pick<CatalogDeps, 'catalog'>,
  result: Result<V, AppError>): Promise<Result<V | AppliedWrite, AppError>> =>
  result.ok && isReplayed(result.value) ? guardTaskReplay(ctx, tenantId, deps, result.value) : result;

const missingEdge = () => err(appError('not_found', 'Task relation not found'));
const endpoint = (snapshot: CatalogSnapshot, id: string) => snapshot.relationEndpoints.find((row) => row.id === id);
const relationReceiptSchema = z.object({ data: z.object({ entity: z.unknown().optional(), relation: z.unknown().optional() }) });
export const guardTaskRelationReplay = async (ctx: Ctx, tenantId: string, deps: Pick<CatalogDeps, 'catalog'>, replay: AppliedWrite): Promise<Result<AppliedWrite, AppError>> => {
  const receipt = relationReceiptSchema.safeParse(JSON.parse(replay.response.body));
  const edge = receipt.success ? taskRelationFromWire(receipt.data.data.entity ?? receipt.data.data.relation) : null;
  if (!edge) return missingEdge();
  const snapshot = await deps.catalog.snapshot(tenantId, { relationWrite: { keys: [{ id: edge.fromTaskId }, { id: edge.toTaskId }], relationId: edge.id, includeTrashed: true } });
  const from = endpoint(snapshot, edge.fromTaskId);
  const to = endpoint(snapshot, edge.toTaskId);
  if (!from || !to || !allowsProject(ctx.identity.projectAccess, from.projectId) || !allowsProject(ctx.identity.projectAccess, to.projectId)) return missingEdge();
  if (!mayWithToken(ctx, 'task:read')) return err(appError('conflict', 'This request was already applied; the token cannot read the stored relation', { reason: 'already_applied' }));
  return ok(replay);
};

export const guardReplayedTaskRelationWrite = async <V extends AppliedWrite | { dryRun: true }>(ctx: Ctx, tenantId: string, deps: Pick<CatalogDeps, 'catalog'>,
  result: Result<V, AppError>): Promise<Result<V | AppliedWrite, AppError>> =>
  result.ok && isReplayed(result.value) ? guardTaskRelationReplay(ctx, tenantId, deps, result.value) : result;
