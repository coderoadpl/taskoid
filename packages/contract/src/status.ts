import { z } from 'zod';
import { decodePublicId, encodePublicId, statusSchema, type Status } from '@taskoid/domain';
import { dryRunSchema } from './write.js';
import { projectIdSchema } from './project.js';

export const statusIdSchema = z.string().regex(/^sts_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
export const statusIdInputSchema = statusIdSchema.transform((id) => decodePublicId('sts', id)).pipe(z.uuid());
export const statusWireSchema = statusSchema.omit({ tenantId: true, deletedAt: true, createdAt: true, updatedAt: true, version: true }).extend({
  id: statusIdSchema, projectId: projectIdSchema, version: statusSchema.shape.version.optional(),
});
export const statusToWire = (value: Status) => ({ ...statusWireSchema.parse({
  ...value, id: encodePublicId('sts', value.id), projectId: encodePublicId('prj', value.projectId),
}), version: value.version });
export const statusWriteOutputSchema = z.union([statusWireSchema, dryRunSchema(statusWireSchema)]);
