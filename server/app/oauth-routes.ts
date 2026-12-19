import type { Context, Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { err, notFound, type Identity, type OAuthScope } from '@taskoid/domain';
import { listMyTenants, resolveIdentity, tenantCreationContext, type AuthenticatedUser } from '#core/index.js';
import type { OAuthDeviceRecord, OAuthResource, OAuthSettings, RateLimitRule } from '#core/oauth-port.js';
import {
  approveDeviceAuthorization, approveOAuthAuthorization, deniedAuthorizationLocation, denyDeviceAuthorization, exchangeOAuthToken,
  findPendingDeviceAuthorization, OAUTH_DEVICE_PATH, oauthAuthorizationServerMetadata, oauthProtectedResourceMetadata,
  revokeOAuthToken, startDeviceAuthorization, validateAuthorizationRequest, type AuthorizationRequest, type OAuthError,
} from '#core/usecases/oauth-server.js';

import { clientAddress } from './auth-network.js';
import type { AppDeps } from './composition.js';
import { respond } from './respond.js';

type Vars = { Variables: { identity: Identity; sessionId: string | null } };
type OAuthContext = Context<Vars>;

const OAUTH_AUTHORIZE_PATH = '/oauth/authorize';
const TOKEN_PATH = '/oauth/token';
const REVOKE_PATH = '/oauth/revoke';
const DEVICE_AUTHORIZATION_PATH = '/oauth/device_authorization';
const TOKEN_RULE: RateLimitRule = { windowSeconds: 60, max: 60 };
const DEVICE_AUTHORIZATION_RULE: RateLimitRule = { windowSeconds: 60, max: 10 };
const DEVICE_VERIFICATION_RULE: RateLimitRule = { windowSeconds: 60, max: 20 };
const CLIENT_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{2,63}$/;
const AS_METADATA_PATH = '/.well-known/oauth-authorization-server';
const RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';
const CONSENT_FIELDS = new Set(['decision', 'workspace']);
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };
const FORM_TYPE = 'application/x-www-form-urlencoded';

export const mcpResourceMetadataUrl = (settings: OAuthSettings): string => `${settings.issuer}${RESOURCE_METADATA_PATH}/mcp`;

export const apiBearerChallenge = (deps: Pick<AppDeps, 'oauthSettings' | 'tailscaleOwner'>): MiddlewareHandler => {
  const settings = deps.oauthSettings;
  const challenge = settings === null || deps.tailscaleOwner !== null
    ? null
    : `Bearer realm="taskoid", resource_metadata="${settings.issuer}${RESOURCE_METADATA_PATH}"`;
  return async (c, next) => {
    await next();
    if (challenge !== null && c.res.status === 401) c.res.headers.set('WWW-Authenticate', challenge);
  };
};

const DORMANT_PATHS = ['/oauth/*', AS_METADATA_PATH, `${AS_METADATA_PATH}/*`, RESOURCE_METADATA_PATH, `${RESOURCE_METADATA_PATH}/*`];

const escapeHtml = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');

const page = (status: 200 | 400 | 403 | 429, title: string, body: string, headers: Record<string, string> = {}): Response =>
  new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;line-height:1.5}
button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}select{font:inherit}</style></head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', ...NO_STORE, ...headers } });

const errorPage = (status: 400 | 403, error: OAuthError | { description: string }) =>
  page(status, 'Authorization request rejected', `<p>${escapeHtml(error.description)}</p>`);

const RESOURCE_LABEL: Record<OAuthResource, string> = { api: 'the Taskoid API', mcp: 'the Taskoid MCP server' };

interface WorkspaceChoice { slug: string; name: string }

const consentPage = (request: AuthorizationRequest, params: URLSearchParams, workspaces: readonly WorkspaceChoice[], user: AuthenticatedUser) => {
  const hidden = [...params].filter(([name]) => !CONSENT_FIELDS.has(name))
    .map(([name, value]) => `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}">`).join('');
  return page(200, `Authorize ${request.client.name}`, `<p>${escapeHtml(request.client.name)} asks to act as <strong>${escapeHtml(user.email)}</strong>
on ${RESOURCE_LABEL[request.resource]} with these permissions:</p>${scopeList(request.scopes)}
<form method="post" action="${OAUTH_AUTHORIZE_PATH}">${hidden}${workspaceSelect(workspaces)}
<p><button type="submit" name="decision" value="approve">Allow</button><button type="submit" name="decision" value="deny">Deny</button></p></form>`);
};

const scopeList = (scopes: readonly OAuthScope[]): string => `<ul>${scopes.map((scope) => `<li><code>${escapeHtml(scope)}</code></li>`).join('')}</ul>`;

