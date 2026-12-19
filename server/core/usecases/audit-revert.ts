import {
  appError, decodePublicId, encodePublicId, err, generateKeyBetween, isClosedEpicState, isTerminalCategory, labelSchema, ok, projectSchema, sectionSchema, statusSchema, taskSchema,
  validateProjectTree, validateStatusSet, validation, validationDetails,
  type AppError, type AuditEvent, type FieldChange, type PublicIdPrefix, type Result, type Task,
} from '@taskoid/domain';
import { auditEventIdSchema, auditRevertOutputSchema, emptyProjectInputSchema, epicIdSchema, REVERTIBLE_ENTITY_TYPES, taskRelationToWire, type AuditRevertOutput } from '@taskoid/contract';
import { z } from 'zod';
import { authorizeTenant, isHumanWorkspaceOwner } from '../authorize.js';
import { guardDeclassifyingMove } from '../sensitive.js';
import type { Ctx } from '../context.js';
import type { JobRequest } from '../jobs.js';
import type { AuditRepository } from '../ports.js';
import { catalogWire, isCatalogRetry, planCatalog, planCatalogBatch, taskCascadeSchema, type CatalogDeps, type CatalogRow, type CatalogSnapshot } from '../project-catalog.js';
import { executePlan, type AppliedWrite, type StoredResponse, type WriteRequest } from '../write.js';
import { guardTaskRelationReplay, guardTaskReplay } from '../task-replay.js';
import { planTaskDelete, planTaskRestore } from './task-trash.js';
import { advanceSnapshot } from './task-bulk.js';
import { chooseStatus, inheritEpic, liveActor } from './task-update.js';
import { rootOf, taskDescendants, validateTaskTree } from './task-tree.js';
import { batchWorkLogLinks, concealedTasks, detachGroupOf, epicBatchRequest, epicSelection, planEpicBatchRevert, planEpicRevert, replayData, visibleTaskItems, withReplayData, workLogLinksWire, type EpicPlan } from './epics.js';
import { planTaskRelationRevert, taskRelationRevertSelection } from './task-relations.js';
import { authorizeCommentRevert, planCommentRevert } from './comments.js';
import { projectProposalError } from './projects.js';

const REVERT_WINDOW_DAYS = 7;
type RevertKind = Exclude<(typeof REVERTIBLE_ENTITY_TYPES)[number], 'epic_batch'>;
const KIND_PREFIX: Record<RevertKind, PublicIdPrefix> = { task: 'tsk', project: 'prj', label: 'lbl', status: 'sts', section: 'sec', epic: 'epc', task_relation: 'rel', comment: 'cmt' };
const FIELD_PREFIX: Record<string, PublicIdPrefix> = {
  projectId: 'prj', statusId: 'sts', sectionId: 'sec', workspaceId: 'wsp', assigneeActorId: 'act', createdByActorId: 'act', updatedByActorId: 'act',
};
const BOOKKEEPING = new Set(['id', 'tenantId', 'version', 'updatedAt', 'updatedByActorId']);
const LIFECYCLE_FIELDS = new Set(['deletedAt', 'createdAt']);

interface RevertPlan { rows: CatalogRow[]; before: CatalogRow[]; jobs: JobRequest[] }
type Revert = Result<RevertPlan, AppError>;

const stale = (message: string) => err(appError('conflict', message, { reason: 'stale_revert' }));
const unsupported = (message: string, revertEventId?: string | null) => err(appError('conflict', message, { reason: 'revert_unsupported', ...(revertEventId ? { revertEventId } : {}) }));

const decodeField = (kind: RevertKind, field: string, value: FieldChange['before']): unknown => {
  if (value === null) return null;
  if (field === 'id') return decodePublicId(KIND_PREFIX[kind], value);
  if (field === 'parentId') return decodePublicId(kind === 'project' ? 'prj' : 'tsk', value);
  if (field === 'labelIds' && Array.isArray(value)) return value.map((id) => decodePublicId('lbl', id));
  const prefix = FIELD_PREFIX[field];
  return prefix ? decodePublicId(prefix, value) : value;
};
const overlay = (kind: RevertKind, current: object, changes: readonly FieldChange[]) => {
  const next: Record<string, unknown> = { ...current };
  for (const change of changes) if (!BOOKKEEPING.has(change.field) && change.field !== 'deletedAt' && !(kind === 'task' && change.field === 'epicId')) next[change.field] = decodeField(kind, change.field, change.before);
  return next;
};
const single = (rows: CatalogRow[], before: CatalogRow[]): Revert => ok({ rows, before, jobs: [] });
const fromEpicPlan = (planned: Result<EpicPlan, AppError>): Revert => planned.ok ? single(planned.value.rows, planned.value.before)
  : planned.error.code === 'not_found' ? stale(planned.error.message) : planned;
