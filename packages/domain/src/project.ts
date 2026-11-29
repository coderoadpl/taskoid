import { z } from 'zod';
import { catalogNameSchema, catalogTextSchema } from './catalog-validation.js';
import { appError, validation, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';

export const colorTokenSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const projectFieldsSchema = z.object({
  key: z.string().regex(/^[A-Z]{2,6}$/), name: catalogNameSchema(120),
  description: catalogTextSchema.refine((s) => new TextEncoder().encode(s).length <= 32768, 'Description exceeds 32 KiB'),
  color: colorTokenSchema, icon: catalogTextSchema.min(1).max(120).nullable(),
  sensitivity: z.enum(['normal', 'sensitive']), parentId: z.uuid().nullable(),
  estimateScheme: z.enum(['count', 'points', 'minutes']),
});
export const newProjectSchema = projectFieldsSchema.extend({
  description: projectFieldsSchema.shape.description.default(''), color: colorTokenSchema.default('gray'),
  icon: projectFieldsSchema.shape.icon.default(null), sensitivity: projectFieldsSchema.shape.sensitivity.default('normal'),
  parentId: projectFieldsSchema.shape.parentId.default(null), estimateScheme: projectFieldsSchema.shape.estimateScheme.default('count'),
}).strict();
export const projectUpdateSchema = projectFieldsSchema.partial().strict().refine((v) => Object.keys(v).length > 0, 'Supply a field');
export const projectSchema = projectFieldsSchema.extend({
  id: z.uuid(), tenantId: z.string(), isInbox: z.boolean(), archivedAt: z.iso.datetime().nullable(),
  deletedAt: z.iso.datetime().nullable(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), version: z.number().int().positive(),
});
export type Project = z.infer<typeof projectSchema>;
export const openTaskCountSchema = z.number().int().nonnegative();
export type ProjectListItem = Project & { openTaskCount?: z.infer<typeof openTaskCountSchema> };

export const validateProjectTree = (projects: readonly Project[]): Result<true, AppError> => {
  const live = projects.filter((p) => p.deletedAt === null);
  for (const project of live) {
    const seen = new Set<string>();
    let current: Project | undefined = project;
    while (current) {
      if (seen.has(current.id)) return err(validation('Project move would create a cycle'));
      seen.add(current.id);
      if (seen.size > 3) return err(validation('Project depth cannot exceed 3'));
      if (current.parentId === null) break;
      current = live.find((p) => p.id === current?.parentId);
      if (!current) return err(appError('conflict', 'Parent must be a live project in this workspace'));
    }
  }
  if (new Set(live.map((p) => p.key)).size !== live.length) return err(appError('conflict', 'Project key is already in use'));
  return ok(true);
};
