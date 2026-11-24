import { z } from 'zod';

import { decodePublicId, encodePublicId, taskSchema, type Task } from '@taskoid/domain';

export const taskIdSchema = z.string().regex(/^tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/, 'Invalid public task id');

export const taskWireSchema = taskSchema.extend({ id: taskIdSchema });

export const taskIdInputSchema = taskIdSchema.transform((id) => decodePublicId('tsk', id)).pipe(z.uuid());

export const taskToWire = (task: Task): z.output<typeof taskWireSchema> =>
  taskWireSchema.parse({ ...task, id: encodePublicId('tsk', task.id) });