const fromTaskPlan = (planned: Result<{ rows: CatalogRow[]; before: CatalogRow[]; jobs: JobRequest[] }, AppError>): Revert => {
  if (planned.ok) return ok(planned.value);
  return planned.error.code === 'conflict' || planned.error.code === 'not_found' ? stale(planned.error.message) : planned;
};

interface RevertInput { ctx: Ctx; event: AuditEvent; entityId: string; snapshot: CatalogSnapshot; at: string; actorId: string; deletionId: string; human: boolean; cascade: readonly AuditEvent[] }
const lifecycleOf = (event: AuditEvent) => {
  const field = (name: string) => event.changes.find((change) => change.field === name);
  const version = field('version');
  const deleted = field('deletedAt');
  return {
    version,
    created: version?.before === null,
    hardDeleted: version !== undefined && version.after === null,
    softDeleted: deleted !== undefined && deleted.before === null && deleted.after !== null,
    restored: deleted !== undefined && deleted.before !== null && deleted.after === null,
  };
};

const revertedFields = (event: AuditEvent) => event.changes.filter((change) => !BOOKKEEPING.has(change.field) && !LIFECYCLE_FIELDS.has(change.field));
const externalRefsSchema = z.array(z.object({ source: z.string(), id: z.string() })).catch([]);
const eventExternalRefs = (event: AuditEvent) => externalRefsSchema.parse(event.changes.find((change) => change.field === 'externalRefs')?.before ?? []);

const revertedEpic = (event: AuditEvent, snapshot: CatalogSnapshot, value: Task): Result<string | null, AppError> => {
  if (value.parentId !== null) return ok(rootOf(snapshot.taskTree, value.parentId)?.epicId ?? null);
  const change = event.changes.find((c) => c.field === 'epicId');
  if (!change) return ok(value.epicId);
  const before = typeof change.before === 'string' ? decodePublicId('epc', change.before) : null;
  if (before === null) return ok(null);
  const epic = snapshot.epicStates.find((e) => e.id === before);
  if (!epic || epic.deletedAt !== null) return stale('The previous epic is no longer available');
  return isClosedEpicState(epic.state) ? err(appError('conflict', 'The previous epic is closed; reopen it first', { reason: 'epic_closed' })) : ok(before);
};

const cascadedBefore = (cascade: readonly AuditEvent[], child: Task) => {
  const event = cascade.find((e) => e.entityId === encodePublicId('tsk', child.id));
  if (!event || lifecycleOf(event).version?.after !== child.version) return null;
  const prior = taskSchema.safeParse(overlay('task', child, revertedFields(event)));
  return prior.success ? prior.data : null;
};

