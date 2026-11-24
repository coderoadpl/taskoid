import { z } from 'zod';
import { encodePublicId, labelSchema, type Label } from '@taskoid/domain';
import { dryRunSchema } from './write.js';
export const labelIdSchema = z.string().regex(/^lbl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
export const labelWireSchema = labelSchema.omit({ tenantId: true, deletedAt: true }).extend({ id: labelIdSchema, workspaceId: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/) });
export const labelToWire = (label: Label) => labelWireSchema.parse({ ...label, id: encodePublicId('lbl', label.id), workspaceId: encodePublicId('wsp', label.workspaceId) });
export const labelWriteOutputSchema = z.union([labelWireSchema, dryRunSchema(labelWireSchema)]);
