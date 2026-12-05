import { z } from 'zod';
import { encodePublicId, workspaceSchema, type Workspace } from '@taskoid/domain';
import { dryRunSchema } from './write.js';

export const workspaceWireSchema = workspaceSchema.omit({ tenantId: true }).extend({
  id: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
});
export const workspaceToWire = (workspace: Workspace) => workspaceWireSchema.parse({
  ...workspace, id: encodePublicId('wsp', workspace.id),
});
export const workspaceWriteOutputSchema = z.union([workspaceWireSchema, dryRunSchema(workspaceWireSchema)]);
export const currentMeSchema = z.object({
  user: z.object({ id: z.string().min(1) }), email: z.email(), name: z.string(), emailVerified: z.boolean(),
  actor: z.object({ id: z.string().regex(/^act_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), kind: z.enum(['human', 'agent']), displayName: z.string() }).nullable(),
  workspace: workspaceWireSchema.omit({ createdAt: true }),
  inboxProjectId: z.string().regex(/^prj_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
  scopes: z.array(z.string()).length(0),
});