const revertTaskFields = ({ ctx, event, entityId, snapshot, at, actorId, cascade }: RevertInput, base: Task, version: number): Revert => {
  const next = taskSchema.safeParse({ ...overlay('task', base, revertedFields(event)), updatedAt: at, updatedByActorId: actorId, version });
  if (!next.success) return stale('The task can no longer hold these values');
  const epicId = revertedEpic(event, snapshot, next.data);
  if (!epicId.ok) return epicId;
  const value = { ...next.data, epicId: epicId.value };
  const project = snapshot.projects.find((p) => p.id === value.projectId && p.deletedAt === null && p.archivedAt === null);
  if (!project) return stale('The task project no longer accepts tasks');
  const declassify = guardDeclassifyingMove(ctx, snapshot.projects, base.projectId, project.id);
  if (!declassify.ok) return declassify;
  const usable = (row: { projectId: string; deletedAt: string | null; archivedAt: string | null }, changed: boolean) => row.projectId === project.id && row.deletedAt === null && (!changed || row.archivedAt === null);
  if (!snapshot.statuses.some((s) => s.id === value.statusId && usable(s, value.statusId !== base.statusId))) return stale('The previous status no longer exists');
  if (value.sectionId !== null && !snapshot.sections.some((s) => s.id === value.sectionId && usable(s, value.sectionId !== base.sectionId))) return stale('The previous section no longer exists');
  if (value.labelIds.some((id) => !snapshot.labels.some((l) => l.id === id && l.deletedAt === null))) return stale('A previous label no longer exists');
  if (value.assigneeActorId !== null && value.assigneeActorId !== base.assigneeActorId && !snapshot.actors.some((a) => a.id === value.assigneeActorId && a.disabledAt === null)) return stale('The previous assignee is no longer active');
  if (value.externalRefs.some((ref) => snapshot.externalRefOwners.some((o) => o.taskId !== entityId && o.source === ref.source && o.id === ref.id))) return stale('A previous external reference belongs to another task');
  const descendants = taskDescendants(snapshot.tasks.filter((t) => t.deletedAt === null), entityId);
  if (value.statusCategory === 'completed' && base.statusCategory !== 'completed' && descendants.some((t) => !isTerminalCategory(t.statusCategory))) return stale('Task has open subtasks');
  const moving = value.projectId !== base.projectId;
  let nextRef = snapshot.refNumbers[project.id] ?? 1;
  const ref = moving && !value.ref.startsWith(project.key + '-') ? `${project.key}-${nextRef++}` : value.ref;
  const others = snapshot.taskTree.filter((t) => t.id !== value.id);
  if (ref !== base.ref && others.some((t) => t.ref === ref)) return stale('The previous ref is used by another task');
  const ranks = others.filter((t) => t.projectId === project.id).map((t) => t.rank).sort();
  let lastRank = ranks.at(-1) ?? null;
  const rank = ranks.includes(value.rank) ? generateKeyBetween(lastRank, null) : value.rank;
  if (lastRank === null || rank > lastRank) lastRank = rank;
  const rows: CatalogRow[] = [{ kind: 'task', value: { ...value, ref, rank } }];
  const before: CatalogRow[] = [{ kind: 'task', value: base }];
  if (moving) {
    const subtree = new Set(descendants.map((child) => child.id));
    const takenRefs = new Set([ref, ...others.filter((t) => !subtree.has(t.id)).flatMap((t) => t.ref ?? [])]);
    const takenRanks = new Set([rank, ...ranks]);
    for (const child of descendants) {
      const prior = cascadedBefore(cascade, child);
      const kept = prior?.projectId === project.id ? prior : null;
      const status = (kept && snapshot.statuses.find((s) => s.id === kept.statusId && usable(s, true))) ?? chooseStatus(snapshot, project.id, child.statusCategory, true);
      if (!status) return stale('The previous project has no status for a subtask');
      const sectionId = kept !== null && kept.sectionId !== null && snapshot.sections.some((s) => s.id === kept.sectionId && usable(s, true)) ? kept.sectionId : null;
      const keepRef = kept !== null && kept.ref.startsWith(project.key + '-') && !takenRefs.has(kept.ref);
      const childRef = keepRef ? kept.ref : `${project.key}-${nextRef++}`;
      takenRefs.add(childRef);
      const childRank: string = kept !== null && !takenRanks.has(kept.rank) ? kept.rank : generateKeyBetween(lastRank, null);
      takenRanks.add(childRank);
      if (lastRank === null || childRank > lastRank) lastRank = childRank;
      const stamps = kept?.statusCategory === status.category ? kept : child.statusCategory === status.category ? child : null;
      rows.push({ kind: 'task-cascade', advanceRefCounter: !keepRef, causedBy: { kind: 'task', id: entityId }, value: { ...taskCascadeSchema.parse(child), projectId: project.id,
        statusId: status.id, statusCategory: status.category, sectionId, rank: childRank, ref: childRef,
        completedAt: status.category === 'completed' ? stamps?.completedAt ?? at : null, cancelledAt: status.category === 'cancelled' ? stamps?.cancelledAt ?? at : null, updatedAt: at, updatedByActorId: actorId, version: child.version + 1 } });
      before.push({ kind: 'task-cascade', value: taskCascadeSchema.parse(child) });
    }
  }
  if (value.epicId !== base.epicId || value.parentId !== base.parentId) inheritEpic(rows, before, descendants.map((d) => taskCascadeSchema.parse(d)), value, at, actorId);
  const tree = new Map(snapshot.taskTree.map((t) => [t.id, t]));
  for (const row of rows) if (row.kind === 'task' || row.kind === 'task-cascade') tree.set(row.value.id, row.value);
  if (!validateTaskTree([...tree.values()]).ok) return stale('The previous parent no longer fits the task tree');
  return single(rows, before);
};

