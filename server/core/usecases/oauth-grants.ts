import { err, notFound, ok, type AppError, type Result } from '@taskoid/domain';
import type { OAuthGrantWire } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { OAuthGrantView, OAuthRepository, OAuthSettings } from '../oauth-port.js';
import type { Clock } from '../ports.js';
import { OAUTH_GRANT_MAX_SECONDS } from './oauth-server.js';

export interface OAuthGrantDeps {
  oauth: OAuthRepository;
  oauthSettings: OAuthSettings | null;
  clock: Clock;
}

export interface OAuthGrantRevocation {
  grant: OAuthGrantWire;
  clientId: string;
  revokedNow: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const grantNotFound = () => err(notFound('Connected app not found'));

const toWire = (grant: OAuthGrantView, now: Date): OAuthGrantWire => {
  const expiresAt = new Date(grant.createdAt.getTime() + OAUTH_GRANT_MAX_SECONDS * 1000);
  return {
    id: grant.id,
    clientId: grant.client.clientId,
    clientName: grant.client.name,
    scopes: [...grant.scopes],
    resource: grant.resource,
    status: grant.revokedAt !== null ? 'revoked' : expiresAt <= now ? 'expired' : 'active',
    createdAt: grant.createdAt.toISOString(),
    lastUsedAt: grant.lastUsedAt?.toISOString() ?? null,
    expiresAt: expiresAt.toISOString(),
    revokedAt: grant.revokedAt?.toISOString() ?? null,
  };
};

export const listOAuthGrants = async (ctx: Ctx, deps: OAuthGrantDeps): Promise<Result<{ items: OAuthGrantWire[] }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  if (deps.oauthSettings === null) return err(notFound('Not found'));
  const now = new Date(deps.clock.nowIso());
  const grants = await deps.oauth.listGrantsForUser(tenant.value, ctx.identity.userId);
  return ok({ items: grants.map((grant) => toWire(grant, now)) });
};

export const revokeOAuthGrant = async (ctx: Ctx, grantId: string, deps: OAuthGrantDeps): Promise<Result<OAuthGrantRevocation, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  if (deps.oauthSettings === null) return err(notFound('Not found'));
  if (!UUID.test(grantId)) return grantNotFound();
  const grant = await deps.oauth.findGrantForUser(tenant.value, ctx.identity.userId, grantId);
  if (grant === null) return grantNotFound();
  const now = new Date(deps.clock.nowIso());
  if (grant.revokedAt !== null) return ok({ grant: toWire(grant, now), clientId: grant.client.clientId, revokedNow: false });
  await deps.oauth.revokeGrant(grant.id, now, 'owner_revoked');
  await deps.oauth.revokeGrantAccessTokens(grant.id, now);
  const revoked = await deps.oauth.findGrantForUser(tenant.value, ctx.identity.userId, grant.id);
  return ok({ grant: toWire(revoked ?? { ...grant, revokedAt: now }, now), clientId: grant.client.clientId, revokedNow: true });
};
