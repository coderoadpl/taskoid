import { z } from 'zod';
import {
  commentSchema, epicSchema, workLogTaskLinkSchema, epicStateSchema, labelSchema, quickAddMetadataSchema, taskRelationSchema, taskSchema, taskStatusAction, encodePublicId, appError, err, fieldChangeSchema, generateKeyBetween, ok, projectSchema, sectionSchema, statusSchema,
  type AppError, type Result, type Project, type ProjectListItem, type PageRequest, type Label,
} from '@taskoid/domain';
import { commentToWire, epicRecordToWire, taskRelationToWire, ifMatchSchema, labelToWire, taskToWire, taskWireSchema, projectToWire, sectionToWire, statusToWire } from '@taskoid/contract';
import type { Clock, IdGenerator } from './ports.js';
import { executePlan, type AppliedWrite, type ChangeSet, type PlannedWrite, type StoredResponse, type WriteRequest } from './write.js';

export const taskCascadeSchema = taskSchema.pick({
  id: true, tenantId: true, parentId: true, rank: true, projectId: true, statusId: true, statusCategory: true, sectionId: true, ref: true, labelIds: true,
  createdAt: true, updatedAt: true, updatedByActorId: true, deletedAt: true, completedAt: true, cancelledAt: true, version: true, epicId: true, epicLinkSeq: true,
});
const taskCascadeWireSchema = taskWireSchema.pick({
  id: true, tenantId: true, parentId: true, rank: true, projectId: true, statusId: true, statusCategory: true, sectionId: true, ref: true, labelIds: true,
  createdAt: true, updatedAt: true, updatedByActorId: true, completedAt: true, cancelledAt: true, version: true, epicId: true,
});
const taskCascadeWire = (task: z.infer<typeof taskCascadeSchema>) => taskCascadeWireSchema.parse({ ...task,
  id: encodePublicId('tsk', task.id), parentId: task.parentId === null ? null : encodePublicId('tsk', task.parentId), projectId: encodePublicId('prj', task.projectId), statusId: encodePublicId('sts', task.statusId),
  sectionId: task.sectionId === null ? null : encodePublicId('sec', task.sectionId), labelIds: task.labelIds.map((id) => encodePublicId('lbl', id)),
  updatedByActorId: encodePublicId('act', task.updatedByActorId), epicId: task.epicId === null ? null : encodePublicId('epc', task.epicId),
});
export type CascadeTask = z.infer<typeof taskCascadeSchema>;
const causeSchema = z.object({ kind: z.enum(['task', 'epic']), id: z.uuid() }).optional();
const detachGroupSchema = z.object({ groupId: z.uuid(), taskIds: z.array(z.uuid()) });
const workLogLinkRowSchema = z.object({ workLogId: z.uuid(), taskId: z.uuid() });
const catalogRowSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('comment'), value: commentSchema }),
  z.object({ kind: z.literal('task_relation'), value: taskRelationSchema, operation: z.literal('delete').optional() }),
  z.object({ kind: z.literal('task'), value: taskSchema, causedBy: causeSchema, epicLink: z.enum(['keep', 'advance']).optional(), quickAdd: quickAddMetadataSchema.optional() }),
  z.object({ kind: z.literal('task-cascade'), value: taskCascadeSchema, advanceRefCounter: z.boolean().optional(), causedBy: causeSchema }),
  z.object({ kind: z.literal('epic'), value: epicSchema, detachGroup: detachGroupSchema.optional(), advanceEpicCounter: z.boolean().optional(),
    workLogLinks: z.array(workLogLinkRowSchema).optional(), workLogUnlinks: z.array(workLogLinkRowSchema).optional() }),
  z.object({ kind: z.literal('label'), value: labelSchema }),
  z.object({ kind: z.literal('project'), value: projectSchema }),
  z.object({ kind: z.literal('status'), value: statusSchema, operation: z.literal('delete').optional() }),
  z.object({ kind: z.literal('section'), value: sectionSchema, operation: z.literal('delete').optional() }),
]);
export type CatalogRow = z.infer<typeof catalogRowSchema>;
const fieldChangesSchema = fieldChangeSchema.array();
export const catalogSnapshotSchema = z.object({
  comment: commentSchema.nullable().default(null),
  commentTask: z.object({ id: z.uuid(), projectId: z.uuid() }).nullable().default(null),
  workspaceId: z.uuid().nullable().default(null), actors: z.array(z.object({ id: z.uuid(), disabledAt: z.string().nullable() })).default([]),
  lastTaskRanks: z.record(z.string(), z.string()).default({}), reservedTaskKeys: z.array(z.string()).default([]),
  taskTree: z.array(taskSchema.pick({ id: true, parentId: true, projectId: true, tenantId: true, rank: true, statusCategory: true, deletedAt: true, epicId: true }).extend({ ref: taskSchema.shape.ref.optional() })).default([]),
  wipCounts: z.record(z.uuid(), z.number().int().nonnegative()).default({}),
  epicStates: z.array(z.object({ id: z.uuid(), state: epicStateSchema, deletedAt: z.string().nullable() })).default([]),
  epics: z.array(epicSchema).default([]), nextEpicNumber: z.number().int().positive().default(1),
  epicDetachments: z.array(z.object({ groupId: z.uuid(), taskId: z.uuid(), linkSeq: z.string().regex(/^[1-9][0-9]*$/) })).default([]),
  externalRefOwners: z.array(z.object({ taskId: z.uuid(), projectId: z.uuid().nullable(), source: z.string(), id: z.string() })).default([]),
  relations: z.array(taskRelationSchema).default([]),
  importedAuditSourceIds: z.array(z.string()).default([]),
  workLogs: z.array(z.object({ id: z.uuid(), projectId: z.uuid().nullable(), links: z.array(workLogTaskLinkSchema) })).default([]),
  relationEndpoints: z.array(taskSchema.pick({ id: true, projectId: true, ref: true, deletedAt: true })).default([]),
  cascadeTasks: z.array(taskCascadeSchema).default([]),
  tasks: z.array(taskSchema).default([]), labels: z.array(labelSchema).default([]), refNumbers: z.record(z.string(), z.number().int().positive()).default({}),
  revision: z.number().int().nonnegative(), projects: z.array(projectSchema), statuses: z.array(statusSchema), sections: z.array(sectionSchema),
});
export type CatalogSnapshot = z.infer<typeof catalogSnapshotSchema>;
type CatalogChild = Extract<CatalogRow, { kind: 'status' | 'section' }>;
interface CatalogChildPage { after: { rank: string; id: string } | null; limit: number; includeArchived: boolean }
interface CatalogSelection {
  commentWrite?: { id: string } | { task: { id: string } | { ref: string } };
  relationWrite?: { keys: readonly ({ id: string } | { ref: string })[]; relationId?: string; checkGraph?: boolean; includeTrashed?: boolean };
  taskWrite?: { descendants?: boolean; tree?: boolean; idOrRef: string; externalRefs: { source: string; id: string }[] };
  taskTree?: boolean;
  wipCounts?: { idOrRef: string; projectId: string | null };
  reservedTaskKeys?: boolean;
  taskProjectId?: string;
  taskStatusId?: string;
  taskSectionId?: string;
  taskLabelId?: string;
  taskCreate?: { projectId?: string | undefined; labelIds: string[]; assigneeActorId: string | null; externalRefs: { source: string; id: string }[] };
  taskBulk?: { live: string[]; trashed: string[]; externalRefs: { source: string; id: string }[] };
  trashedProjectId?: string;
  trashedLabelId?: string;
  epicStates?: boolean;
  epicWrite?: { idOrRef: string | null; tasks: boolean; groups: string[]; deletionGroup: boolean };
  epicBatch?: { rootIds: string[] } | { epicIds: string[] };
  workLogs?: string[];
  importedAudit?: { taskId: string };
}
export interface ProjectCatalog {
  findLabel(tenantId: string, id: string): Promise<Label | null>;
  listLabels(tenantId: string, page: PageRequest): Promise<Label[]>;
  labelNameExists(tenantId: string, name: string, exceptId: string, revision: number): Promise<boolean | null>;
  recordReceipt(tenantId: string, revision: number, resultingIds: string[], request: WriteRequest, response: StoredResponse): Promise<Result<AppliedWrite, AppError>>;
  findProject(tenantId: string, id: string): Promise<Project | null>;
  listProjects(tenantId: string, page: PageRequest & { includeArchived: boolean; includeOpenTaskCount?: boolean }): Promise<ProjectListItem[]>;
  findChild(tenantId: string, kind: 'status' | 'section', id: string): Promise<CatalogChild | null>;
  listChildren(tenantId: string, kind: 'status' | 'section', projectId: string, page: CatalogChildPage): Promise<CatalogChild[]>;
  replay(tenantId: string, request: WriteRequest): Promise<Result<AppliedWrite | null, AppError>>;
  snapshot(tenantId: string, selection?: CatalogSelection): Promise<CatalogSnapshot>;
  statusReferences(tenantId: string, statusId: string): Promise<number>;
  apply(plan: PlannedWrite<CatalogRow>, revision: number): Promise<Result<AppliedWrite, AppError>>;
}
export interface CatalogDeps { catalog: ProjectCatalog; ids: IdGenerator; clock: Clock }

