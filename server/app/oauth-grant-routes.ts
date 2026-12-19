import type { Context, Hono } from 'hono';
import { API_ROUTES, TENANT_HEADER } from '@taskoid/contract';
import { err, forbidden, notFound, ok, unauthorized, type Identity } from '@taskoid/domain';
import { resolveIdentity, type Ctx } from '#core/index.js';
import { listOAuthGrants, revokeOAuthGrant } from '#core/usecases/oauth-grants.js';
import type { AppDeps } from './composition.js';
import { requestContext, respond } from './respond.js';

type Vars = { Variables: { identity: Identity; sessionId: string | null } };
type App = Hono<Vars>;

interface OAuthGrantRevokedEvent {
  event: 'oauth.grant.revoked';
  tenantId: string;
  userId: string;
  grantId: string;
  clientId: string;
  requestId: string;
}

const writeGrantRevokedEvent = (event: OAuthGrantRevokedEvent): void => {
  process.stderr.write(`${JSON.stringify({ level: 'info', ...event })}\n`);
};

const ownerCtx = async (c: Context<Vars>, deps: AppDeps): Promise<{ ok: true; ctx: Ctx } | { ok: false; response: Response }> => {
  const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
  if (user === null) return { ok: false, response: respond(c.req, err(unauthorized())) };
  if (user.apiToken !== undefined || user.sessionId === undefined) {
    return { ok: false, response: respond(c.req, err(forbidden('This route does not accept API tokens'))) };
  }
  const identity = await resolveIdentity(user, { host: c.req.header('host') ?? '', tenantHeader: c.req.header(TENANT_HEADER) ?? null, dryRun: false }, deps);
  if (!identity.ok) return { ok: false, response: respond(c.req, identity) };
  return { ok: true, ctx: { identity: identity.value, tenantCreationMode: deps.tenantCreationMode } };
};

export const registerOAuthGrantRoutes = (app: App, deps: AppDeps) => {
  const { oauthGrants, oauthGrantRevoke } = API_ROUTES;
  if (deps.oauthSettings === null || deps.tailscaleOwner !== null) {
    for (const path of [oauthGrants.path, oauthGrantRevoke.path]) app.all(path, (c) => respond(c.req, err(notFound())));
    return;
  }

  app.get(oauthGrants.path, async (c) => {
    const owner = await ownerCtx(c, deps);
    if (!owner.ok) return owner.response;
    const result = await listOAuthGrants(owner.ctx, deps);
    return respond(c.req, result.ok ? ok(oauthGrants.contract.output.parse(result.value)) : result);
  });

  app.delete(oauthGrantRevoke.path, async (c) => {
    const owner = await ownerCtx(c, deps);
    if (!owner.ok) return owner.response;
    const result = await revokeOAuthGrant(owner.ctx, c.req.param('id'), deps);
    if (!result.ok) return respond(c.req, result);
    const { identity } = owner.ctx;
    if (result.value.revokedNow && identity.tenantId !== null) {
      writeGrantRevokedEvent({
        event: 'oauth.grant.revoked', tenantId: identity.tenantId, userId: identity.userId, grantId: result.value.grant.id,
        clientId: result.value.clientId, requestId: requestContext(c.req).requestId,
      });
    }
    return respond(c.req, ok(oauthGrantRevoke.contract.output.parse({ grant: result.value.grant })));
  });
};