const revertTask = (input: RevertInput): Revert => {
  const { ctx, event, entityId, snapshot, at, deletionId } = input;
  const change = lifecycleOf(event);
  const current = snapshot.tasks.find((t) => t.id === entityId);
  if (!current || current.version !== change.version?.after) return stale('The task changed after this event');
  const publicId = encodePublicId('tsk', entityId) ?? '';
  if (change.created || change.restored) return fromTaskPlan(planTaskDelete(ctx, publicId, snapshot, at, undefined, deletionId));
  if (!change.softDeleted) return revertTaskFields(input, current, current.version + 1);
  const reverted = revertedFields(event);
  if (reverted.some((field) => field.field === 'projectId')) return unsupported('Reverting a move across projects together with a delete is not supported');
  const reparented = reverted.some((field) => field.field === 'parentId');
  const detached = reparented ? { ...snapshot, tasks: snapshot.tasks.map((t) => t.id === entityId ? { ...t, parentId: null } : t) } : snapshot;
  const restore = planTaskRestore(ctx, publicId, detached, at, undefined);
  if (!restore.ok || reverted.length === 0) return fromTaskPlan(restore);
  const target = restore.value.task;
  const before = restore.value.before.map((row): CatalogRow => row.value.id === entityId ? { kind: 'task', value: current } : row);
  const fields = revertTaskFields({ ...input, snapshot: advanceSnapshot(snapshot, restore.value.rows) }, target, target.version);
  if (!fields.ok) return fields;
  const merged = new Map(restore.value.rows.map((row) => [row.value.id, row]));
  for (const row of fields.value.rows) {
    const prior = merged.get(row.value.id);
    if (prior?.kind !== 'task') { merged.set(row.value.id, row); continue; }
    const value = { ...prior.value, ...row.value, version: prior.value.version };
    const keep = prior.epicLink === 'keep' && value.epicId === prior.value.epicId && value.parentId === prior.value.parentId;
    merged.set(row.value.id, { kind: 'task', value, ...(keep ? { epicLink: 'keep' as const } : {}) });
  }
  return single([...merged.values()], before);
};

const revertProject = ({ ctx, event, entityId, snapshot, at, actorId, human }: RevertInput): Revert => {
  const change = lifecycleOf(event);
  const current = snapshot.projects.find((p) => p.id === entityId);
  if (!current || current.version !== change.version?.after) return stale('The project changed after this event');
  const lifecycle = change.created || change.restored || change.softDeleted;
  if ((lifecycle || event.changes.some((c) => c.field === 'sensitivity')) && !human) return err(appError('forbidden', 'Deletion and sensitivity changes require an active human session'));
  if (change.created || change.restored) {
    if (current.isInbox) return stale('Inbox cannot be deleted');
    const trashed = { ...current, deletedAt: at, updatedAt: at, version: current.version + 1 };
    if (!validateProjectTree([...snapshot.projects.filter((p) => p.id !== current.id), trashed]).ok) return stale('The project has live subprojects');
    return single([{ kind: 'project', value: trashed }], [{ kind: 'project', value: current }]);
  }
  const next = projectSchema.safeParse({ ...overlay('project', current, event.changes), deletedAt: change.softDeleted ? null : current.deletedAt, updatedAt: at, version: current.version + 1 });
  if (!next.success) return stale('The project can no longer hold these values');
  const value = next.data;
  const proposal = projectProposalError(ctx, { fromArchivedAt: current.archivedAt, toArchivedAt: value.archivedAt });
  if (proposal) return err(proposal);
  const live = snapshot.projects.filter((p) => p.deletedAt === null && p.id !== value.id);
  if (value.deletedAt === null && live.some((p) => p.key === value.key)) return stale('The previous project key is used by another project');
  if (value.deletedAt === null && !validateProjectTree([...live, value]).ok) return stale('The previous parent no longer fits the project tree');
  if (value.key !== current.key && snapshot.reservedTaskKeys.includes(value.key)) return stale('The previous key is still used by live task refs');
  const rows: CatalogRow[] = [{ kind: 'project', value }];
  const before: CatalogRow[] = [{ kind: 'project', value: current }];
  if (value.key !== current.key) for (const task of snapshot.cascadeTasks.filter((t) => t.projectId === value.id && t.deletedAt === null)) {
    before.push({ kind: 'task-cascade', value: task });
    rows.push({ kind: 'task-cascade', value: { ...task, ref: value.key + task.ref.slice(task.ref.indexOf('-')), updatedAt: at, updatedByActorId: actorId, version: task.version + 1 } });
  }
  return single(rows, before);
};