type VersionedCatalogRow = Exclude<CatalogRow, { kind: 'task_relation' }>;
export const catalogWire = (row: VersionedCatalogRow) => {
  switch (row.kind) {
    case 'comment': return commentToWire(row.value);
    case 'task': return taskToWire(row.value);
    case 'task-cascade': return taskCascadeWire(row.value);
    case 'label': return labelToWire(row.value);
    case 'project': return projectToWire(row.value);
    case 'status': return statusToWire(row.value);
    case 'section': return sectionToWire(row.value);
    case 'epic': return epicRecordToWire(row.value);
  }
};
const catalogAuditState = (row: CatalogRow) => row.kind === 'task_relation' ? taskRelationToWire(row.value) : row.kind === 'comment' ? commentToWire(row.value) : ({
  ...catalogWire(row), deletedAt: row.value.deletedAt,
  createdAt: row.value.createdAt, updatedAt: row.value.updatedAt, version: row.value.version,
  ...(row.kind === 'epic' ? { detachGroupId: row.detachGroup?.groupId ?? null } : {}),
});
const lifecycle = (previous: CatalogRow | undefined, row: CatalogRow) => previous === undefined || previous.kind === 'task_relation' || row.kind === 'task_relation' ? null
  : previous.value.deletedAt === null && row.value.deletedAt !== null ? 'delete'
  : previous.value.deletedAt !== null && row.value.deletedAt === null ? 'restore' : null;
