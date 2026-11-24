import { z } from 'zod';
import { catalogNameSchema } from './catalog-validation.js';
import { colorTokenSchema } from './project.js';
import { rankSchema } from './rank.js';

export const newLabelSchema = z.object({ name: catalogNameSchema(60), color: colorTokenSchema.default('gray') }).strict();
export const labelUpdateSchema = z.object({ name: catalogNameSchema(60).optional(), color: colorTokenSchema.optional() }).strict().refine((v) => Object.keys(v).length > 0, 'Supply a field');
export const labelSchema = newLabelSchema.extend({
  id: z.uuid(), tenantId: z.string(), workspaceId: z.uuid(), rank: rankSchema,
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(), version: z.number().int().positive(),
}).strip();
export type Label = z.infer<typeof labelSchema>;
export type NewLabel = z.input<typeof newLabelSchema>;
