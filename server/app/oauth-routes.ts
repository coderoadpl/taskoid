import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { err, notFound, type Identity } from '@taskoid/domain';
import { listMyTenants, resolveIdentity, tenantCreationContext, type AuthenticatedUser } from '#core/index.js';
import type { OAuthResource, OAuthSettings } from '#core/oauth-port.js';
import {
  approveOAuthAuthorization, deniedAuthorizationLocation, exchangeOAuthToken, oauthAuthorizationServerMetadata, oauthProtectedResourceMetadata,
  revokeOAuthToken, validateAuthorizationRequest, type AuthorizationRequest, type OAuthError,
} from '#core/usecases/oauth-server.js';

import type { AppDeps } from './composition.js';
import { respond } from './respond.js';

type Vars = { Variables: { identity: Identity; sessionId: string | null } };
type OAuthContext = Context<Vars>;

const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
const TOKEN_PATH = '/oauth/token';
const REVOKE_PATH = '/oauth/revoke';
const AS_METADATA_PATH = '/.well-known/oauth-authorization-server';
const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';
const CONSENT_FIELDS = new Set(['decision', 'workspace']);
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };
const FORM_TYPE = 'application/x-www-form-urlencoded';

export const mcpResourceMetadataUrl = (settings: OAuthSettings): string => `${settings.issuer}${RESOURCE_METADATA_PATH}/mcp`;

const DORMANT_PATHS = ['/oauth/*', AS_METADATA_PATH, `${AS_METADATA_PATH}/*`, RESOURCE_METADATA_PATH, `${RESOURCE_METADATA_PATH}/*`];

const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const page = (status: 200 | 400 | 403, title: string, body: string): Response =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5}
button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}select{font:inherit}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE } });

const errorPage = (status: 400 | 403, error: OAuthError | { description: string }) =>
  page(status, 'Authorization request rejected', `<p>${escapeHtml(error.description)}</p>`);

const RESOURCE_LABEL: Record<OAuthResource, string> = { api: 'the Taskoid API', mcp: 'the Taskoid MCP server' };

interface WorkspaceChoice { slug: string; name: string }

const consentPage = (request: AuthorizationRequest, params: URLSearchParams, workspaces: readonly WorkspaceChoice[], user: AuthenticatedUser) => {
  const hidden = [...params].filter(([name]) => !CONSENT_FIELDS.has(name))
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`).join('');
  const options = workspaces.map((workspace) => `<option value="${escapeHtml(workspace.slug)}">${escapeHtml(workspace.name)}</option>`).join('');
  const scopes = request.scopes.map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`).join('');
  return page(200, `Authorize ${request.client.name}`, `<p>${escapeHtml(request.client.name)} asks to act as <strong>${escapeHtml(user.email)}</strong>
on ${RESOURCE_LABEL[request.resource]} with these permissions:</p><ul>${scopes}</ul>
<form method="post" action="${OAUTH_AUTHORIZE_PATH}">${hidden}<p><label>Workspace <select name="workspace" required>${options}</select></label></p>
<p><button type="submit" name="decision" value="approve">Allow</button><button type="submit" name="decision" value="deny">Deny</button></p></form>`);
};

const loginRedirect = (c: OAuthContext, search: string): Response =>
  c.redirect(`/login?returnTo=${encodeURIComponent(`${OAUTH_AUTHORIZE_PATH}${search}`)}`, 302);

const sessionUser = async (c: OAuthContext, deps: AppDeps): Promise<AuthenticatedUser | null> => {
  const user = await deps.authPort.getAuthenticatedUser(c.req.raw.headers);
  return user === null || user.apiToken !== undefined || user.sessionId === undefined ? null : user;
};

const workspaceChoices = async (c: OAuthContext, user: AuthenticatedUser, deps: AppDeps): Promise<WorkspaceChoice[] | null> => {
  const identity = await resolveIdentity(user, { host: c.req.header('host') ?? '', tenantHeader: null, dryRun: true }, deps);
  if (!identity.ok) return null;
  const { tenantSlug, tenantName } = identity.value;
  if (tenantSlug !== null && tenantName !== null) return [{ slug: tenantSlug, name: tenantName }];
  const listed = await listMyTenants(await tenantCreationContext(user, deps.tenantCreationMode, deps), deps);
  return listed.ok ? listed.value.tenants.map(({ tenant }) => ({ slug: tenant.slug, name: tenant.name })) : null;
};

const formParams = async (c: OAuthContext): Promise<URLSearchParams | null> =>
  c.req.header('content-type')?.split(';')[0]?.trim().toLowerCase() === FORM_TYPE ? new URLSearchParams(await c.req.text()) : null;

