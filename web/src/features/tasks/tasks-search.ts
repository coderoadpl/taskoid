import { z } from 'zod';

import { epicIdSchema, projectIdSchema } from '@taskoid/contract';

export const tasksViewSchema = z.enum(['list', 'board']);
export type TasksView = z.infer<typeof tasksViewSchema>;

export const tasksSearchSchema = z.object({
  project: projectIdSchema.optional().catch(undefined),
  epic: epicIdSchema.optional().catch(undefined),
  view: tasksViewSchema.optional().catch(undefined),
});
