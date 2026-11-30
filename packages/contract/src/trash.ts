import { z } from 'zod';
import { pageQueryInputSchema, pageSchema } from './pagination.js';
import { projectIdSchema } from './project.js';

export const TRASH_ENTITY_TYPES = ['task', 'project', 'label', 'epic', 'comment'] as const;
export const trashQuerySchema = pageQueryInputSchema.extend({ entityType: z.enum(TRASH_ENTITY_TYPES).optional() }).strict();
export type TrashQuery = z.input<typeof trashQuerySchema>;
export const trashItemSchema = z.object({
  entityType: z.enum(TRASH_ENTITY_TYPES),
  id: z.string().regex(/^(tsk|prj|lbl|epc|cmt)_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
  name: z.string(),
  ref: z.string().nullable(),
  projectId: projectIdSchema.nullable(),
  deletedAt: z.iso.datetime(),
  deletedByActorId: z.string().regex(/^act_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).nullable(),
  version: z.number().int().positive(),
});
export const trashPageSchema = pageSchema(trashItemSchema);