export const planCatalog = (tenantId: string, rows: CatalogRow[], before: CatalogRow[], action: string, deps: Pick<CatalogDeps, 'ids'>, revertedEventId?: string): ChangeSet<CatalogRow> => {
  rows = rows.map((row) => catalogRowSchema.parse(row));
  const result = rows[0];
  if (!result) throw new Error('A catalog plan needs a result');
  const previousRows = new Map(before.map((row) => [row.kind + ':' + row.value.id, row]));
  const eventIds = rows.map(() => deps.ids.nextId());
  const eventOf = (cause: { kind: 'task' | 'epic'; id: string }) => eventIds[rows.findIndex((row) => row.value.id === cause.id && (cause.kind === 'epic') === (row.kind === 'epic'))];
  return { tenantId, result, rows, audit: rows.map((row, index) => {
    const previous = previousRows.get(row.kind + ':' + row.value.id);
    const entityType = row.kind === 'task-cascade' ? 'task' : row.kind;
    const state = catalogAuditState(row);
    const old = previous ? Object.fromEntries(Object.entries(catalogAuditState(previous))) : {};
    const changes = 'operation' in row && row.operation === 'delete'
      ? Object.entries(old).map(([field, before]) => ({ field, before, after: null }))
      : Object.entries(state).filter(([field, value]) => JSON.stringify(old[field]) !== JSON.stringify(value)).map(([field, after]) => ({ field, before: old[field] ?? null, after }));
    const transition = (row.kind === 'task' || row.kind === 'task-cascade') && (previous?.kind === 'task' || previous?.kind === 'task-cascade') && row.value.statusCategory !== previous.value.statusCategory
      ? taskStatusAction(previous.value.statusCategory, row.value.statusCategory) : null;
    const taskAction = transition === 'complete' ? 'completed' : transition === 'cancel' ? 'cancelled' : transition === 'reopen' ? 'reopened' : 'update';
    const reverting = revertedEventId !== undefined && row === result;
    const change = lifecycle(previous, row);
    const causeEventId = 'causedBy' in row && row.causedBy ? eventOf(row.causedBy) : undefined;
    return { id: eventIds[index] ?? deps.ids.nextId(), entityType, entityId: state.id,
      action: reverting ? `${entityType}.revert` : change ? `${entityType}.${change}`
        : entityType === 'task' && previous ? 'task.' + taskAction : `${entityType}.${previous ? row === result ? action : 'update' : 'create'}`,
      changes: fieldChangesSchema.parse(changes),
      ...(reverting ? { revertedEventId } : {}),
      ...(causeEventId === undefined ? {} : { causeEventId }),
    };
  }) };
};
export const planCatalogBatch = (tenantId: string, rows: CatalogRow[], before: CatalogRow[], primaryAudit: NonNullable<ChangeSet<CatalogRow>['primaryAudit']>, deps: Pick<CatalogDeps, 'ids'>): ChangeSet<CatalogRow> => {
  const plan = planCatalog(tenantId, rows, before, 'update', deps);
  return { ...plan, primaryAudit, audit: plan.audit.map((event) => ({ ...event, causeEventId: primaryAudit.id })) };
};

