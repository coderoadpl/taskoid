import { appError, encodePublicId, err, forbidden, ok, validation, validationDetails, type AppError, type Result, type Task } from '@taskoid/domain';
import { auditEventIdSchema, importedAuditInputSchema, importedAuditResultSchema, type ImportedAuditResult } from '@taskoid/contract';
import { authorizeTenant, mayOnProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import { isCatalogRetry, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type AppliedWrite, type ChangeSet, type DryRun, type StoredResponse, type WriteRequest } from '../write.js';
import { liveActor, matchesTask, taskKey } from './task-update.js';

const IMPORTED_AUDIT_ACTION = 'task.imported_audit';
const FUTURE_TOLERANCE_MS = 5 * 60_000;

const readableTask = (ctx: Ctx, snapshot: CatalogSnapshot, task: Task | undefined): Result<Task, AppError> => {
  const project = task && snapshot.projects.find((p) => p.id === task.projectId && p.deletedAt === null);
  const sensitiveHidden = project?.sensitivity === 'sensitive' && ctx.identity.scopes?.includes('sensitive:read') === false;
  if (!task || !project || !mayOnProject(ctx, 'task:read', task.projectId) || sensitiveHidden) return err(appError('not_found', 'Task not found'));
  return mayOnProject(ctx, 'task:update', task.projectId) ? ok(task) : err(forbidden('Cannot record imported history on this task'));
};

export const recordImportedAudit = async (ctx: Ctx, idOrRef: string, input: unknown, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: ImportedAuditResult) => StoredResponse): Promise<Result<AppliedWrite | DryRun<ImportedAuditResult>, AppError>> => {
  const scope = authorizeTenant(ctx, 'task:update');
  if (!scope.ok) return scope;
  if (ctx.identity.staffRole !== 'owner' && ctx.identity.staffRole !== 'admin') return err(forbidden('Only a workspace owner or admin may record imported history'));
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const parsed = importedAuditInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid imported audit events', validationDetails(parsed.error)));
  if (request.ifMatch !== undefined) return err(validation('If-Match is not supported on imported audit events'));
  const key = taskKey(idOrRef);
  if (!key.ok) return key;
  const latest = Date.parse(deps.clock.nowIso()) + FUTURE_TOLERANCE_MS;
  if (parsed.data.events.some((event) => Date.parse(event.at) > latest)) return err(validation('An imported event cannot be dated in the future'));
  for (let attempt = 0; attempt < 32; attempt++) {
    const located = await deps.catalog.snapshot(scope.value, { taskWrite: { idOrRef, externalRefs: [] } });
    const target = readableTask(ctx, located, located.tasks.find((t) => t.deletedAt === null && matchesTask(t, key.value)));
    if (!target.ok) return target;
    const taskId = encodePublicId('tsk', target.value.id) ?? '';
    const snapshot = await deps.catalog.snapshot(scope.value, { taskWrite: { idOrRef, externalRefs: [] }, importedAudit: { taskId } });
    const task = readableTask(ctx, snapshot, snapshot.tasks.find((t) => t.deletedAt === null && t.id === target.value.id));
    if (!task.ok) return task;
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const known = new Set(snapshot.importedAuditSourceIds);
    const fresh = parsed.data.events.filter((event) => !known.has(event.sourceId));
    const audit = fresh.map((event) => ({
      id: deps.ids.nextId(), entityType: 'comment', entityId: taskId, action: IMPORTED_AUDIT_ACTION, at: new Date(event.at).toISOString(), source: 'import' as const,
      changes: [{ field: 'taskId', before: null, after: taskId }, { field: 'sourceId', before: null, after: event.sourceId }, { field: 'text', before: null, after: event.text }, { field: 'metadata', before: null, after: event.metadata }],
    }));
    const data = importedAuditResultSchema.parse({
      taskId, skipped: parsed.data.events.filter((event) => known.has(event.sourceId)).map((event) => event.sourceId),
      recorded: fresh.map((event, index) => ({ sourceId: event.sourceId, auditId: auditEventIdSchema.parse(encodePublicId('aud', audit[index]?.id)) })),
    });
    if (audit.length === 0) {
      if (request.dryRun) return ok({ dryRun: true, result: data, changes: [], warnings: [] });
      const receipt = await deps.catalog.recordReceipt(scope.value, snapshot.revision, [], request, serialize(data));
      if (!isCatalogRetry(receipt)) return receipt;
      continue;
    }
    const plan: ChangeSet<CatalogRow> = { tenantId: scope.value, result: { kind: 'task', value: task.value }, rows: [], audit, auditOnly: true };
    const result = await executePlan(plan, request, () => data, serialize,
      (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
