import { z } from 'zod';
import { apiTokenScopeSchema } from '@taskoid/domain';

const OAUTH_GRANT_STATUSES = ['active', 'expired', 'revoked'] as const;

export const oauthGrantWireSchema = z.object({
  id: z.uuid(),
  clientId: z.string(),
  clientName: z.string(),
  scopes: z.array(apiTokenScopeSchema),
  resource: z.enum(['api', 'mcp']),
  status: z.enum(OAUTH_GRANT_STATUSES),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime(),
  revokedAt: z.iso.datetime().nullable(),
});
export type OAuthGrantWire = z.infer<typeof oauthGrantWireSchema>;

export const oauthGrantsListSchema = z.object({ items: z.array(oauthGrantWireSchema) });

export const oauthGrantRevokedSchema = z.object({ grant: oauthGrantWireSchema });
