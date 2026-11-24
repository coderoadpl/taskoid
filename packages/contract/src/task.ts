import { z } from 'zod';
import { decodePublicId, encodePublicId, newTaskSchema, taskSchema, type Task } from '@taskoid/domain';
import { projectIdSchema } from './project.js';
import { statusIdSchema } from './status.js';
import { sectionIdSchema } from './section.js';
import { labelIdSchema } from './label.js';
import { pageQueryInputSchema } from './pagination.js';

export const taskIdSchema = z.string().regex(/^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/, 'Invalid public task id');
const actorIdSchema = z.string().regex(/^act_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
export const taskIdInputSchema = taskIdSchema.transform((id) => decodePublicId('tsk', id)).pipe(z.uuid());
export const taskCreateInputSchema = newTaskSchema.extend({
  title: newTaskSchema.shape.title.meta({ description: 'Leading and trailing whitespace is trimmed before validating the 1–500 UTF-16 code-unit length required by v1 clients. JSON Schema length constraints describe the normalized value, not the raw input; supplementary characters consume two code units.', pattern: '\\S' }),
  projectId: projectIdSchema.optional(), statusId: statusIdSchema.optional(), sectionId: sectionIdSchema.nullable().default(null),
  labelIds: z.array(labelIdSchema).max(100).refine((ids) => new Set(ids).size === ids.length, 'Duplicate labels').default([]), assigneeActorId: actorIdSchema.nullable().default(null),
});
export type TaskCreateInput = z.input<typeof taskCreateInputSchema>;
export const tasksFilterSchema = pageQueryInputSchema.extend({ projectId: projectIdSchema.optional(), statusId: statusIdSchema.optional(), labelId: labelIdSchema.optional() }).strict();
export type TasksFilter = z.input<typeof tasksFilterSchema>;
export const taskWireSchema = taskSchema.omit({ deletedAt: true }).extend({
  id: taskIdSchema, workspaceId: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), projectId: projectIdSchema, statusId: statusIdSchema,
  sectionId: sectionIdSchema.nullable(), labelIds: z.array(labelIdSchema), assigneeActorId: actorIdSchema.nullable(), createdByActorId: actorIdSchema, updatedByActorId: actorIdSchema,
});
export const taskListItemSchema = taskWireSchema.omit({ description: true });
export const taskToWire = (task: Task) => taskWireSchema.parse({ ...task,
  id: encodePublicId('tsk', task.id), workspaceId: encodePublicId('wsp', task.workspaceId), projectId: encodePublicId('prj', task.projectId), statusId: encodePublicId('sts', task.statusId),
  sectionId: task.sectionId === null ? null : encodePublicId('sec', task.sectionId), labelIds: task.labelIds.map((id) => encodePublicId('lbl', id)),
  assigneeActorId: task.assigneeActorId === null ? null : encodePublicId('act', task.assigneeActorId), createdByActorId: encodePublicId('act', task.createdByActorId), updatedByActorId: encodePublicId('act', task.updatedByActorId),
});
export const taskListItem = (task: Task) => taskListItemSchema.parse(taskToWire(task));