const workspaceSelect = (workspaces: readonly WorkspaceChoice[]): string =>
  `<p><label>Workspace <select name="workspace" required>${
    workspaces.map((workspace) => `<option value="${escapeHtml(workspace.slug)}">${escapeHtml(workspace.name)}</option>`).join('')
  }</select></label></p>`;

const userCodeForm = (message: string, status: 200 | 400): Response =>
  page(status, 'Connect a device', `<p>${escapeHtml(message)}</p><form method="get" action="${OAUTH_DEVICE_PATH}">
<p><label>Code <input name="user_code" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label></p>
<p><button type="submit">Continue</button></p></form>`);

const deviceConsentPage = (device: OAuthDeviceRecord, userCode: string, workspaces: readonly WorkspaceChoice[], user: AuthenticatedUser) =>
  page(200, `Authorize ${device.client.name}`, `<p>Confirm that your device shows the code <strong><code>${escapeHtml(userCode)}</code></strong>.</p>
<p>${escapeHtml(device.client.name)} asks to act as <strong>${escapeHtml(user.email)}</strong> on ${RESOURCE_LABEL[device.resource]} with these
permissions:</p>${scopeList(device.scopes)}<form method="post" action="${OAUTH_DEVICE_PATH}">
<input type="hidden" name="user_code" value="${escapeHtml(userCode)}">${workspaceSelect(workspaces)}
<p><button type="submit" name="decision" value="approve">Allow</button><button type="submit" name="decision" value="deny">Deny</button></p></form>`);

const loginRedirect = (c: OAuthContext, path: string, search: string): Response =>
  c.redirect(`/login?returnTo=${encodeURIComponent(`${path}${search}`)}`, 302);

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

const oauthFailure = (error: OAuthError, status: 400 | 401 | 429 = error.error === 'invalid_client' ? 401 : 400, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify({ error: error.error, error_description: error.description }), {
    status,
    headers: { 'Content-Type': 'application/json', ...NO_STORE, ...headers },
  });

