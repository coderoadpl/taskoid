import {
  appError, decodePublicId, encodePublicId, epicProgress, epicSchema, epicTransition, err, forbidden, generateKeyBetween, isTerminalCategory, ok,
  validateEpicDates, validation, validationDetails,
  type AppError, type AuditEvent, type Epic, type EpicAction, type EpicProgress, type Result, type Task,
} from '@taskoid/domain';
import {
  decodeRankCursor, emptyProjectInputSchema, epicRecordToWire, ifMatchSchema, encodeRankCursor, epicCloseInputSchema, epicCreateInputSchema, epicListQuerySchema, epicToWire,
  epicUpdateInputSchema, PAGE_LIMIT_DEFAULT, taskListItem, type EpicWriteResult,
} from '@taskoid/contract';
import type { z } from 'zod';
import { authorize, authorizeTenant, mayOnProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { EpicRepository } from '../ports.js';
import { catalogRank, isCatalogRetry, planCatalog, taskCascadeSchema, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';
import { liveActor } from './task-update.js';
import { taskDescendants } from './task-tree.js';

export type EpicCommand = 'create' | 'update' | 'delete' | 'restore' | EpicAction;
type EpicKey = { id: string } | { ref: string };
type Parsed = z.output<typeof epicCreateInputSchema> | z.output<typeof epicUpdateInputSchema> | z.output<typeof epicCloseInputSchema>;
export interface EpicPlan { rows: CatalogRow[]; before: CatalogRow[]; epic: Epic; action: string; changed: Task[]; warnings: string[] }

const ACTION: Record<EpicCommand, string> = {
  create: 'create', update: 'update', delete: 'delete', restore: 'restore', start: 'started', complete: 'completed', cancel: 'cancelled', reopen: 'reopened',
};
const INPUT: Record<EpicCommand, z.ZodType<Parsed>> = {
  create: epicCreateInputSchema, update: epicUpdateInputSchema, complete: epicCloseInputSchema, cancel: epicCloseInputSchema,
  delete: emptyProjectInputSchema, restore: emptyProjectInputSchema, start: emptyProjectInputSchema, reopen: emptyProjectInputSchema,
};

const MAX_EPIC_REF_NUMBER = 2_147_483_647;
const epicKey = (idOrRef: string): Result<EpicKey, AppError> => {
  const id = decodePublicId('epc', idOrRef);
  if (id !== null) return ok({ id });
  if (!/^[eE]-[1-9][0-9]*$/.test(idOrRef)) return err(validation('Invalid epic id or ref'));
  return Number(idOrRef.slice(2)) > MAX_EPIC_REF_NUMBER ? err(appError('not_found', 'Epic not found')) : ok({ ref: idOrRef.toUpperCase() });
};
const matchesEpic = (epic: Epic, key: EpicKey) => 'id' in key ? epic.id === key.id : epic.ref === key.ref;
const readableProjects = (ctx: Ctx): readonly string[] | null => {
  if (authorize(ctx, 'task:read') !== null || ctx.identity.scopes?.includes('tasks:read') === false) return [];
  const access = ctx.identity.projectAccess;
  return access?.mode === 'listed' ? access.projectIds : null;
};
const progressFor = async (ctx: Ctx, tenantId: string, epics: readonly Epic[], deps: { epics: EpicRepository }) => {
  const projects = readableProjects(ctx);
  const buckets = epics.length === 0 || projects?.length === 0 ? [] : await deps.epics.progress(tenantId, epics.map((epic) => epic.id), projects);
  return (id: string) => epicProgress(buckets.filter((bucket) => bucket.epicId === id));
};

export const listEpics = async (ctx: Ctx, input: unknown, deps: { epics: EpicRepository }) => {
  const scope = authorizeTenant(ctx, 'epic:read');
  if (!scope.ok) return scope;
  const query = epicListQuerySchema.safeParse(input);
  if (!query.success) return err(validation('Invalid epic query', validationDetails(query.error)));
  const after = query.data.cursor === undefined ? null : decodeRankCursor(query.data.cursor);
  if (query.data.cursor !== undefined && after === null) return err(validation('Invalid cursor'));
  const limit = query.data.limit ?? PAGE_LIMIT_DEFAULT;
  const rows = await deps.epics.list(scope.value, { after, limit: limit + 1, state: query.data.state });
  const items = rows.slice(0, limit);
  const progress = await progressFor(ctx, scope.value, items, deps);
  const last = items.at(-1);
  return ok({ items: items.map((epic) => epicToWire(epic, progress(epic.id))), nextCursor: rows.length > limit && last ? encodeRankCursor(last.rank, last.id) : null });
};

export const getEpic = async (ctx: Ctx, idOrRef: string, deps: { epics: EpicRepository }) => {
  const scope = authorizeTenant(ctx, 'epic:read');
  if (!scope.ok) return scope;
  const key = epicKey(idOrRef);
  if (!key.ok) return key;
  const epic = await deps.epics.find(scope.value, 'id' in key.value ? key.value : { refNumber: Number(key.value.ref.slice(2)) });
  if (!epic) return err(appError('not_found', 'Epic not found'));
  return ok(epicToWire(epic, (await progressFor(ctx, scope.value, [epic], deps))(epic.id)));
};

const countedRoots = (ctx: Ctx, snapshot: CatalogSnapshot, tasks: readonly Task[], epicId: string) => {
  const live = new Set(snapshot.projects.filter((p) => p.deletedAt === null).map((p) => p.id));
  return tasks.filter((t) => t.deletedAt === null && t.parentId === null && t.epicId === epicId && live.has(t.projectId) && mayOnProject(ctx, 'task:read', t.projectId));
};
const snapshotProgress = (ctx: Ctx, snapshot: CatalogSnapshot, tasks: readonly Task[], epicId: string): EpicProgress => {
  const points = new Set(snapshot.projects.filter((p) => p.estimateScheme === 'points').map((p) => p.id));
  return epicProgress(countedRoots(ctx, snapshot, tasks, epicId).map((t) => ({
    root: true, statusCategory: t.statusCategory, pointsScheme: points.has(t.projectId), count: 1, estimate: t.estimate ?? 0, unestimated: t.estimate === null ? 1 : 0,
  })));
};

const relink = (tasks: readonly Task[], epicId: string | null, at: string, actorId: string, owner: string) => ({
  rows: tasks.map((task): CatalogRow => ({ kind: 'task-cascade', value: { ...taskCascadeSchema.parse(task), epicId, updatedAt: at, updatedByActorId: actorId, version: task.version + 1 }, causedBy: { kind: 'epic', id: owner } })),
  before: tasks.map((task): CatalogRow => ({ kind: 'task-cascade', value: taskCascadeSchema.parse(task) })),
  changed: tasks.map((task) => ({ ...task, epicId, updatedAt: at, updatedByActorId: actorId, version: task.version + 1 })),
});

const planReattach = (ctx: Ctx, snapshot: CatalogSnapshot, epicId: string, groupId: string, at: string, actorId: string) => {
  const records = snapshot.epicDetachments.filter((d) => d.groupId === groupId);
  const groupSeq = records.reduce((max, d) => BigInt(d.linkSeq) > max ? BigInt(d.linkSeq) : max, 0n);
  const live = snapshot.tasks.filter((t) => t.deletedAt === null);
  const subtrees = records.flatMap((record) => {
    const root = live.find((t) => t.id === record.taskId);
    if (!root || root.parentId !== null || root.epicId !== null || root.epicLinkSeq !== record.linkSeq) return [];
    const subtree = [root, ...taskDescendants(live, root.id)];
    return subtree.some((t) => t.epicLinkSeq !== null && BigInt(t.epicLinkSeq) > groupSeq) ? [] : [subtree];
  });
  const tasks = subtrees.flat().filter((t) => t.epicId !== epicId);
  if (tasks.some((t) => !mayOnProject(ctx, 'task:update', t.projectId))) return err(forbidden('Re-attaching needs update permission on every task it would change'));
  return ok(relink(tasks, epicId, at, actorId, epicId));
};

const closePlan = (ctx: Ctx, snapshot: CatalogSnapshot, epic: Epic, openTasks: 'keep' | 'detach' | undefined, at: string, actorId: string) => {
  const live = snapshot.tasks.filter((t) => t.deletedAt === null);
  const open = countedRoots(ctx, snapshot, live, epic.id).filter((t) => !isTerminalCategory(t.statusCategory));
  if (open.length > 0 && openTasks === undefined) return err(appError('conflict', 'The epic has open tasks; send openTasks: "keep" or "detach"', { reason: 'open_epic_tasks', openCount: open.length }));
  const detachable = openTasks === 'detach' ? open.filter((t) => mayOnProject(ctx, 'task:update', t.projectId)) : [];
  const kept = open.filter((t) => !detachable.includes(t));
  const detached = detachable.flatMap((root) => [root, ...taskDescendants(live, root.id)]).filter((t) => t.epicId === epic.id);
  return ok({ ...relink(detached, null, at, actorId, epic.id), warnings: kept.map((t) => `Keeps ${t.ref} (${encodePublicId('tsk', t.id) ?? ''}) linked`) });
};

const ownerOf = (snapshot: CatalogSnapshot, owner: string | null | undefined, current: string | null): Result<string | null, AppError> => {
  if (owner === undefined) return ok(current);
  if (owner === null) return ok(null);
  const id = decodePublicId('act', owner);
  return id !== null && (id === current || snapshot.actors.some((a) => a.id === id && a.disabledAt === null)) ? ok(id) : err(appError('not_found', 'Owner actor not found'));
};

const freeRank = (snapshot: CatalogSnapshot, epic: Epic) => {
  const ranks = snapshot.epics.filter((e) => e.deletedAt === null && e.id !== epic.id).map((e) => e.rank).sort();
  return ranks.includes(epic.rank) ? generateKeyBetween(ranks.at(-1) ?? null, null) : epic.rank;
};

const withEpic = (epic: Epic, extra: Partial<Pick<Extract<CatalogRow, { kind: 'epic' }>, 'detachGroup' | 'advanceEpicCounter'>> = {}): CatalogRow => ({ kind: 'epic', value: epic, ...extra });
const checkEpicVersion = (epic: Epic, ifMatch: string | undefined): Result<true, AppError> => {
  if (ifMatch === undefined) return ok(true);
  if (!ifMatchSchema.safeParse(ifMatch).success) return err(validation('Invalid If-Match validator'));
  return ifMatch === `"${epic.version}"` ? ok(true) : err(appError('precondition_failed', 'Epic version has changed', { current: epicRecordToWire(epic) }));
};

const planEpicChange = (ctx: Ctx, command: EpicCommand, key: EpicKey | null, input: Parsed, snapshot: CatalogSnapshot,
  reads: { at: string; nextId: () => string; ifMatch: string | undefined }): Result<EpicPlan, AppError> => {
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  if (command === 'delete' && actor.value.kind === 'agent') return err(appError('proposal_required', 'Deleting an epic requires a human-approved proposal', { hint: 'Ask a workspace member to delete the epic; Plans arrive in M4.' }));
  const { at } = reads;
  const stamp = { updatedAt: at, updatedByActorId: actor.value.id };
  if (command === 'create' || key === null) {
    if (!snapshot.workspaceId) return err(appError('not_found', 'Workspace not found'));
    const fields = epicCreateInputSchema.parse(input);
    const owner = ownerOf(snapshot, fields.ownerActorId, null);
    if (!owner.ok) return owner;
    const ranks = snapshot.epics.filter((e) => e.deletedAt === null).map((e) => e.rank).sort();
    const epic = epicSchema.parse({ ...fields, ownerActorId: owner.value, id: reads.nextId(), tenantId: scope.value, workspaceId: snapshot.workspaceId,
      ref: `E-${snapshot.nextEpicNumber}`, state: 'planned', rank: generateKeyBetween(ranks.at(-1) ?? null, null), startedAt: null, completedAt: null, cancelledAt: null,
      createdByActorId: actor.value.id, createdAt: at, deletedAt: null, deletionId: null, version: 1, ...stamp });
    return ok({ rows: [withEpic(epic, { advanceEpicCounter: true })], before: [], epic, action: 'create', changed: [], warnings: [] });
  }
  const target = snapshot.epics.find((e) => matchesEpic(e, key));
  if (!target || (command !== 'restore' && target.deletedAt !== null)) return err(appError('not_found', command === 'restore' ? 'Epic not found in the trash' : 'Epic not found'));
  if (command === 'restore' && target.deletedAt === null) return err(appError('conflict', 'Epic is not in the trash', { reason: 'not_trashed' }));
  const condition = checkEpicVersion(target, reads.ifMatch);
  if (!condition.ok) return condition;
  const base: Pick<EpicPlan, 'before' | 'action' | 'changed' | 'warnings'> = { before: [withEpic(target)], action: ACTION[command], changed: [], warnings: [] };
  const bumped = { ...target, ...stamp, version: target.version + 1 };
  switch (command) {
    case 'update': {
      const patch = epicUpdateInputSchema.parse(input);
      const dates = validateEpicDates({ startOn: patch.startOn === undefined ? target.startOn : patch.startOn, targetOn: patch.targetOn === undefined ? target.targetOn : patch.targetOn });
      if (!dates.ok) return dates;
      const { position, ownerActorId, ...fields } = patch;
      const owner = ownerOf(snapshot, ownerActorId, target.ownerActorId);
      if (!owner.ok) return owner;
      const rank = position === undefined ? ok(target.rank) : catalogRank(snapshot.epics, target.id, {
        lower: position.after === undefined ? undefined : decodePublicId('epc', position.after) ?? undefined,
        upper: position.before === undefined ? undefined : decodePublicId('epc', position.before) ?? undefined,
      });
      if (!rank.ok) return rank;
      const epic = epicSchema.parse({ ...bumped, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)), ownerActorId: owner.value, rank: rank.value });
      return ok({ ...base, rows: [withEpic(epic)], epic });
    }
    case 'start': case 'reopen': case 'complete': case 'cancel': {
      const transition = epicTransition(target, command, at);
      if (!transition.ok) return transition;
      const epic = epicSchema.parse({ ...bumped, ...transition.value });
      if (command !== 'complete' && command !== 'cancel') return ok({ ...base, rows: [withEpic(epic)], epic });
      const close = closePlan(ctx, snapshot, target, epicCloseInputSchema.parse(input).openTasks, at, actor.value.id);
      if (!close.ok) return close;
      const group = close.value.rows.length === 0 ? {} : { detachGroup: { groupId: reads.nextId(), taskIds: close.value.changed.map((t) => t.id) } };
      return ok({ ...base, rows: [withEpic(epic, group), ...close.value.rows], before: [...base.before, ...close.value.before], epic, changed: close.value.changed, warnings: close.value.warnings });
    }
    case 'delete': {
      const linked = snapshot.tasks.filter((t) => t.deletedAt === null && t.epicId === target.id);
      if (linked.some((t) => !mayOnProject(ctx, 'task:update', t.projectId))) return err(forbidden('Deleting an epic needs update permission on every linked task'));
      const groupId = reads.nextId();
      const epic = epicSchema.parse({ ...bumped, deletedAt: at, deletionId: groupId });
      const detach = relink(linked, null, at, actor.value.id, target.id);
      return ok({ ...base, rows: [withEpic(epic, linked.length === 0 ? {} : { detachGroup: { groupId, taskIds: linked.map((t) => t.id) } }), ...detach.rows], before: [...base.before, ...detach.before], epic, changed: detach.changed });
    }
    case 'restore': {
      const epic = epicSchema.parse({ ...bumped, deletedAt: null, deletionId: null, rank: freeRank(snapshot, target) });
      const attach = target.deletionId === null ? ok(relink([], target.id, at, actor.value.id, target.id)) : planReattach(ctx, snapshot, target.id, target.deletionId, at, actor.value.id);
      if (!attach.ok) return attach;
      return ok({ ...base, rows: [withEpic(epic), ...attach.value.rows], before: [...base.before, ...attach.value.before], epic, changed: attach.value.changed });
    }
  }
};

