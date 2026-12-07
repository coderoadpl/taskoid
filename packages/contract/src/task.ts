import { z } from 'zod';
import { decodePublicId, encodePublicId, newTaskSchema, taskSchema, type Task } from '@taskoid/domain';
import { projectIdSchema } from './project.js';
import { statusIdSchema } from './status.js';
import { sectionIdSchema } from './section.js';
import { labelIdSchema } from './label.js';
import { pageQueryInputSchema } from './pagination.js';
import { actorIdSchema, epicIdSchema } from './epic-id.js';

export const taskIdSchema = z.string().regex(/^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/, 'Invalid public task id');
export const taskIdInputSchema = taskIdSchema.transform((id) => decodePublicId('tsk', id)).pipe(z.uuid());
export const taskCreateInputSchema = newTaskSchema.extend({
  title: newTaskSchema.shape.title.meta({ description: 'Leading and trailing whitespace is trimmed before validating the 1–500 UTF-16 code-unit length required by v1 clients. JSON Schema length constraints describe the normalized value, not the raw input; supplementary characters consume two code units.', pattern: '\\S' }),
  parentId: taskIdSchema.refine((id) => taskIdInputSchema.safeParse(id).success, 'Invalid parent task UUID').nullable().default(null),
  projectId: projectIdSchema.optional(), statusId: statusIdSchema.optional(), sectionId: sectionIdSchema.nullable().default(null), epicId: epicIdSchema.nullable().optional(),
  labelIds: z.array(labelIdSchema).max(100).refine((ids) => new Set(ids).size === ids.length, 'Duplicate labels').default([]), assigneeActorId: actorIdSchema.nullable().default(null),
});
export type TaskCreateInput = z.input<typeof taskCreateInputSchema>;
const localDayFilter = (description: string) => z.iso.date().refine((day) => !day.startsWith('0000'), 'Year must be between 0001 and 9999').optional().meta({ description });
export const tasksFilterSchema = pageQueryInputSchema.extend({
  projectId: projectIdSchema.optional(), statusId: statusIdSchema.optional(), labelId: labelIdSchema.optional(), epicId: epicIdSchema.optional(),
  dueFrom: localDayFilter('Due on or after this local day; an instant counts by its own zone.'), dueTo: localDayFilter('Due on or before this local day; with open=true and yesterday this is the overdue list.'),
  deadlineFrom: localDayFilter('Deadline on or after this local day.'), deadlineTo: localDayFilter('Deadline on or before this local day.'),
  hasDue: z.enum(['true', 'false']).optional(), open: z.enum(['true', 'false']).optional().meta({ description: 'true keeps only tasks outside the completed and cancelled categories; false keeps only completed and cancelled tasks.' }),
}).strict();
export type TasksFilter = z.input<typeof tasksFilterSchema>;
export const taskWireSchema = taskSchema.omit({ deletedAt: true, deletionId: true, epicLinkSeq: true }).extend({
  id: taskIdSchema, workspaceId: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), projectId: projectIdSchema, statusId: statusIdSchema,
  parentId: taskIdSchema.nullable().default(null).optional(), sectionId: sectionIdSchema.nullable(), epicId: epicIdSchema.nullable().default(null).optional(), labelIds: z.array(labelIdSchema), assigneeActorId: actorIdSchema.nullable(), createdByActorId: actorIdSchema, updatedByActorId: actorIdSchema,
});
export const taskListItemSchema = taskWireSchema.omit({ description: true }).extend({
  openBlockerCount: z.number().int().nonnegative().optional(),
  openBlockerRef: z.string().nullable().optional(),
});
export const taskToWire = (task: Task) => taskWireSchema.parse({ ...task,
  id: encodePublicId('tsk', task.id), parentId: task.parentId === null ? null : encodePublicId('tsk', task.parentId), workspaceId: encodePublicId('wsp', task.workspaceId), projectId: encodePublicId('prj', task.projectId), statusId: encodePublicId('sts', task.statusId),
  sectionId: task.sectionId === null ? null : encodePublicId('sec', task.sectionId), labelIds: task.labelIds.map((id) => encodePublicId('lbl', id)),
  epicId: task.epicId === null ? null : encodePublicId('epc', task.epicId),
  assigneeActorId: task.assigneeActorId === null ? null : encodePublicId('act', task.assigneeActorId), createdByActorId: encodePublicId('act', task.createdByActorId), updatedByActorId: encodePublicId('act', task.updatedByActorId),
});
export const taskListItem = (task: Task) => taskListItemSchema.parse(taskToWire(task));

export const taskPositionSchema = z.object({ before: taskIdSchema.optional(), after: taskIdSchema.optional() }).strict();
export const taskUpdateInputSchema = taskCreateInputSchema.omit({ allowTerminal: true, completedAt: true }).extend({
  description: taskCreateInputSchema.shape.description.removeDefault(), priority: taskCreateInputSchema.shape.priority.removeDefault(),
  parentId: taskCreateInputSchema.shape.parentId.removeDefault(), sectionId: taskCreateInputSchema.shape.sectionId.removeDefault(), epicId: taskCreateInputSchema.shape.epicId,
  due: taskCreateInputSchema.shape.due.removeDefault(), deadline: taskCreateInputSchema.shape.deadline.removeDefault(), start: taskCreateInputSchema.shape.start.removeDefault(),
  durationMinutes: taskCreateInputSchema.shape.durationMinutes.removeDefault(), estimate: taskCreateInputSchema.shape.estimate.removeDefault(),
  blocked: taskCreateInputSchema.shape.blocked.removeDefault(), blockedReason: taskCreateInputSchema.shape.blockedReason.removeDefault(),
  assigneeActorId: taskCreateInputSchema.shape.assigneeActorId.removeDefault(), externalRefs: taskCreateInputSchema.shape.externalRefs.removeDefault(),
  labelIds: z.union([taskCreateInputSchema.shape.labelIds.removeDefault(), z.object({ add: z.array(labelIdSchema).max(100).optional(), remove: z.array(labelIdSchema).max(100).optional() }).strict().refine((value) => (value.add?.length ?? 0) + (value.remove?.length ?? 0) > 0, 'Label operators must change at least one label')]),
}).partial().extend({
  position: taskPositionSchema.optional(), cascade: z.enum(['complete', 'cancel']).optional(),
}).strict().refine((value) => Object.entries(value).some(([key, field]) => key !== 'cascade' && field !== undefined), 'At least one task field is required');
export const taskIntentInputSchema = z.object({ statusId: statusIdSchema.optional(), cascade: z.enum(['complete', 'cancel']).optional() }).strict();
export type TaskUpdateInput = z.input<typeof taskUpdateInputSchema>;
export type TaskIntentInput = z.input<typeof taskIntentInputSchema>;
export const ifMatchSchema = z.string().regex(/^"[1-9][0-9]*"$/).refine((v) => Number.isSafeInteger(Number(v.slice(1, -1))), 'Version must be a safe integer');
