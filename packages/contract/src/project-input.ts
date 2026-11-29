import { z } from 'zod';
import { catalogNameSchema, newProjectSchema, projectFieldsSchema, colorTokenSchema, statusCategorySchema, wipLimitSchema } from '@taskoid/domain';
import { projectIdSchema } from './project.js';
import { statusIdSchema } from './status.js';
import { sectionIdSchema } from './section.js';
import { pageQueryInputSchema } from './pagination.js';

export const projectCreateInputSchema = newProjectSchema.extend({ parentId: projectIdSchema.nullable().default(null) });
export const projectUpdateInputSchema = projectFieldsSchema.extend({ parentId: projectIdSchema.nullable() }).partial().strict().refine((v) => Object.keys(v).length > 0, 'Supply a field');
const catalogListQuerySchema = pageQueryInputSchema.extend({ includeArchived: z.enum(['true', 'false']).optional() }).strict();
export const projectsListQuerySchema = catalogListQuerySchema.extend({
  includeOpenTaskCount: z.enum(['true', 'false']).optional(),
});
export const projectChildrenQuerySchema = catalogListQuerySchema.extend({ projectId: projectIdSchema });
export const statusCreateInputSchema = z.object({ projectId: projectIdSchema, name: catalogNameSchema(40), category: statusCategorySchema, color: colorTokenSchema.default('gray'), isDefault: z.boolean().default(false), wipLimit: wipLimitSchema.nullable().default(null).meta({ description: 'Soft work-in-progress limit of the board column; exceeding it only warns.' }) }).strict();
export const statusUpdateInputSchema = z.object({ name: catalogNameSchema(40).optional(), color: colorTokenSchema.optional(), isDefault: z.boolean().optional(), wipLimit: wipLimitSchema.nullable().optional(), archived: z.boolean().optional(), position: z.object({ before: statusIdSchema.optional(), after: statusIdSchema.optional() }).strict().optional(), before: statusIdSchema.meta({ deprecated: true, description: 'Legacy lower bound; use position.after instead.' }).optional(), after: statusIdSchema.meta({ deprecated: true, description: 'Legacy upper bound; use position.before instead.' }).optional() }).strict().refine((v) => Object.keys(v).length > 0, 'Supply a field');
export const statusDeleteInputSchema = z.object({ replacementStatusId: statusIdSchema.optional() }).strict();
export const sectionCreateInputSchema = z.object({ projectId: projectIdSchema, name: catalogNameSchema(120) }).strict();
export const sectionUpdateInputSchema = z.object({ name: catalogNameSchema(120).optional(), position: z.object({ before: sectionIdSchema.optional(), after: sectionIdSchema.optional() }).strict().optional(), before: sectionIdSchema.meta({ deprecated: true, description: 'Legacy lower bound; use position.after instead.' }).optional(), after: sectionIdSchema.meta({ deprecated: true, description: 'Legacy upper bound; use position.before instead.' }).optional() }).strict().refine((v) => Object.keys(v).length > 0, 'Supply a field');
export const emptyProjectInputSchema = z.object({}).strict();
export type ProjectCreateInput = z.input<typeof projectCreateInputSchema>;
export type ProjectUpdateInput = z.input<typeof projectUpdateInputSchema>;
export type StatusCreateInput = z.input<typeof statusCreateInputSchema>;
export type StatusUpdateInput = z.input<typeof statusUpdateInputSchema>;
export type StatusDeleteInput = z.input<typeof statusDeleteInputSchema>;
export type SectionCreateInput = z.input<typeof sectionCreateInputSchema>;
export type SectionUpdateInput = z.input<typeof sectionUpdateInputSchema>;

const rankCursorSchema = z.tuple([z.string().regex(/^[0-9A-Za-z]*[1-9A-Za-z]$/), z.uuid()]);
export const encodeRankCursor = (rank: string, id: string) => btoa(JSON.stringify([rank, id])).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const decodeRankCursor = (cursor: string) => {
  try {
    const parsed = rankCursorSchema.safeParse(JSON.parse(atob(cursor.replaceAll('-', '+').replaceAll('_', '/'))));
    return parsed.success ? { rank: parsed.data[0], id: parsed.data[1] } : null;
  } catch { return null; }
};