const epicOutput = (ctx: Ctx, snapshot: CatalogSnapshot, planned: Pick<EpicPlan, 'epic' | 'changed'>, progress: EpicProgress | null): EpicWriteResult => {
  const changed = new Map(planned.changed.map((task) => [task.id, task]));
  const tasks = snapshot.tasks.map((task) => changed.get(task.id) ?? task);
  return {
    epic: epicToWire(planned.epic, progress ?? snapshotProgress(ctx, snapshot, tasks, planned.epic.id)),
    tasks: planned.changed.filter((task) => mayOnProject(ctx, 'task:read', task.projectId)).map(taskListItem),
  };
};
export const concealedTasks = (ctx: Ctx, changed: readonly Task[]) => changed.filter((task) => !mayOnProject(ctx, 'task:read', task.projectId)).map((task) => encodePublicId('tsk', task.id) ?? '');

export const epicSelection = (idOrRef: string | null, groups: string[] = [], deletionGroup = false, tasks = true) => ({ epicWrite: { idOrRef, tasks, groups, deletionGroup } });
const TASK_WRITING_COMMANDS: ReadonlySet<EpicCommand> = new Set(['delete', 'restore', 'complete', 'cancel']);

export const writeEpic = async (ctx: Ctx, command: EpicCommand, idOrRef: string | null, input: unknown, deps: CatalogDeps & { epics: EpicRepository }, request: WriteRequest,
  serialize: (data: EpicWriteResult) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  if (command === 'delete' && actor.value.kind === 'agent') return err(appError('proposal_required', 'Deleting an epic requires a human-approved proposal', { hint: 'Ask a workspace member to delete the epic; Plans arrive in M4.' }));
  const parsed = INPUT[command].safeParse(input);
  if (!parsed.success) return err(validation('Invalid epic', validationDetails(parsed.error)));
  const key = idOrRef === null ? ok(null) : epicKey(idOrRef);
  if (!key.ok) return key;
  const writesTasks = TASK_WRITING_COMMANDS.has(command);
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, epicSelection(idOrRef, [], command === 'restore', writesTasks));
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const planned = planEpicChange(ctx, command, key.value, parsed.data, snapshot, { at: deps.clock.nowIso(), nextId: () => deps.ids.nextId(), ifMatch: request.ifMatch });
    if (!planned.ok) return planned;
    const epic = planned.value.epic;
    const progress = writesTasks || command === 'create' ? null : (await progressFor(ctx, scope.value, [epic], deps))(epic.id);
    const plan = { ...planCatalog(scope.value, planned.value.rows, planned.value.before, planned.value.action, deps), warnings: planned.value.warnings, concealed: concealedTasks(ctx, planned.value.changed) };
    const result = await executePlan(plan, request, () => epicOutput(ctx, snapshot, planned.value, progress), serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};