const revertLabel = ({ ctx, event, entityId, snapshot, at, actorId }: RevertInput): Revert => {
  const change = lifecycleOf(event);
  const current = snapshot.labels.find((l) => l.id === entityId);
  if (!current || current.version !== change.version?.after) return stale('The label changed after this event');
  const live = snapshot.labels.filter((l) => l.deletedAt === null && l.id !== entityId);
  if (change.created || change.restored) {
    if (ctx.identity.actor?.kind === 'agent') return err(appError('proposal_required', 'Deleting a label requires a human-approved proposal'));
    const rows: CatalogRow[] = [{ kind: 'label', value: { ...current, deletedAt: at, updatedAt: at, version: current.version + 1 } }];
    const before: CatalogRow[] = [{ kind: 'label', value: current }];
    for (const task of snapshot.cascadeTasks.filter((t) => t.labelIds.includes(entityId) && t.deletedAt === null)) {
      before.push({ kind: 'task-cascade', value: task });
      rows.push({ kind: 'task-cascade', value: { ...task, labelIds: task.labelIds.filter((l) => l !== entityId), updatedAt: at, updatedByActorId: actorId, version: task.version + 1 } });
    }
    return single(rows, before);
  }
  const next = labelSchema.safeParse({ ...overlay('label', current, event.changes), deletedAt: change.softDeleted ? null : current.deletedAt, updatedAt: at, version: current.version + 1 });
  if (!next.success) return stale('The label can no longer hold these values');
  const value = next.data;
  if (value.deletedAt === null && live.some((l) => l.name.toLowerCase() === value.name.toLowerCase())) return stale('The previous label name is used by another label');
  const rank = live.some((l) => l.rank === value.rank) ? generateKeyBetween(live.map((l) => l.rank).sort().at(-1) ?? null, null) : value.rank;
  return single([{ kind: 'label', value: { ...value, rank } }], [{ kind: 'label', value: current }]);
};

