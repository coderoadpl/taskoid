import { z } from 'zod';
import { auditEventIdSchema } from './audit-id.js';
import { commentWireSchema } from './comment.js';
import { epicRecordWireSchema } from './epic.js';
import { epicIdSchema } from './epic-id.js';
import { taskRelationWireSchema } from './task-relation.js';
import { labelWireSchema } from './label.js';
import { projectWireSchema } from './project.js';
import { sectionWireSchema } from './section.js';
import { statusWireSchema } from './status.js';
import { taskListItemSchema, taskWireSchema } from './task.js';
import { dryRunSchema } from './write.js';

export const REVERTIBLE_ENTITY_TYPES = ['task', 'project', 'label', 'status', 'section', 'epic', 'task_relation', 'comment', 'epic_batch'] as const;
export { auditEventIdSchema } from './audit-id.js';
const epicBatchRevertedEntitySchema = z.strictObject({ id: auditEventIdSchema, epicIds: z.array(epicIdSchema).min(1).max(100) });
export const auditRevertOutputSchema = z.object({
  revertedEventId: auditEventIdSchema,
  entityType: z.enum(REVERTIBLE_ENTITY_TYPES),
  entity: z.union([taskWireSchema, projectWireSchema, labelWireSchema, statusWireSchema, sectionWireSchema, epicRecordWireSchema, taskRelationWireSchema, commentWireSchema, epicBatchRevertedEntitySchema]),
  tasks: z.array(taskListItemSchema).optional(),
});
export type AuditRevertOutput = z.infer<typeof auditRevertOutputSchema>;
export const auditRevertWriteOutputSchema = z.union([auditRevertOutputSchema, dryRunSchema(auditRevertOutputSchema)]);
