import { z } from 'zod';
import { commentWireSchema } from './comment.js';
import { epicRecordWireSchema } from './epic.js';
import { taskRelationWireSchema } from './task-relation.js';
import { labelWireSchema } from './label.js';
import { projectWireSchema } from './project.js';
import { sectionWireSchema } from './section.js';
import { statusWireSchema } from './status.js';
import { taskListItemSchema, taskWireSchema } from './task.js';
import { dryRunSchema } from './write.js';

export const REVERTIBLE_ENTITY_TYPES = ['task', 'project', 'label', 'status', 'section', 'epic', 'task_relation', 'comment'] as const;
export const auditEventIdSchema = z.string().regex(/^aud_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
export const auditRevertOutputSchema = z.object({
  revertedEventId: auditEventIdSchema,
  entityType: z.enum(REVERTIBLE_ENTITY_TYPES),
  entity: z.union([taskWireSchema, projectWireSchema, labelWireSchema, statusWireSchema, sectionWireSchema, epicRecordWireSchema, taskRelationWireSchema, commentWireSchema]),
  tasks: z.array(taskListItemSchema).optional(),
});
export type AuditRevertOutput = z.infer<typeof auditRevertOutputSchema>;
export const auditRevertWriteOutputSchema = z.union([auditRevertOutputSchema, dryRunSchema(auditRevertOutputSchema)]);