const revertChild = (kind: 'status' | 'section', { ctx, event, entityId, snapshot, at }: RevertInput): Revert => {
  const change = lifecycleOf(event);
  if (kind === 'status' && change.created && ctx.identity.actor?.kind === 'agent') return err(appError('proposal_required', 'Deleting a status requires a human-approved proposal'));
  const siblings = kind === 'status' ? snapshot.statuses : snapshot.sections;
  const current = siblings.find((s) => s.id === entityId);
  if (change.hardDeleted ? current !== undefined : !current || current.version !== change.version?.after) return stale(`The ${kind} changed after this event`);
  const tenantId = event.tenantId;
  const base = current ?? { id: entityId, tenantId, deletedAt: null, archivedAt: null };
  const value = change.created && current ? { ...current, deletedAt: at, updatedAt: at, version: current.version + 1 }
    : { ...overlay(kind, base, event.changes), tenantId, deletedAt: null, updatedAt: at,
      version: (current?.version ?? z.number().int().catch(0).parse(change.version?.before) + 1) + 1 };
  const parsed = kind === 'status' ? statusSchema.safeParse(value) : sectionSchema.safeParse(value);
  if (!parsed.success) return stale(`The ${kind} can no longer hold these values`);
  const restored = parsed.data;
  if (!snapshot.projects.some((p) => p.id === restored.projectId && p.deletedAt === null)) return stale('The project no longer exists');
  const others = siblings.filter((s) => s.id !== entityId && s.projectId === restored.projectId && s.deletedAt === null);
  if (change.created) {
    const used = kind === 'status' ? snapshot.cascadeTasks.some((t) => t.statusId === entityId && t.deletedAt === null) : snapshot.cascadeTasks.some((t) => t.sectionId === entityId && t.deletedAt === null);
    if (used) return stale(`Tasks still use this ${kind}`);
  }
  const rank = others.some((s) => s.rank === restored.rank) ? generateKeyBetween(others.map((s) => s.rank).sort().at(-1) ?? null, null) : restored.rank;
  const row = { ...restored, rank };
  if (kind === 'status') {
    const status = statusSchema.parse(row);
    if (!validateStatusSet([...snapshot.statuses.filter((s) => s.id !== entityId && s.projectId === status.projectId), ...(change.created ? [] : [status])]).ok) return stale('The project status set would become invalid');
    return single([{ kind: 'status', value: status, ...(change.created ? { operation: 'delete' as const } : {}) }], current ? [{ kind: 'status', value: statusSchema.parse(current) }] : []);
  }
  const section = sectionSchema.parse(row);
  return single([{ kind: 'section', value: section, ...(change.created ? { operation: 'delete' as const } : {}) }], current ? [{ kind: 'section', value: sectionSchema.parse(current) }] : []);
};

const selectionFor = (kind: RevertKind, entityId: string, event: AuditEvent) => {
  const publicId = encodePublicId(KIND_PREFIX[kind], entityId) ?? '';
  switch (kind) {
    case 'comment': return { commentWrite: { id: entityId } };
    case 'task_relation': return taskRelationRevertSelection(event, entityId);
    case 'task': return { taskBulk: { live: [publicId], trashed: [publicId], externalRefs: eventExternalRefs(event) } };
    case 'project': return { reservedTaskKeys: true, taskProjectId: entityId, trashedProjectId: entityId };
    case 'label': return { trashedLabelId: entityId, taskLabelId: entityId };
    case 'status': return { taskStatusId: entityId };
    case 'section': return { taskSectionId: entityId };
    case 'epic': return epicSelection(publicId, [detachGroupOf(event) ?? []].flat(), event.changes.some((c) => c.field === 'deletedAt' && c.before === null && c.after !== null));
  }
};

export const isAuditAuthorOrHumanOwner = (
  actor: Pick<NonNullable<Ctx['identity']['actor']>, 'id' | 'kind'>,
  staffRole: Ctx['identity']['staffRole'],
  eventActorId: AuditEvent['actorId'],
  sessionId: WriteRequest['sessionId'],
): boolean => eventActorId === actor.id || (sessionId !== null && isHumanWorkspaceOwner(actor, staffRole));

const replayEpicBatchRevert = async (ctx: Ctx, tenantId: string, replay: AppliedWrite, deps: CatalogDeps): Promise<Result<AppliedWrite, AppError>> => {
  const data = replayData(replay, auditRevertOutputSchema);
  if (!data.ok || data.value === null) return data.ok ? ok(replay) : data;
  const tasks = data.value.tasks ?? [];
  const live = tasks.length === 0 ? null : await deps.catalog.snapshot(tenantId, { taskBulk: { live: tasks.map((task) => task.id), trashed: [], externalRefs: [] } });
  const current = new Map((live?.tasks ?? []).filter((task) => task.deletedAt === null).map((task) => [encodePublicId('tsk', task.id), task]));
  return ok(withReplayData(replay, { ...data.value, tasks: visibleTaskItems(ctx, live?.projects ?? [], tasks.flatMap((task) => current.get(task.id) ?? [])) }));
};

