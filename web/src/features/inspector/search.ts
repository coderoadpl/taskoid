import { z } from 'zod';

import { TASK_REF_PATTERN } from './core/index.js';

export const inspectorSearchSchema = z.object({
  task: z.string().regex(TASK_REF_PATTERN).optional().catch(undefined),
});