const oauthFailure = (error: OAuthError): Response =>
  new Response(JSON.stringify({ error: error.error, error_description: error.description }), {
    status: error.error === 'invalid_client' ? 401 : 400,
    headers: { 'Content-Type': 'application/json', ...NO_STORE },
  });

const metadata = (body: object): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' },
  });

export const registerOAuthRoutes = (app: Hono<Vars>, deps: AppDeps): void => {
  const settings = deps.oauthSettings;
  if (settings === null || deps.tailscaleOwner !== null) {
    for (const path of DORMANT_PATHS) app.all(path, (c) => respond(c.req, err(notFound())));
    return;
  }

  const expectedOrigin = (c: OAuthContext): string => {
    const target = new URL(c.req.url);
    target.protocol = deps.publicProtocol;
    return target.origin;
  };

  app.get(AS_METADATA_PATH, () => metadata(oauthAuthorizationServerMetadata(settings)));
  app.get(RESOURCE_METADATA_PATH, () => metadata(oauthProtectedResourceMetadata(settings, 'api')));
  app.get(`${RESOURCE_METADATA_PATH}/mcp`, () => metadata(oauthProtectedResourceMetadata(settings, 'mcp')));

  app.use('/oauth/*', bodyLimit({ maxSize: 16 * 1024, onError: () => oauthFailure({ error: 'invalid_request', description: 'Request body too large' }) }));

  app.get(OAUTH_AUTHORIZE_PATH, async (c) => {
    const url = new URL(c.req.url);
    const validation = await validateAuthorizationRequest(url.searchParams, deps, settings);
    if (validation.kind === 'fatal') return errorPage(400, validation.error);
    if (validation.kind === 'redirect') return c.redirect(validation.location, 302);
    const user = await sessionUser(c, deps);
    if (user === null) return loginRedirect(c, url.search);
    const workspaces = await workspaceChoices(c, user, deps);
    if (workspaces === null || workspaces.length === 0) return errorPage(403, { description: 'You have no workspace this client can be authorized for' });
    return consentPage(validation.request, url.searchParams, workspaces, user);
  });

  app.post(OAUTH_AUTHORIZE_PATH, async (c) => {
    const fetchSite = c.req.header('sec-fetch-site');
    if (c.req.header('origin') !== expectedOrigin(c) || (fetchSite !== undefined && fetchSite !== 'same-origin')) {
      return errorPage(403, { description: 'The consent form must be submitted from this site' });
    }
    const form = await formParams(c);
    if (form === null) return errorPage(400, { description: 'The consent form must be form-encoded' });
    const oauthParams = [...form].filter(([name]) => !CONSENT_FIELDS.has(name));
    const validation = await validateAuthorizationRequest(oauthParams, deps, settings);
    if (validation.kind === 'fatal') return errorPage(400, validation.error);
    if (validation.kind === 'redirect') return c.redirect(validation.location, 302);
    const user = await sessionUser(c, deps);
    if (user === null) return loginRedirect(c, `?${new URLSearchParams(oauthParams).toString()}`);
    const decision = form.get('decision');
    if (decision === 'deny') return c.redirect(deniedAuthorizationLocation(validation.request, settings), 302);
    if (decision !== 'approve') return errorPage(400, { description: 'Choose Allow or Deny' });
    const workspace = form.get('workspace');
    const identity = await resolveIdentity(user, { host: c.req.header('host') ?? '', tenantHeader: workspace }, deps);
    if (!identity.ok) return errorPage(403, { description: identity.error.message });
    if (identity.value.tenantId === null) return errorPage(400, { description: 'Choose a workspace' });
    const approved = await approveOAuthAuthorization({ identity: identity.value, tenantCreationMode: deps.tenantCreationMode }, validation.request, deps);
    return approved.ok ? c.redirect(approved.value.location, 302) : errorPage(403, { description: approved.error.message });
  });

  app.post(TOKEN_PATH, async (c) => {
    const form = await formParams(c);
    if (form === null) return oauthFailure({ error: 'invalid_request', description: 'The token request must be form-encoded' });
    const result = await exchangeOAuthToken(form, c.req.header('authorization') ?? null, deps);
    return result.ok
      ? new Response(JSON.stringify(result.value), { status: 200, headers: { 'Content-Type': 'application/json', ...NO_STORE } })
      : oauthFailure(result.error);
  });

  app.post(REVOKE_PATH, async (c) => {
    const form = await formParams(c);
    if (form === null) return oauthFailure({ error: 'invalid_request', description: 'The revocation request must be form-encoded' });
    const result = await revokeOAuthToken(form, c.req.header('authorization') ?? null, deps);
    return result.ok ? new Response(null, { status: 200, headers: NO_STORE }) : oauthFailure(result.error);
  });

  for (const path of DORMANT_PATHS) app.all(path, (c) => respond(c.req, err(notFound())));
};
