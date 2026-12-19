import { z } from 'zod';
import {
  ACTOR_AGENT_KINDS,
  API_TOKEN_KINDS,
  API_TOKEN_MAX_DAYS_CEILING,
  API_TOKEN_MAX_OVERLAP_SECONDS,
  API_TOKEN_PATTERN,
  apiTokenScopeSchema,
  apiTokenScopesSchema,
} from '@taskoid/domain';
import { projectIdSchema } from './project.js';

export const apiTokenIdSchema = z.string().regex(/^tok_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);

export const apiTokenProjectAccessSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('all_including_future') }),
  z.strictObject({ mode: z.literal('listed'), projectIds: z.array(projectIdSchema).min(1).max(200) }),
]);

const agentHostSchema = z.string().trim().min(1).max(63).regex(/^[A-Za-z0-9][A-Za-z0-9.-]*$/);
const apiTokenAgentSchema = z.strictObject({ kind: z.enum(ACTOR_AGENT_KINDS), host: agentHostSchema });

export const apiTokenWireSchema = z.object({
  id: apiTokenIdSchema,
  name: z.string(),
  kind: z.enum(API_TOKEN_KINDS),
  displayPrefix: z.string(),
  scopes: z.array(apiTokenScopeSchema),
  projectAccess: apiTokenProjectAccessSchema,
  agent: apiTokenAgentSchema.nullable(),
  createdAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  revokedAt: z.iso.datetime().nullable(),
  rotatedFromId: apiTokenIdSchema.nullable(),
});
export type ApiTokenWire = z.infer<typeof apiTokenWireSchema>;

export type ApiTokenStatus = 'active' | 'expired' | 'revoked';

export const apiTokenStatus = (token: Pick<ApiTokenWire, 'expiresAt' | 'revokedAt'>, now: Date): ApiTokenStatus => {
  if (token.revokedAt !== null) return 'revoked';
  return Date.parse(token.expiresAt) <= now.getTime() ? 'expired' : 'active';
};

export const apiTokensListSchema = z.object({ items: z.array(apiTokenWireSchema) });

export const apiTokenCreateInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scopes: apiTokenScopesSchema,
  projectAccess: apiTokenProjectAccessSchema,
  expiresInDays: z.number().int().min(1).max(API_TOKEN_MAX_DAYS_CEILING).optional(),
  agent: apiTokenAgentSchema.optional(),
});
export type ApiTokenCreateInput = z.infer<typeof apiTokenCreateInputSchema>;

export const apiTokenRotateInputSchema = z.strictObject({
  scopes: apiTokenScopesSchema.optional(),
  expiresInDays: z.number().int().min(1).max(API_TOKEN_MAX_DAYS_CEILING).optional(),
  overlapSeconds: z.number().int().min(0).max(API_TOKEN_MAX_OVERLAP_SECONDS).optional(),
  compromised: z.boolean().optional(),
});
export type ApiTokenRotateInput = z.infer<typeof apiTokenRotateInputSchema>;

export const apiTokenSelfIssueInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scopes: apiTokenScopesSchema.optional(),
  projectAccess: apiTokenProjectAccessSchema.optional(),
  expiresInDays: z.number().int().min(1).max(API_TOKEN_MAX_DAYS_CEILING).optional(),
});
export type ApiTokenSelfIssueInput = z.infer<typeof apiTokenSelfIssueInputSchema>;

export const apiTokenRevokeInputSchema = z.strictObject({ reason: z.string().trim().min(1).max(200).optional() });

export const apiTokenIssuedSchema = z.object({
  token: apiTokenWireSchema,
  secret: z.string().regex(API_TOKEN_PATTERN),
});

export const apiTokenRevokedSchema = z.object({ token: apiTokenWireSchema });
