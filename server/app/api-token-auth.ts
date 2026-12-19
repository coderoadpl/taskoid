import type { MiddlewareHandler } from 'hono';
import { TrieRouter } from 'hono/router/trie-router';
import { API_ROUTES, API_TOKEN_LISTED_ACCESS_ROUTES, API_TOKEN_SCOPE_BY_ROUTE, STREAM_API_ROUTES, tokenScopesSatisfy, type ApiTokenScopeRequirement } from '@taskoid/contract';
import { err, forbidden, type Identity } from '@taskoid/domain';
import { authenticateApiToken, type ApiTokenDeps } from '#core/usecases/api-tokens.js';
import { authenticateOAuthAccessToken, type OAuthDeps } from '#core/usecases/oauth-server.js';
import type { AuthPort } from '#core/ports.js';
import { respond } from './respond.js';

const BEARER_API_TOKEN = /^Bearer[ \t]+((?:taskoid|tkat)_\S*)[ \t]*$/i;

export const bearerApiToken = (headers: Headers): string | null =>
  BEARER_API_TOKEN.exec(headers.get('authorization') ?? '')?.[1] ?? null;

export const createApiTokenAuthPort = (
  session: AuthPort,
  deps: Pick<ApiTokenDeps, 'apiTokens' | 'apiTokenSettings' | 'clock'> & Pick<OAuthDeps, 'oauth' | 'oauthSettings'>,
): AuthPort => ({
  getAuthenticatedUser: async (headers, options) => {
    const raw = bearerApiToken(headers);
    if (raw === null) return session.getAuthenticatedUser(headers, options);
    return raw.startsWith('tkat_') ? authenticateOAuthAccessToken(raw, deps) : authenticateApiToken(raw, { dryRun: options?.dryRun ?? false }, deps);
  },
});

interface TokenRoute { requirement: ApiTokenScopeRequirement | null; listedAccess: boolean }

const requirementByRoute = new Map<string, ApiTokenScopeRequirement | null>(Object.entries(API_TOKEN_SCOPE_BY_ROUTE));
const listedAccessRoutes = new Set<string>(API_TOKEN_LISTED_ACCESS_ROUTES);
const routes = new TrieRouter<TokenRoute>();
for (const [name, route] of Object.entries({ ...API_ROUTES, ...STREAM_API_ROUTES })) {
  const entry = { requirement: requirementByRoute.get(name) ?? null, listedAccess: listedAccessRoutes.has(name) };
  routes.add(route.method, route.path, entry);
  if (route.method === 'GET') routes.add('HEAD', route.path, entry);
}

const reachable = (method: string, path: string, grant: Pick<Identity, 'scopes' | 'projectAccess'> | null): boolean => {
  const [matches] = routes.match(method, path);
  return matches.length > 0 && matches.every(([route]) => route.requirement !== null && (grant === null || (
    grant.scopes !== undefined && tokenScopesSatisfy(grant.scopes, route.requirement) &&
    (grant.projectAccess?.mode !== 'listed' || route.listedAccess))));
};

type Vars = { Variables: { identity: Identity; sessionId: string | null } };

export const apiTokenRouteGate = (): MiddlewareHandler => async (c, next) => {
  if (bearerApiToken(c.req.raw.headers) !== null && !reachable(c.req.method, c.req.path, null)) {
    return respond(c.req, err(forbidden('This route does not accept API tokens')));
  }
  await next();
};

export const apiTokenScopeGate = (): MiddlewareHandler<Vars> => async (c, next) => {
  const identity = c.get('identity');
  if (identity.scopes !== undefined && !reachable(c.req.method, c.req.path, identity)) {
    return respond(c.req, err(forbidden('The API token cannot reach this route')));
  }
  await next();
};
