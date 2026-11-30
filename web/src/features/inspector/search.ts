import { z } from 'zod';

import { TASK_REF_PATTERN, type ActivityTab } from './core/index.js';

const ACTIVITY_TABS = ['all', 'comments', 'history'] as const satisfies readonly ActivityTab[];

export const inspectorSearchSchema = z.object({
  task: z.string().regex(TASK_REF_PATTERN).optional().catch(undefined),
  tab: z.enum(ACTIVITY_TABS).optional().catch(undefined),
});

export const commentsPageRedirect = (taskRef: string) => ({ task: taskRef.toUpperCase(), tab: 'comments' as const });