const revertEpicBatch = async (ctx: Ctx, event: AuditEvent, eventId: string, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: AuditRevertOutput) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'epic:write');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('epics:write') === false) return err(appError('forbidden', 'Reverting an epic batch requires epics:write'));
  if (event.action !== 'epic_batch.create') return unsupported('An epic batch revert event cannot itself be reverted');
  if (request.ifMatch !== undefined) return err(validation('If-Match is not supported on an epic batch'));
  const ids = z.array(epicIdSchema).min(1).max(100).safeParse(event.changes.find((change) => change.field === 'epicIds')?.after);
  if (!ids.success || event.entityId !== eventId) return unsupported('The audit event does not describe an epic batch');
  const epicIds = ids.data.flatMap((id) => decodePublicId('epc', id) ?? []);
  if (new Set(epicIds).size !== ids.data.length) return unsupported('The audit event does not describe an epic batch');
  const writeRequest = epicBatchRequest(ctx, request);
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, { epicBatch: { epicIds }, workLogs: [...new Set(batchWorkLogLinks(event).map((link) => link.workLogId))] });
    const replay = await deps.catalog.replay(scope.value, writeRequest);
    if (!replay.ok) return replay;
    if (replay.value) return replayEpicBatchRevert(ctx, scope.value, replay.value, deps);
    const at = deps.clock.nowIso();
    if (Date.parse(event.at) < Date.parse(at) - REVERT_WINDOW_DAYS * 86_400_000) return stale('The event is older than seven days');
    const reverted = planEpicBatchRevert(ctx, event, epicIds, snapshot, { at, nextId: () => deps.ids.nextId() });
    if (!reverted.ok) return reverted;
    const { rows, before, changed, unlinked } = reverted.value;
    const plan = planCatalogBatch(scope.value, rows, before, { id: deps.ids.nextId(), entityType: 'epic_batch', entityId: event.entityId,
      action: 'epic_batch.revert', revertedEventId: event.id, changes: [{ field: 'epicIds', before: ids.data, after: null },
        ...(unlinked.length === 0 ? [] : [{ field: 'workLogLinks', before: workLogLinksWire(unlinked), after: null }])] }, deps);
    const data: AuditRevertOutput = { revertedEventId: auditEventIdSchema.parse(eventId), entityType: 'epic_batch', entity: { id: eventId, epicIds: ids.data },
      tasks: visibleTaskItems(ctx, snapshot.projects, changed) };
    const result = await executePlan({ ...plan, concealed: concealedTasks(ctx, changed) }, writeRequest, () => data, serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result.ok && 'replayed' in result.value && result.value.replayed ? replayEpicBatchRevert(ctx, scope.value, result.value, deps) : result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};