export const checkCatalogCondition = (row: VersionedCatalogRow, request: WriteRequest): Result<true, AppError> => {
  if (request.ifMatch === undefined) return ok(true);
  if (!ifMatchSchema.safeParse(request.ifMatch).success) return err(appError('validation', 'Invalid If-Match validator'));
  return request.ifMatch === '"' + row.value.version + '"' ? ok(true) : err(appError('precondition_failed', 'Resource version has changed', { current: catalogWire(row) }));
};
export const applyCatalog = (plan: ChangeSet<CatalogRow>, snapshot: CatalogSnapshot, deps: CatalogDeps, request: WriteRequest,
  serialize: (data: ReturnType<typeof catalogWire>) => StoredResponse) =>
  executePlan(plan, request, (row) => {
    if (row.kind === 'task_relation') throw new Error('Expected a versioned catalog write');
    return catalogWire(row);
  }, serialize, (write) => deps.catalog.apply(write, snapshot.revision));

export const isCatalogRetry = (result: Result<unknown, AppError>) => !result.ok && result.error.code === 'conflict'
  && typeof result.error.details === 'object' && result.error.details !== null && 'reason' in result.error.details
  && ['workspace_changed', 'rank_collision'].includes(String(result.error.details.reason));

export const catalogRank = (rows: readonly { id: string; rank: string; deletedAt: string | null }[], movingId: string | null,
  anchors: { lower?: string | undefined; upper?: string | undefined }): Result<string, AppError> => {
  const candidates = rows.filter((row) => row.deletedAt === null && row.id !== movingId).sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0);
  const lowerAnchor = anchors.lower === undefined ? undefined : candidates.find((s) => s.id === anchors.lower);
  const upperAnchor = anchors.upper === undefined ? undefined : candidates.find((s) => s.id === anchors.upper);
  if ((anchors.lower !== undefined && !lowerAnchor) || (anchors.upper !== undefined && !upperAnchor)) return err(appError('validation', 'Rank anchors must belong to this project and cannot reference the moving item'));
  if (lowerAnchor && upperAnchor && lowerAnchor.rank >= upperAnchor.rank) return err(appError('validation', 'Rank anchors must be ascending'));
  let lower = lowerAnchor?.rank ?? null;
  let upper = upperAnchor?.rank ?? null;
  if (lowerAnchor) upper = candidates.find((s) => s.rank > lowerAnchor.rank)?.rank ?? null;
  else if (upperAnchor) lower = candidates.filter((s) => s.rank < upperAnchor.rank).at(-1)?.rank ?? null;
  else lower = candidates.at(-1)?.rank ?? null;
  return ok(generateKeyBetween(lower, upper));
};