const EPIC_REVERTED_FIELDS = new Set(['name', 'description', 'ownerActorId', 'startOn', 'targetOn', 'color', 'rank', 'state', 'startedAt', 'completedAt', 'cancelledAt']);
export const detachGroupOf = (event: AuditEvent) => {
  const value = event.changes.find((change) => change.field === 'detachGroupId')?.after;
  return typeof value === 'string' ? value : null;
};
const stale = (message: string) => err(appError('conflict', message, { reason: 'stale_revert' }));

export const planEpicRevert = (ctx: Ctx, event: AuditEvent, epicId: string, snapshot: CatalogSnapshot, reads: { at: string; nextId: () => string }): Result<EpicPlan, AppError> => {
  const field = (name: string) => event.changes.find((change) => change.field === name);
  const current = snapshot.epics.find((e) => e.id === epicId);
  if (!current || current.version !== field('version')?.after) return stale('The epic changed after this event');
  const deleted = field('deletedAt');
  const key = { id: epicId };
  if (field('version')?.before === null || (deleted?.before !== null && deleted?.after === null)) return planEpicChange(ctx, 'delete', key, {}, snapshot, { ...reads, ifMatch: undefined });
  if (deleted?.before === null && deleted.after !== null) return planEpicChange(ctx, 'restore', key, {}, snapshot, { ...reads, ifMatch: undefined });
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const restored: Record<string, unknown> = { ...current, updatedAt: reads.at, updatedByActorId: actor.value.id, version: current.version + 1 };
  for (const change of event.changes) if (EPIC_REVERTED_FIELDS.has(change.field)) restored[change.field] = change.field === 'ownerActorId' && typeof change.before === 'string' ? decodePublicId('act', change.before) : change.before;
  const parsed = epicSchema.safeParse(restored);
  if (!parsed.success || !validateEpicDates(parsed.data).ok) return stale('The epic can no longer hold these values');
  if (parsed.data.ownerActorId !== null && parsed.data.ownerActorId !== current.ownerActorId && !snapshot.actors.some((a) => a.id === parsed.data.ownerActorId && a.disabledAt === null)) return stale('The previous owner is no longer active');
  const epic = { ...parsed.data, rank: freeRank(snapshot, parsed.data) };
  const group = detachGroupOf(event);
  const attach = group === null ? ok(relink([], epicId, reads.at, actor.value.id, epicId)) : planReattach(ctx, snapshot, epicId, group, reads.at, actor.value.id);
  if (!attach.ok) return attach;
  return ok({ rows: [withEpic(epic), ...attach.value.rows], before: [withEpic(current), ...attach.value.before], epic, action: 'revert', changed: attach.value.changed, warnings: [] });
};