export const revertAudit = async (ctx: Ctx, eventId: string, input: unknown, deps: CatalogDeps & { audit: AuditRepository }, request: WriteRequest,
  serialize: (data: AuditRevertOutput) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'audit:revert');
  if (!scope.ok) return scope;
  const parsed = emptyProjectInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Expected an empty object', validationDetails(parsed.error)));
  const id = decodePublicId('aud', eventId);
  if (!id) return err(validation('Invalid audit event id'));
  const actor = liveActor(ctx, scope.value);
  if (!actor.ok) return actor;
  const event = await deps.audit.find(scope.value, id);
  if (!event) return err(appError('not_found', 'Audit event not found'));
  if (!isAuditAuthorOrHumanOwner(actor.value, ctx.identity.staffRole, event.actorId, request.sessionId)) return err(appError('forbidden', 'Only the actor of this event or a human workspace owner with an active session may revert it'));
  const kind = z.enum(REVERTIBLE_ENTITY_TYPES).safeParse(event.entityType);
  if (!kind.success) return err(validation('Events of this entity type cannot be reverted'));
  if (event.causeEventId) return unsupported('This change belongs to another write; revert the event that owns it', encodePublicId('aud', event.causeEventId));
  if (event.action === 'task.imported_audit') return unsupported('Imported history is an append-only record and cannot be reverted');
  if (kind.data === 'epic_batch') return revertEpicBatch(ctx, event, eventId, deps, request, serialize);
  const entityId = decodePublicId(KIND_PREFIX[kind.data], event.entityId);
  if (!entityId) return err(validation('The audit event names no revertible entity'));
  const moved = kind.data === 'task' && event.changes.some((change) => change.field === 'projectId');
  const guardReplay = async (replay: AppliedWrite): Promise<Result<AppliedWrite, AppError>> => {
    if (kind.data === 'task_relation') return guardTaskRelationReplay(ctx, scope.value, deps, replay);
    if (kind.data !== 'comment') return guardTaskReplay(ctx, scope.value, deps, replay);
    const current = await deps.catalog.snapshot(scope.value, selectionFor('comment', entityId, event));
    const allowed = authorizeCommentRevert(ctx, current, actor.value, event, request.sessionId);
    return allowed.ok ? ok(replay) : allowed;
  };
  for (let attempt = 0; attempt < 32; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, selectionFor(kind.data, entityId, event));
    const subtree = moved ? taskDescendants(snapshot.tasks.filter((t) => t.deletedAt === null), entityId).flatMap((t) => encodePublicId('tsk', t.id) ?? []) : [];
    const cascade = await deps.audit.caused(scope.value, event.id, subtree);
    const comment = kind.data === 'comment' ? authorizeCommentRevert(ctx, snapshot, actor.value, event, request.sessionId) : null;
    if (comment && !comment.ok) return comment;
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return guardReplay(replay.value);
    if (event.action === 'task_relation.revert') return unsupported('A task relation revert event cannot itself be reverted');
    const at = deps.clock.nowIso();
    if (Date.parse(event.at) < Date.parse(at) - REVERT_WINDOW_DAYS * 86_400_000) return stale('The event is older than seven days');
    const hardDelete = kind.data === 'task_relation' ? event.action === 'task_relation.delete'
      : (kind.data === 'status' || kind.data === 'section') && lifecycleOf(event).hardDeleted;
    if (hardDelete && (await deps.audit.latestFor(scope.value, event.entityId)) !== event.id) {
      const concurrentReplay = await deps.catalog.replay(scope.value, request);
      if (!concurrentReplay.ok) return concurrentReplay;
      if (concurrentReplay.value) return guardReplay(concurrentReplay.value);
      const entity = kind.data === 'task_relation' ? 'task relation' : kind.data;
      return stale(`The ${entity} changed after this event`);
    }
    const revert: RevertInput = { ctx, event, entityId, snapshot, at, actorId: actor.value.id, deletionId: deps.ids.nextId(), human: actor.value.kind === 'human' && request.sessionId !== null, cascade };
    const epicPlan = kind.data === 'epic' ? planEpicRevert(ctx, event, entityId, snapshot, { at, nextId: () => deps.ids.nextId() }) : null;
    const planned = comment?.ok ? planCommentRevert(comment.value, event, at) : kind.data === 'task_relation' ? planTaskRelationRevert(ctx, event, entityId, snapshot, { createdByActorId: actor.value.id, createdAt: at }) : epicPlan ? fromEpicPlan(epicPlan) : kind.data === 'task' ? revertTask(revert) : kind.data === 'project' ? revertProject(revert) : kind.data === 'label' ? revertLabel(revert)
      : kind.data === 'epic' || kind.data === 'comment' ? err(validation('Unexpected audit revert')) : revertChild(kind.data, revert);
    if (!planned.ok) return planned;
    const changed = epicPlan?.ok ? epicPlan.value.changed : [];
    const plan = { ...planCatalog(scope.value, planned.value.rows, planned.value.before, 'revert', deps, event.id), jobs: planned.value.jobs, concealed: concealedTasks(ctx, changed) };
    const output = (row: CatalogRow): AuditRevertOutput => ({ revertedEventId: eventId, entityType: kind.data, entity: auditRevertOutputSchema.shape.entity.parse(row.kind === 'task_relation' ? taskRelationToWire(row.value) : catalogWire(row)),
      ...(kind.data === 'epic' ? { tasks: visibleTaskItems(ctx, snapshot.projects, changed) } : {}) });
    const result = await executePlan(plan, request, output, serialize, (write) => deps.catalog.apply(write, snapshot.revision));
    if (!isCatalogRetry(result)) return result.ok && 'replayed' in result.value && result.value.replayed ? guardReplay(result.value) : result;
  }
  return err(appError('conflict', 'Workspace is changing; retry the request'));
};
