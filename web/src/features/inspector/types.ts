import type { z } from 'zod';

import type { auditEventWireSchema, commentWireSchema, taskGetOutputSchema, taskListItemSchema, taskWireSchema } from '@taskoid/contract';

export type TaskDetail = z.output<typeof taskGetOutputSchema>;
export type TaskWire = TaskDetail['task'];
export type TaskRecord = z.output<typeof taskWireSchema>;
export type TaskListItem = z.output<typeof taskListItemSchema>;
export type CommentWire = z.output<typeof commentWireSchema>;
export type AuditWire = z.output<typeof auditEventWireSchema>;

export type TaskFields = Partial<Pick<TaskWire,
  'title' | 'description' | 'statusId' | 'priority' | 'due' | 'deadline' | 'labelIds' | 'epicId' | 'assigneeActorId' | 'estimate'>>;
export type TaskField = keyof TaskFields;
