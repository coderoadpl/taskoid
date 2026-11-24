import { z } from 'zod';
import { decodePublicId, encodePublicId, sectionSchema, type Section } from '@taskoid/domain';
import { dryRunSchema } from './write.js';
import { projectIdSchema } from './project.js';

export const sectionIdSchema = z.string().regex(/^sec_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
export const sectionIdInputSchema = sectionIdSchema.transform((id) => decodePublicId('sec', id)).pipe(z.uuid());
export const sectionWireSchema = sectionSchema.omit({ tenantId: true, deletedAt: true, createdAt: true, updatedAt: true, version: true }).extend({
  id: sectionIdSchema, projectId: projectIdSchema, version: sectionSchema.shape.version.optional(),
});
export const sectionToWire = (value: Section) => ({ ...sectionWireSchema.parse({
  ...value, id: encodePublicId('sec', value.id), projectId: encodePublicId('prj', value.projectId),
}), version: value.version });
export const sectionWriteOutputSchema = z.union([sectionWireSchema, dryRunSchema(sectionWireSchema)]);
