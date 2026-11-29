import { z } from 'zod';
import { decodePublicId, encodePublicId, openTaskCountSchema, projectSchema, type Project, type ProjectListItem } from '@taskoid/domain';
import { dryRunSchema } from './write.js';

const projectUuidSchema = z.uuid();
export const projectIdSchema = z.string().regex(/^prj_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).refine((id) => projectUuidSchema.safeParse(decodePublicId('prj', id)).success, 'Invalid project UUID');
export const projectIdInputSchema = projectIdSchema.transform((id) => decodePublicId('prj', id)).pipe(z.uuid());
export const projectWireSchema = projectSchema.omit({ tenantId: true, deletedAt: true }).extend({
  id: projectIdSchema, parentId: projectIdSchema.nullable(),
});
export const projectToWire = (value: Project) => projectWireSchema.parse({
  ...value, id: encodePublicId('prj', value.id), parentId: value.parentId === null ? null : encodePublicId('prj', value.parentId),
});
export const projectListItemWireSchema = projectWireSchema.extend({ openTaskCount: openTaskCountSchema.optional() });
export const projectListItemToWire = (project: ProjectListItem) => projectListItemWireSchema.parse({
  ...projectToWire(project),
  ...(project.openTaskCount === undefined ? {} : { openTaskCount: project.openTaskCount }),
});
export const projectWriteOutputSchema = z.union([projectWireSchema, dryRunSchema(projectWireSchema)]);
