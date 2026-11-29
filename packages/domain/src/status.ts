import { z } from 'zod';
import { catalogNameSchema } from './catalog-validation.js';
import { rankSchema, generateKeyBetween } from './rank.js';
import { colorTokenSchema } from './project.js';
import { appError, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';

export const statusCategorySchema = z.enum(['backlog', 'unstarted', 'started', 'completed', 'cancelled']);
export const wipLimitSchema = z.number().int().min(1).max(999);
export const statusSchema = z.object({
  id: z.uuid(), tenantId: z.string(), projectId: z.uuid(), name: catalogNameSchema(40),
  category: statusCategorySchema, color: colorTokenSchema, rank: rankSchema, isDefault: z.boolean(), wipLimit: wipLimitSchema.nullable().default(null),
  archivedAt: z.iso.datetime().nullable(), deletedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), version: z.number().int().positive(),
});
export type Status = z.infer<typeof statusSchema>;
export const validateStatusSet = (statuses: readonly Status[]): Result<true, AppError> => {
  const live = statuses.filter((s) => s.archivedAt === null && s.deletedAt === null);
  if (live.filter((s) => s.isDefault).length !== 1) return err(appError('conflict', 'A project needs exactly one live default status'));
  if (!live.some((s) => s.category === 'completed')) return err(appError('conflict', 'A project needs a live completed status'));
  if (!live.some((s) => !['completed', 'cancelled'].includes(s.category))) return err(appError('conflict', 'A project needs a live non-terminal status'));
  return ok(true);
};
export const defaultStatuses = (projectId: string, tenantId: string, at: string, nextId: () => string): Status[] => {
  let rank: string | null = null;
  return ([['Backlog', 'backlog'], ['Todo', 'unstarted'], ['In progress', 'started'], ['Review', 'started'], ['Done', 'completed'], ['Cancelled', 'cancelled']] as const).map(([name, category]) => {
    rank = generateKeyBetween(rank, null);
    return { id: nextId(), tenantId, projectId, name, category, color: 'gray', rank, isDefault: category === 'unstarted', wipLimit: null, archivedAt: null, deletedAt: null, createdAt: at, updatedAt: at, version: 1 };
  });
};
