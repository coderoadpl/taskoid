import { z } from 'zod';
import { catalogNameSchema } from './catalog-validation.js';
import { rankSchema } from './rank.js';
export const sectionSchema = z.object({
  id: z.uuid(), tenantId: z.string(), projectId: z.uuid(), name: catalogNameSchema(120), rank: rankSchema,
  archivedAt: z.iso.datetime().nullable(), deletedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), version: z.number().int().positive(),
});
export type Section = z.infer<typeof sectionSchema>;
