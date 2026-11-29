import { z } from 'zod';

import { projectIdSchema } from '@taskoid/contract';

export const tasksSearchSchema = z.object({ project: projectIdSchema.optional().catch(undefined) });
