import { appError, commentSchema, decodePublicId, editCommentSchema, err, newCommentSchema, ok, validation, validationDetails,
  type Actor, type AppError, type AuditEvent, type Capability, type Comment, type Result } from '@taskoid/domain';
import { commentToWire, emptyProjectInputSchema, encodeCursor, pageQuerySchema, taskIdInputSchema, type commentWriteResultSchema } from '@taskoid/contract';
import { z } from 'zod';
import { authorizeTenant, isHumanWorkspaceOwner, mayOnProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import { daysBefore, TRASH_RETENTION_DAYS, trashPurgeJob } from '../jobs.js';
import type { CommentRepository, TaskRepository } from '../ports.js';
import { checkCatalogCondition, isCatalogRetry, planCatalog, type CatalogDeps, type CatalogSnapshot, type ProjectCatalog } from '../project-catalog.js';
import { catalogHidesSensitive, hidesSensitiveProject } from '../sensitive.js';
import { executePlan, type AppliedWrite, type StoredResponse, type WriteRequest } from '../write.js';
import { liveActor, taskKey } from './task-update.js';

const missingTask = () => err(appError('not_found', 'Task not found'));
const missingComment = () => err(appError('not_found', 'Comment not found'));
const canReadTask = (ctx: Ctx, projectId: string) => mayOnProject(ctx, 'task:read', projectId);
const row = (value: Comment) => ({ kind: 'comment', value } as const);

export const listComments = async (ctx: Ctx, ref: string, input: unknown,
  deps: { comments: CommentRepository; tasks: Pick<TaskRepository, 'find'>; catalog: Pick<ProjectCatalog, 'findProject'> }) => {
  const scope = authorizeTenant(ctx, 'comment:read');
  if (!scope.ok) return scope;
  const key = taskKey(ref);
  if (!key.ok) return key;
  const page = pageQuerySchema.safeParse(input);
  if (!page.success) return err(validation('Invalid comment page query', validationDetails(page.error)));
  const found = await deps.tasks.find(scope.value, key.value);
  if (!found || !canReadTask(ctx, found.task.projectId)) return missingTask();
  if (!mayOnProject(ctx, 'comment:read', found.task.projectId)) return err(appError('forbidden', 'The token cannot read comments'));
  if (await hidesSensitiveProject(ctx, scope.value, found.task.projectId, deps.catalog)) return err(appError('forbidden', 'The token cannot read comments on a sensitive project'));
  const result = await deps.comments.listByTask(scope.value, found.task.id, found.task.projectId, page.data);
  return ok({ items: result.items.map(commentToWire), nextCursor: result.next === null ? null : encodeCursor(result.next) });
};

const CAPABILITY = { create: 'comment:create', update: 'comment:update', delete: 'comment:delete', restore: 'comment:delete' } as const;
type Operation = keyof typeof CAPABILITY;

const commentTaskAccess = (ctx: Ctx, snapshot: CatalogSnapshot, capability: Capability, missing: typeof missingTask) => {
  const task = snapshot.commentTask;
  if (!task || !canReadTask(ctx, task.projectId)) return missing();
  if (!mayOnProject(ctx, capability, task.projectId)) return err(appError('forbidden', 'The token cannot perform this comment action'));
  if (catalogHidesSensitive(ctx, snapshot.projects, task.projectId)) return err(appError('forbidden', 'The token cannot change comments on a sensitive project'));
  return ok(task);
};

const canChange = (ctx: Ctx, snapshot: CatalogSnapshot, capability: Capability,
  change?: { actor: Actor; authorId: string; sessionId: WriteRequest['sessionId'] }) => {
  const access = commentTaskAccess(ctx, snapshot, capability, change === undefined ? missingTask : missingComment);
  if (!access.ok) return access;
  if (change && change.authorId !== change.actor.id && !(change.sessionId && isHumanWorkspaceOwner(change.actor, ctx.identity.staffRole))) {
    return err(appError('forbidden', 'Only the comment author or a human workspace owner with an active session may change it'));
  }
  return access;
};

const parseInput = (operation: Operation, input: unknown) => {
  const parsed = (operation === 'create' ? newCommentSchema : operation === 'update' ? editCommentSchema : emptyProjectInputSchema).safeParse(input);
  return parsed.success ? ok(parsed.data) : err(validation('Invalid comment payload', validationDetails(parsed.error)));
};

const receiptSchema = z.object({ ok: z.literal(true), data: z.object({ comment: z.object({ taskId: taskIdInputSchema }) }) });
const authorizeReplay = async (ctx: Ctx, tenantId: string, deps: CatalogDeps, operation: Operation, replay: AppliedWrite) => {
  const { data } = receiptSchema.parse(JSON.parse(replay.response.body));
  const snapshot = await deps.catalog.snapshot(tenantId, { commentWrite: { task: { id: data.comment.taskId } } });
  const permission = commentTaskAccess(ctx, snapshot, CAPABILITY[operation], operation === 'create' ? missingTask : missingComment);
  return permission.ok ? ok(replay) : permission;
};

export const writeComment = async (ctx: Ctx, operation: Operation, ref: string, input: unknown, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: z.infer<typeof commentWriteResultSchema>) => StoredResponse) => {
  const scope = authorizeTenant(ctx, CAPABILITY[operation]);
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const parsed = parseInput(operation, input);
  if (!parsed.ok) return parsed;
  const key = operation === 'create' ? taskKey(ref) : ok(null);
  if (!key.ok) return key;
  const id = operation === 'create' ? null : decodePublicId('cmt', ref);
  if (id === null && key.value === null) return err(validation('Invalid comment id'));
  const selection = key.value !== null ? { task: key.value } : { id: id ?? '' };
  for (let attempt = 0; attempt < 32; attempt++) {
    if (operation === 'create') {
      const replay = await deps.catalog.replay(scope.value, request);
      if (!replay.ok) return replay;
      if (replay.value) return authorizeReplay(ctx, scope.value, deps, operation, replay.value);
    }
    const snapshot = await deps.catalog.snapshot(scope.value, { commentWrite: selection });
    const current = operation === 'create' ? null : snapshot.comment;
    if (operation !== 'create' && !current) return missingComment();
    const permission = canChange(ctx, snapshot, CAPABILITY[operation], current ? { actor: actor.value, authorId: current.authorActorId, sessionId: request.sessionId } : undefined);
    if (!permission.ok) return permission;
    if (operation === 'delete' && actor.value.kind === 'agent') return err(appError('proposal_required', 'Deleting a comment requires a human-approved proposal'));
    if (operation !== 'create') {
      const replay = await deps.catalog.replay(scope.value, request);
      if (!replay.ok) return replay;
      if (replay.value) return authorizeReplay(ctx, scope.value, deps, operation, replay.value);
    }
    const now = deps.clock.nowIso();
    if (current && operation !== 'restore' && current.deletedAt !== null) return missingComment();
    if (current && operation === 'restore' && current.deletedAt === null) return err(appError('conflict', 'Comment is not in the trash', { reason: 'not_trashed' }));
    if (current?.deletedAt && operation === 'restore' && Date.parse(current.deletedAt) < Date.parse(daysBefore(now, TRASH_RETENTION_DAYS))) return missingComment();
    if (current) {
      const condition = checkCatalogCondition(row(current), request);
      if (!condition.ok) return condition;
    }
    const next = commentSchema.parse(current === null ? {
      ...parsed.value, id: deps.ids.nextId(), tenantId: scope.value, taskId: permission.value.id, authorActorId: actor.value.id,
      createdAt: now, editedAt: null, deletedAt: null, version: 1,
    } : {
      ...current, ...parsed.value, version: current.version + 1,
      editedAt: operation === 'update' ? now : current.editedAt,
      deletedAt: operation === 'delete' ? now : operation === 'restore' ? null : current.deletedAt,
    });
    const plan = { ...planCatalog(scope.value, [row(next)], current === null ? [] : [row(current)], operation, deps),
      ...(operation === 'delete' ? { jobs: [trashPurgeJob(now)] } : {}) };
    const result = await executePlan(plan, request, () => ({ comment: commentToWire(next) }), serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (result.ok && 'replayed' in result.value && result.value.replayed) return authorizeReplay(ctx, scope.value, deps, operation, result.value);
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};

const revertLifecycle = (event: AuditEvent) => {
  const creating = event.action === 'comment.create';
  const deleted = event.changes.find(({ field }) => field === 'deletedAt');
  return { creating, deleted, deleting: creating || (deleted?.before != null && deleted.after === null) };
};

export const authorizeCommentRevert = (ctx: Ctx, snapshot: CatalogSnapshot, actor: Actor, event: AuditEvent, sessionId: WriteRequest['sessionId']) => {
  const scope = authorizeTenant(ctx, 'audit:revert');
  if (!scope.ok) return scope;
  const current = snapshot.comment;
  if (!current) return missingComment();
  const { deleted, deleting } = revertLifecycle(event);
  const permission = canChange(ctx, snapshot, deleting || deleted ? 'comment:delete' : 'comment:update', { actor, authorId: current.authorActorId, sessionId });
  if (!permission.ok) return permission;
  if (!mayOnProject(ctx, 'task:update', permission.value.projectId)) return err(appError('forbidden', 'The token cannot update the parent task'));
  if (deleting && actor.kind === 'agent') return err(appError('proposal_required', 'Deleting a comment requires a human-approved proposal'));
  return ok(current);
};

export const planCommentRevert = (current: Comment, event: AuditEvent, at: string): Result<{
  rows: ReturnType<typeof row>[]; before: ReturnType<typeof row>[]; jobs: ReturnType<typeof trashPurgeJob>[];
}, AppError> => {
  const { creating, deleted, deleting } = revertLifecycle(event);
  const version = event.changes.find(({ field }) => field === 'version');
  if (current.version !== version?.after) return err(appError('conflict', 'The comment changed after this event', { reason: 'stale_revert' }));
  const body = event.changes.find(({ field }) => field === 'body');
  const edited = event.changes.find(({ field }) => field === 'editedAt');
  const parsed = commentSchema.safeParse({ ...current, version: current.version + 1,
    body: creating ? current.body : body?.before ?? current.body,
    editedAt: creating || !edited ? current.editedAt : edited.before,
    deletedAt: deleting ? at : deleted?.after != null ? null : current.deletedAt,
  });
  if (!parsed.success) return err(appError('conflict', 'The previous comment values cannot be restored', { reason: 'stale_revert' }));
  return ok({ rows: [row(parsed.data)], before: [row(current)], jobs: deleting ? [trashPurgeJob(at)] : [] });
};