const oauthJson = (body: object): Response =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json', ...NO_STORE } });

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

  const sameSite = (c: OAuthContext): boolean => {
    const fetchSite = c.req.header('sec-fetch-site');
    return c.req.header('origin') === expectedOrigin(c) && (fetchSite === undefined || fetchSite === 'same-origin');
  };

  const throttled = async (key: string, rule: RateLimitRule): Promise<number | null> => {
    if (deps.oauthRateLimiter === null) return null;
    const hit = await deps.oauthRateLimiter.hit(key, rule, new Date(deps.clock.nowIso()));
    return hit.allowed ? null : hit.retryAfterSeconds;
  };

  const tooManyRequests = (retryAfter: number): Response =>
    oauthFailure({ error: 'slow_down', description: 'Too many requests, slow down' }, 429, { 'Retry-After': String(retryAfter) });

  const tooManyAttempts = (retryAfter: number): Response =>
    page(429, 'Too many attempts', '<p>Wait a minute before entering another code.</p>', { 'Retry-After': String(retryAfter) });

  const clientKey = (form: URLSearchParams): string => {
    const clientId = form.get('client_id') ?? '';
    return CLIENT_KEY_PATTERN.test(clientId) ? clientId : '-';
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
    if (user === null) return loginRedirect(c, OAUTH_AUTHORIZE_PATH, url.search);
    const workspaces = await workspaceChoices(c, user, deps);
    if (workspaces === null || workspaces.length === 0) return errorPage(403, { description: 'You have no workspace this client can be authorized for' });
    return consentPage(validation.request, url.searchParams, workspaces, user);
  });

  app.post(OAUTH_AUTHORIZE_PATH, async (c) => {
    if (!sameSite(c)) return errorPage(403, { description: 'The consent form must be submitted from this site' });
    const form = await formParams(c);
    if (form === null) return errorPage(400, { description: 'The consent form must be form-encoded' });
    const oauthParams = [...form].filter(([name]) => !CONSENT_FIELDS.has(name));
    const validation = await validateAuthorizationRequest(oauthParams, deps, settings);
    if (validation.kind === 'fatal') return errorPage(400, validation.error);
    if (validation.kind === 'redirect') return c.redirect(validation.location, 302);
    const user = await sessionUser(c, deps);
    if (user === null) return loginRedirect(c, OAUTH_AUTHORIZE_PATH, `?${new URLSearchParams(oauthParams).toString()}`);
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
    const retryAfter = await throttled(`oauth:token:${clientAddress(c.req.raw.headers, deps.isTrustedProxy)}:${clientKey(form)}`, TOKEN_RULE);
    if (retryAfter !== null) return tooManyRequests(retryAfter);
    const result = await exchangeOAuthToken(form, c.req.header('authorization') ?? null, deps);
    return result.ok ? oauthJson(result.value) : oauthFailure(result.error);
  });

  app.post(DEVICE_AUTHORIZATION_PATH, async (c) => {
    const form = await formParams(c);
    if (form === null) return oauthFailure({ error: 'invalid_request', description: 'The device authorization request must be form-encoded' });
    const retryAfter = await throttled(`oauth:device_authorization:${clientAddress(c.req.raw.headers, deps.isTrustedProxy)}:${clientKey(form)}`, DEVICE_AUTHORIZATION_RULE);
    if (retryAfter !== null) return tooManyRequests(retryAfter);
    const result = await startDeviceAuthorization(form, c.req.header('authorization') ?? null, deps);
    return result.ok ? oauthJson(result.value) : oauthFailure(result.error);
  });

  app.get(OAUTH_DEVICE_PATH, async (c) => {
    const url = new URL(c.req.url);
    const user = await sessionUser(c, deps);
    if (user === null) return loginRedirect(c, OAUTH_DEVICE_PATH, url.search);
    const rawUserCode = url.searchParams.get('user_code');
    if (rawUserCode === null) return userCodeForm('Enter the code shown on your device.', 200);
    const retryAfter = await throttled(`oauth:device:${clientAddress(c.req.raw.headers, deps.isTrustedProxy)}`, DEVICE_VERIFICATION_RULE);
    if (retryAfter !== null) return tooManyAttempts(retryAfter);
    const pending = await findPendingDeviceAuthorization(rawUserCode, deps);
    if (pending === null) return userCodeForm('That code is invalid or has expired. Check your device and try again.', 400);
    const workspaces = await workspaceChoices(c, user, deps);
    if (workspaces === null || workspaces.length === 0) return errorPage(403, { description: 'You have no workspace this device can be authorized for' });
    return deviceConsentPage(pending.device, pending.userCode, workspaces, user);
  });

  app.post(OAUTH_DEVICE_PATH, async (c) => {
    if (!sameSite(c)) return errorPage(403, { description: 'The device form must be submitted from this site' });
    const form = await formParams(c);
    if (form === null) return errorPage(400, { description: 'The device form must be form-encoded' });
    const rawUserCode = form.get('user_code') ?? '';
    const user = await sessionUser(c, deps);
    if (user === null) return loginRedirect(c, OAUTH_DEVICE_PATH, `?${new URLSearchParams({ user_code: rawUserCode }).toString()}`);
    const retryAfter = await throttled(`oauth:device:${clientAddress(c.req.raw.headers, deps.isTrustedProxy)}`, DEVICE_VERIFICATION_RULE);
    if (retryAfter !== null) return tooManyAttempts(retryAfter);
    const pending = await findPendingDeviceAuthorization(rawUserCode, deps);
    if (pending === null) return userCodeForm('That code is invalid or has expired. Check your device and try again.', 400);
    const { device } = pending;
    const decision = form.get('decision');
    if (decision === 'deny') {
      await denyDeviceAuthorization(device, deps);
      return page(200, 'Request denied', `<p>${escapeHtml(device.client.name)} was not connected. You can close this window.</p>`);
    }
    if (decision !== 'approve') return errorPage(400, { description: 'Choose Allow or Deny' });
    const identity = await resolveIdentity(user, { host: c.req.header('host') ?? '', tenantHeader: form.get('workspace') }, deps);
    if (!identity.ok) return errorPage(403, { description: identity.error.message });
    if (identity.value.tenantId === null) return errorPage(400, { description: 'Choose a workspace' });
    const approved = await approveDeviceAuthorization({ identity: identity.value, tenantCreationMode: deps.tenantCreationMode }, device, deps);
    return approved.ok
      ? page(200, 'Device connected', `<p>${escapeHtml(device.client.name)} is now connected. Return to your device to continue.</p>`)
      : errorPage(403, { description: approved.error.message });
  });

  app.post(REVOKE_PATH, async (c) => {
    const form = await formParams(c);
    if (form === null) return oauthFailure({ error: 'invalid_request', description: 'The revocation request must be form-encoded' });
    const result = await revokeOAuthToken(form, c.req.header('authorization') ?? null, deps);
    return result.ok ? new Response(null, { status: 200, headers: NO_STORE }) : oauthFailure(result.error);
  });

  for (const path of DORMANT_PATHS) app.all(path, (c) => respond(c.req, err(notFound())));
};
