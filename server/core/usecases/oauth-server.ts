import {
  appError, err, forbidden, OAUTH_SCOPES, oauthScopeSchema, ok, PAT_ISSUE_SCOPE, unavailable, type AppError, type OAuthScope, type Result,
} from '@taskoid/domain';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type {
  NewOAuthSecret, OAuthAccessPrincipal, OAuthClient, OAuthCrypto, OAuthDeviceRecord, OAuthGrantRecord, OAuthRefreshRecord, OAuthRepository, OAuthResource,
  OAuthSecretKind, OAuthSettings, OAuthUnusedSuccessor,
} from '../oauth-port.js';
import type { AuthenticatedUser, Clock, IdGenerator } from '../ports.js';

const OAUTH_CODE_TTL_SECONDS = 60;
const OAUTH_ACCESS_TTL_SECONDS = 600;
const OAUTH_REFRESH_TTL_SECONDS = 30 * 86_400;
export const OAUTH_REFRESH_RETRY_GRACE_SECONDS = 180;
const REFRESH_RACE_ATTEMPTS = 5;
export const OAUTH_GRANT_MAX_SECONDS = 90 * 86_400;
const DEVICE_CODE_TTL_SECONDS = 600;
const DEVICE_POLL_INTERVAL_SECONDS = 5;
const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
export const OAUTH_DEVICE_PATH = '/oauth/device';

type OAuthErrorCode =
  | 'invalid_request' | 'invalid_client' | 'invalid_grant' | 'unauthorized_client' | 'unsupported_grant_type'
  | 'invalid_scope' | 'invalid_target' | 'unsupported_response_type' | 'access_denied'
  | 'authorization_pending' | 'slow_down' | 'expired_token';

export interface OAuthError { error: OAuthErrorCode; description: string }

export interface OAuthDeps {
  oauth: OAuthRepository;
  oauthSettings: OAuthSettings | null;
  clock: Clock;
  ids: IdGenerator;
}

export interface AuthorizationRequest {
  client: OAuthClient;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes: readonly OAuthScope[];
  resource: OAuthResource;
}

export type AuthorizationValidation =
  | { kind: 'fatal'; error: OAuthError }
  | { kind: 'redirect'; location: string }
  | { kind: 'valid'; request: AuthorizationRequest };

export interface OAuthTokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token?: string;
  scope: string;
}

export interface DeviceAuthorizationResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  verification_uri_complete: string;
  expires_in: number;
  interval: number;
}

type TokenKind = Exclude<OAuthSecretKind, 'user_code'>;
const SECRET_PREFIX = { code: 'tkac', refresh: 'tkrt', access: 'tkat', device: 'tkdc' } as const satisfies Record<TokenKind, string>;
const SECRET_PATTERN = /^(tkac|tkrt|tkat|tkdc)_([0-9a-f]{24})_([A-Za-z0-9_-]{43})$/;
const USER_CODE_PATTERN = /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/;
const CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]']);
const DUMMY_DIGEST = '0'.repeat(64);
const MAX_STATE_LENGTH = 512;

const oauthError = (error: OAuthErrorCode, description: string): OAuthError => ({ error, description });

const oauthResourceUri = (issuer: string, resource: OAuthResource): string =>
  resource === 'api' ? issuer : `${issuer}/mcp`;

const resourceOf = (issuer: string, uri: string): OAuthResource | null =>
  uri === issuer || uri === `${issuer}/` ? 'api' : uri === `${issuer}/mcp` ? 'mcp' : null;

const readOAuthParams = (entries: Iterable<[string, string]>): Result<ReadonlyMap<string, string>, OAuthError> => {
  const params = new Map<string, string>();
  for (const [name, value] of entries) {
    if (params.has(name)) return err(oauthError('invalid_request', `Parameter ${name} is repeated`));
    if (value !== '') params.set(name, value);
  }
  return ok(params);
};

const parseUrl = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

export const redirectUriAllowed = (client: OAuthClient, candidate: string): boolean => {
  if (client.redirectUris.includes(candidate)) return true;
  const requested = parseUrl(candidate);
  if (requested === null || requested.protocol !== 'http:' || !LOOPBACK_HOSTS.has(requested.hostname)) return false;
  return client.redirectUris.some((registered) => {
    const pinned = parseUrl(registered);
    return pinned !== null && pinned.port === '' && pinned.protocol === requested.protocol && pinned.hostname === requested.hostname &&
      pinned.pathname === requested.pathname && pinned.search === requested.search && requested.hash === '' &&
      requested.username === '' && requested.password === '' && `${pinned.protocol}//${pinned.host}${pinned.pathname}${pinned.search}` === registered;
  });
};

const authorizationRedirect = (redirectUri: string, issuer: string, fields: Record<string, string | undefined>): string => {
  const target = new URL(redirectUri);
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) target.searchParams.set(name, value);
  target.searchParams.set('iss', issuer);
  return target.href;
};

const parseScopes = (raw: string | undefined, allowed: readonly OAuthScope[]): OAuthScope[] | null => {
  if (raw === undefined) return null;
  const requested = [...new Set(raw.split(' ').filter((scope) => scope !== ''))];
  const scopes = requested.map((scope) => oauthScopeSchema.safeParse(scope)).flatMap((parsed) => (parsed.success ? [parsed.data] : []));
  return scopes.length === 0 || scopes.length !== requested.length || scopes.some((scope) => !allowed.includes(scope)) ? null : scopes;
};

const scopesFitResource = (scopes: readonly OAuthScope[], resource: OAuthResource): boolean =>
  resource === 'api' || !scopes.includes(PAT_ISSUE_SCOPE);

const activeClient = async (clientId: string | undefined, deps: Pick<OAuthDeps, 'oauth'>): Promise<OAuthClient | null> => {
  if (clientId === undefined) return null;
  const client = await deps.oauth.findClient(clientId);
  return client === null || client.disabledAt !== null ? null : client;
};

export const validateAuthorizationRequest = async (
  entries: Iterable<[string, string]>,
  deps: Pick<OAuthDeps, 'oauth'>,
  settings: OAuthSettings,
): Promise<AuthorizationValidation> => {
  const read = readOAuthParams(entries);
  if (!read.ok) return { kind: 'fatal', error: read.error };
  const params = read.value;
  const client = await activeClient(params.get('client_id'), deps);
  if (client === null) return { kind: 'fatal', error: oauthError('invalid_client', 'Unknown client') };
  const redirectUri = params.get('redirect_uri');
  if (redirectUri === undefined || !redirectUriAllowed(client, redirectUri)) {
    return { kind: 'fatal', error: oauthError('invalid_request', 'The redirect_uri is not registered for this client') };
  }
  const state = params.get('state');
  const fail = (error: OAuthErrorCode, description: string): AuthorizationValidation => ({
    kind: 'redirect',
    location: authorizationRedirect(redirectUri, settings.issuer, { error, error_description: description, state }),
  });
  if (params.get('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
  if (state === undefined || state.length > MAX_STATE_LENGTH) return fail('invalid_request', 'A state of at most 512 characters is required');
  if (params.get('code_challenge_method') !== 'S256') return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  const codeChallenge = params.get('code_challenge');
  if (codeChallenge === undefined || !CHALLENGE_PATTERN.test(codeChallenge)) return fail('invalid_request', 'The code_challenge is not a S256 challenge');
  const scopes = parseScopes(params.get('scope'), client.scopes);
  if (scopes === null) return fail('invalid_scope', 'The requested scope is unknown or not allowed for this client');
  const resourceUri = params.get('resource');
  if (resourceUri === undefined) return fail('invalid_target', 'A resource indicator is required');
  const resource = resourceOf(settings.issuer, resourceUri);
  if (resource === null || !client.resources.includes(resource)) return fail('invalid_target', 'The resource is not served by this authorization server');
  if (!scopesFitResource(scopes, resource)) return fail('invalid_scope', 'The pat:issue scope is only granted for the API resource');
  return { kind: 'valid', request: { client, redirectUri, state, codeChallenge, scopes, resource } };
};

const formatSecret = (kind: TokenKind, selector: string, secret: string): string => `${SECRET_PREFIX[kind]}_${selector}_${secret}`;

const parseSecret = (kind: TokenKind, raw: string | undefined): { selector: string; secret: string } | null => {
  const match = raw === undefined ? null : SECRET_PATTERN.exec(raw);
  return match?.[1] === SECRET_PREFIX[kind] && match[2] !== undefined && match[3] !== undefined ? { selector: match[2], secret: match[3] } : null;
};

const mint = (crypto: OAuthCrypto, kind: TokenKind, id: string, createdAt: Date, ttlMs: number) => {
  const selector = crypto.newSelector();
  const secret = crypto.newSecret();
  const secretDigest = crypto.digest(kind, crypto.currentPepperVersion, selector, secret);
  if (secretDigest === null) throw new Error('The current token pepper is missing');
  const record: NewOAuthSecret = {
    id, selector, secretDigest, pepperVersion: crypto.currentPepperVersion, createdAt, expiresAt: new Date(createdAt.getTime() + ttlMs),
  };
  return { record, raw: formatSecret(kind, selector, secret) };
};

const verified = <T extends { pepperVersion: number; secretDigest: string }>(crypto: OAuthCrypto, kind: TokenKind, secret: string, row: T | null, selector: string): T | null => {
  if (row === null) {
    crypto.equals(DUMMY_DIGEST, crypto.digest(kind, crypto.currentPepperVersion, selector, secret) ?? DUMMY_DIGEST);
    return null;
  }
  const digest = crypto.digest(kind, row.pepperVersion, selector, secret);
  return digest !== null && crypto.equals(digest, row.secretDigest) ? row : null;
};

export const approveOAuthAuthorization = async (
  ctx: Ctx,
  request: AuthorizationRequest,
  deps: OAuthDeps,
): Promise<Result<{ location: string }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  const settings = deps.oauthSettings;
  if (settings === null) return err(unavailable('The OAuth server is not enabled on this instance'));
  const actor = ctx.identity.actor;
  if (actor === undefined || actor === null || actor.kind !== 'human') return err(forbidden('Authorizing a client requires a human session'));
  const now = new Date(deps.clock.nowIso());
  const grantId = deps.ids.nextId();
  const code = mint(settings.crypto, 'code', deps.ids.nextId(), now, OAUTH_CODE_TTL_SECONDS * 1000);
  await deps.oauth.createGrant({
    grant: {
      id: grantId, clientId: request.client.id, tenantId: tenant.value, userId: ctx.identity.userId, actorId: actor.id,
      scopes: request.scopes, resource: request.resource, createdAt: now,
    },
    code: { ...code.record, redirectUri: request.redirectUri, codeChallenge: request.codeChallenge },
  });
  return ok({ location: authorizationRedirect(request.redirectUri, settings.issuer, { code: code.raw, state: request.state }) });
};

export const deniedAuthorizationLocation = (request: AuthorizationRequest, settings: OAuthSettings): string =>
  authorizationRedirect(request.redirectUri, settings.issuer, { error: 'access_denied', error_description: 'The resource owner denied the request', state: request.state });

const publicClient = async (
  params: ReadonlyMap<string, string>,
  authorization: string | null,
  deps: Pick<OAuthDeps, 'oauth'>,
): Promise<Result<OAuthClient, OAuthError>> => {
  if (authorization !== null || params.has('client_secret') || params.has('client_assertion')) {
    return err(oauthError('invalid_client', 'Only public clients with PKCE are supported'));
  }
  const client = await activeClient(params.get('client_id'), deps);
  return client === null ? err(oauthError('invalid_client', 'Unknown client')) : ok(client);
};

const grantLive = (grant: OAuthGrantRecord, client: OAuthClient, now: Date): boolean =>
  grant.revokedAt === null && grant.clientId === client.id && now.getTime() - grant.createdAt.getTime() < OAUTH_GRANT_MAX_SECONDS * 1000;

const resourceMatches = (params: ReadonlyMap<string, string>, grant: OAuthGrantRecord, issuer: string): boolean => {
  const requested = params.get('resource');
  return requested === undefined || resourceOf(issuer, requested) === grant.resource;
};

const mintAccess = (scopes: readonly OAuthScope[], now: Date, settings: OAuthSettings, deps: OAuthDeps) => {
  const access = mint(settings.crypto, 'access', deps.ids.nextId(), now, OAUTH_ACCESS_TTL_SECONDS * 1000);
  const response: OAuthTokenResponse = { access_token: access.raw, token_type: 'Bearer', expires_in: OAUTH_ACCESS_TTL_SECONDS, scope: scopes.join(' ') };
  return { record: { ...access.record, scopes }, response };
};

const mintPair = (grant: OAuthGrantRecord, scopes: readonly OAuthScope[], now: Date, settings: OAuthSettings, deps: OAuthDeps) => {
  const access = mintAccess(scopes, now, settings, deps);
  const refreshTtlMs = Math.min(OAUTH_REFRESH_TTL_SECONDS * 1000, grant.createdAt.getTime() + OAUTH_GRANT_MAX_SECONDS * 1000 - now.getTime());
  const refresh = mint(settings.crypto, 'refresh', deps.ids.nextId(), now, refreshTtlMs);
  return {
    pair: { grantId: grant.id, access: access.record, refresh: { ...refresh.record, scopes } },
    response: { ...access.response, refresh_token: refresh.raw },
  };
};

const issuePair = async (
  grant: OAuthGrantRecord,
  scopes: readonly OAuthScope[],
  now: Date,
  settings: OAuthSettings,
  deps: OAuthDeps,
): Promise<Result<OAuthTokenResponse, OAuthError>> => {
  const revoked = err(oauthError('invalid_grant', 'The grant has been revoked'));
  if (grant.scopes.includes(PAT_ISSUE_SCOPE)) {
    const access = mintAccess(scopes, now, settings, deps);
    return (await deps.oauth.issueTokens({ grantId: grant.id, access: access.record, refresh: null })) ? ok(access.response) : revoked;
  }
  const { pair, response } = mintPair(grant, scopes, now, settings, deps);
  return (await deps.oauth.issueTokens(pair)) ? ok(response) : revoked;
};

const exchangeCode = async (
  params: ReadonlyMap<string, string>,
  client: OAuthClient,
  settings: OAuthSettings,
  deps: OAuthDeps,
): Promise<Result<OAuthTokenResponse, OAuthError>> => {
  const invalid = err(oauthError('invalid_grant', 'The authorization code is invalid, expired or already used'));
  const parts = parseSecret('code', params.get('code'));
  if (parts === null) return invalid;
  const code = verified(settings.crypto, 'code', parts.secret, await deps.oauth.findCode(parts.selector), parts.selector);
  if (code === null) return invalid;
  const now = new Date(deps.clock.nowIso());
  if (!(await deps.oauth.consumeCode(code.id, now))) {
    await deps.oauth.revokeGrant(code.grant.id, now, 'code_replay');
    return invalid;
  }
  const verifier = params.get('code_verifier');
  if (verifier === undefined || !VERIFIER_PATTERN.test(verifier)) return err(oauthError('invalid_grant', 'A valid code_verifier is required'));
  if (!settings.crypto.equals(settings.crypto.s256(verifier), code.codeChallenge)) return err(oauthError('invalid_grant', 'The code_verifier does not match'));
  if (code.expiresAt <= now || !grantLive(code.grant, client, now) || params.get('redirect_uri') !== code.redirectUri) return invalid;
  if (!resourceMatches(params, code.grant, settings.issuer)) return err(oauthError('invalid_target', 'The resource does not match the authorization'));
  return issuePair(code.grant, code.grant.scopes, now, settings, deps);
};

const INVALID_REFRESH = oauthError('invalid_grant', 'The refresh token is invalid, expired or already used');

const refreshableScopes = (
  params: ReadonlyMap<string, string>,
  client: OAuthClient,
  token: OAuthRefreshRecord,
  ceiling: readonly OAuthScope[],
  now: Date,
  issuer: string,
): Result<readonly OAuthScope[], OAuthError> => {
  if (token.expiresAt <= now || !grantLive(token.grant, client, now)) return err(INVALID_REFRESH);
  if (!resourceMatches(params, token.grant, issuer)) return err(oauthError('invalid_target', 'The resource does not match the grant'));
  const requested = params.get('scope');
  const scopes = requested === undefined ? ceiling : parseScopes(requested, ceiling);
  return scopes === null ? err(oauthError('invalid_scope', 'A refresh can only narrow the granted scope')) : ok(scopes);
};

const retryableSuccessor = (token: OAuthRefreshRecord, usedAt: Date, now: Date): OAuthUnusedSuccessor | null =>
  now.getTime() - usedAt.getTime() < OAUTH_REFRESH_RETRY_GRACE_SECONDS * 1000 ? token.unusedSuccessor : null;

const exchangeRefresh = async (
  params: ReadonlyMap<string, string>,
  client: OAuthClient,
  settings: OAuthSettings,
  deps: OAuthDeps,
): Promise<Result<OAuthTokenResponse, OAuthError>> => {
  const invalid = err(INVALID_REFRESH);
  const parts = parseSecret('refresh', params.get('refresh_token'));
  if (parts === null) return invalid;
  const now = new Date(deps.clock.nowIso());
  const revokeReused = async (grantId: string) => {
    await deps.oauth.revokeGrant(grantId, now, 'refresh_reuse');
    return invalid;
  };
  for (let attempt = 1; ; attempt += 1) {
    const token = verified(settings.crypto, 'refresh', parts.secret, await deps.oauth.findRefreshToken(parts.selector), parts.selector);
    if (token === null || token.grant.clientId !== client.id) return invalid;
    if (attempt > REFRESH_RACE_ATTEMPTS) return revokeReused(token.grant.id);
    if (token.usedAt === null) {
      const scopes = refreshableScopes(params, client, token, token.scopes, now, settings.issuer);
      if (!scopes.ok) return (await deps.oauth.useRefreshToken(token.id, now)) ? scopes : revokeReused(token.grant.id);
      const { pair, response } = mintPair(token.grant, scopes.value, now, settings, deps);
      if (await deps.oauth.rotateRefreshToken(token.id, pair, now, settings.refreshRetryGrace)) return ok(response);
    } else {
      const unused = settings.refreshRetryGrace ? retryableSuccessor(token, token.usedAt, now) : null;
      if (unused === null) return revokeReused(token.grant.id);
      const scopes = refreshableScopes(params, client, token, unused.scopes, now, settings.issuer);
      if (!scopes.ok) return revokeReused(token.grant.id);
      const { pair, response } = mintPair(token.grant, scopes.value, now, settings, deps);
      if (await deps.oauth.replaceUnusedSuccessor(token.id, unused, pair, now)) return ok(response);
    }
  }
};

const exchangeDeviceCode = async (
  params: ReadonlyMap<string, string>,
  client: OAuthClient,
  settings: OAuthSettings,
  deps: OAuthDeps,
): Promise<Result<OAuthTokenResponse, OAuthError>> => {
  const invalid = err(oauthError('invalid_grant', 'The device code is invalid or already used'));
  const parts = parseSecret('device', params.get('device_code'));
  if (parts === null) return invalid;
  const device = verified(settings.crypto, 'device', parts.secret, await deps.oauth.findDeviceCode(parts.selector), parts.selector);
  if (device === null || device.client.id !== client.id) return invalid;
  const now = new Date(deps.clock.nowIso());
  if (device.consumedAt !== null) {
    if (device.grant !== null) await deps.oauth.revokeGrant(device.grant.id, now, 'device_code_replay');
    return invalid;
  }
  if (device.expiresAt <= now) return err(oauthError('expired_token', 'The device code has expired'));
  if (device.deniedAt !== null) return err(oauthError('access_denied', 'The resource owner denied the request'));
  const poll = await deps.oauth.pollDeviceCode(device.id, device.grant?.id ?? null, now);
  if (poll.status === 'replayed') {
    if (poll.grantId !== null) await deps.oauth.revokeGrant(poll.grantId, now, 'device_code_replay');
    return invalid;
  }
  if (poll.status === 'too_fast') return err(oauthError('slow_down', 'Polling faster than the interval'));
  if (poll.status === 'pending' || device.grant === null) {
    return err(oauthError('authorization_pending', 'The resource owner has not approved the request yet'));
  }
  if (!grantLive(device.grant, client, now)) return invalid;
  if (!resourceMatches(params, device.grant, settings.issuer)) return err(oauthError('invalid_target', 'The resource does not match the authorization'));
  return issuePair(device.grant, device.grant.scopes, now, settings, deps);
};

export const exchangeOAuthToken = async (
  entries: Iterable<[string, string]>,
  authorization: string | null,
  deps: OAuthDeps,
): Promise<Result<OAuthTokenResponse, OAuthError>> => {
  const settings = deps.oauthSettings;
  if (settings === null) return err(oauthError('invalid_request', 'The OAuth server is not enabled'));
  const read = readOAuthParams(entries);
  if (!read.ok) return read;
  const client = await publicClient(read.value, authorization, deps);
  if (!client.ok) return client;
  const grantType = read.value.get('grant_type');
  if (grantType === 'authorization_code') return exchangeCode(read.value, client.value, settings, deps);
  if (grantType === 'refresh_token') return exchangeRefresh(read.value, client.value, settings, deps);
  if (grantType === DEVICE_GRANT_TYPE && client.value.deviceGrant) return exchangeDeviceCode(read.value, client.value, settings, deps);
  if (grantType === DEVICE_GRANT_TYPE) return err(oauthError('unauthorized_client', 'This client may not use the device authorization grant'));
  return err(oauthError('unsupported_grant_type', 'Only authorization_code, refresh_token and device_code grants are supported'));
};

export const revokeOAuthToken = async (
  entries: Iterable<[string, string]>,
  authorization: string | null,
  deps: OAuthDeps,
): Promise<Result<null, OAuthError>> => {
  const settings = deps.oauthSettings;
  if (settings === null) return err(oauthError('invalid_request', 'The OAuth server is not enabled'));
  const read = readOAuthParams(entries);
  if (!read.ok) return read;
  const client = await publicClient(read.value, authorization, deps);
  if (!client.ok) return client;
  const raw = read.value.get('token');
  if (raw === undefined) return err(oauthError('invalid_request', 'The token parameter is required'));
  const now = new Date(deps.clock.nowIso());
  const refresh = parseSecret('refresh', raw);
  if (refresh !== null) {
    const token = verified(settings.crypto, 'refresh', refresh.secret, await deps.oauth.findRefreshToken(refresh.selector), refresh.selector);
    if (token?.grant.clientId === client.value.id) await deps.oauth.revokeGrant(token.grant.id, now, 'revoked');
    return ok(null);
  }
  const access = parseSecret('access', raw);
  if (access !== null) {
    const token = verified(settings.crypto, 'access', access.secret, await deps.oauth.findAccessPrincipal(access.selector), access.selector);
    if (token?.grant.clientId === client.value.id) await deps.oauth.revokeAccessToken(token.id, now);
  }
  return ok(null);
};

export const findLiveOAuthAccessToken = async (
  raw: string,
  deps: Pick<OAuthDeps, 'oauth' | 'oauthSettings' | 'clock'>,
): Promise<OAuthAccessPrincipal | null> => {
  const settings = deps.oauthSettings;
  const parts = parseSecret('access', raw);
  if (settings === null || parts === null) return null;
  const row = verified(settings.crypto, 'access', parts.secret, await deps.oauth.findAccessPrincipal(parts.selector), parts.selector);
  const now = new Date(deps.clock.nowIso());
  if (row === null || row.revokedAt !== null || row.grant.revokedAt !== null || row.expiresAt <= now || row.actor.disabledAt !== null) return null;
  return row.firstUsedAt !== null || (await deps.oauth.useAccessToken(row.id, now)) ? row : null;
};

export const authenticateOAuthAccessToken = async (
  raw: string,
  deps: Pick<OAuthDeps, 'oauth' | 'oauthSettings' | 'clock'>,
): Promise<AuthenticatedUser | null> => {
  const row = await findLiveOAuthAccessToken(raw, deps);
  if (row === null) return null;
  return {
    userId: row.user.id,
    email: row.user.email,
    name: row.user.name,
    emailVerified: row.user.emailVerified,
    apiToken: {
      tokenId: row.id,
      tenantId: row.grant.tenantId,
      actor: row.actor,
      scopes: row.scopes,
      projectAccess: { mode: 'all_including_future' },
      audience: row.grant.resource,
    },
  };
};

export const oauthAuthorizationServerMetadata = (settings: OAuthSettings) => ({
  issuer: settings.issuer,
  authorization_endpoint: `${settings.issuer}/oauth/authorize`,
  token_endpoint: `${settings.issuer}/oauth/token`,
  revocation_endpoint: `${settings.issuer}/oauth/revoke`,
  device_authorization_endpoint: `${settings.issuer}/oauth/device_authorization`,
  response_types_supported: ['code'],
  response_modes_supported: ['query'],
  grant_types_supported: ['authorization_code', 'refresh_token', DEVICE_GRANT_TYPE],
  code_challenge_methods_supported: ['S256'],
  token_endpoint_auth_methods_supported: ['none'],
  revocation_endpoint_auth_methods_supported: ['none'],
  scopes_supported: [...OAUTH_SCOPES],
  authorization_response_iss_parameter_supported: true,
});

export const oauthProtectedResourceMetadata = (settings: OAuthSettings, resource: OAuthResource) => ({
  resource: oauthResourceUri(settings.issuer, resource),
  authorization_servers: [settings.issuer],
  scopes_supported: resource === 'api' ? [...OAUTH_SCOPES] : OAUTH_SCOPES.filter((scope) => scope !== PAT_ISSUE_SCOPE),
  bearer_methods_supported: ['header'],
  resource_name: resource === 'api' ? 'Taskoid API' : 'Taskoid MCP',
});

const normalizeUserCode = (raw: string | undefined): string | null => {
  const normalized = raw?.toUpperCase().replaceAll(/[\s-]/g, '') ?? '';
  return USER_CODE_PATTERN.test(normalized) ? normalized : null;
};

const userCodeDigest = (crypto: OAuthCrypto, normalized: string): string => {
  const digest = crypto.digest('user_code', crypto.currentPepperVersion, 'device', normalized);
  if (digest === null) throw new Error('The current token pepper is missing');
  return digest;
};

const formatUserCode = (normalized: string): string => `${normalized.slice(0, 4)}-${normalized.slice(4)}`;

const USER_CODE_ATTEMPTS = 3;

const storeDeviceCode = async (
  record: NewOAuthSecret,
  client: OAuthClient,
  scopes: readonly OAuthScope[],
  resource: OAuthResource,
  settings: OAuthSettings,
  deps: OAuthDeps,
): Promise<string | null> => {
  for (let attempt = 0; attempt < USER_CODE_ATTEMPTS; attempt += 1) {
    const userCode = settings.crypto.newUserCode();
    const stored = await deps.oauth.createDeviceCode({
      ...record, clientId: client.id, userCodeDigest: userCodeDigest(settings.crypto, userCode), scopes, resource,
      intervalSeconds: DEVICE_POLL_INTERVAL_SECONDS,
    });
    if (stored) return userCode;
  }
  return null;
};

export const startDeviceAuthorization = async (
  entries: Iterable<[string, string]>,
  authorization: string | null,
  deps: OAuthDeps,
): Promise<Result<DeviceAuthorizationResponse, OAuthError>> => {
  const settings = deps.oauthSettings;
  if (settings === null) return err(oauthError('invalid_request', 'The OAuth server is not enabled'));
  const read = readOAuthParams(entries);
  if (!read.ok) return read;
  const client = await publicClient(read.value, authorization, deps);
  if (!client.ok) return client;
  if (!client.value.deviceGrant) return err(oauthError('unauthorized_client', 'This client may not use the device authorization grant'));
  const scopes = parseScopes(read.value.get('scope'), client.value.scopes);
  if (scopes === null) return err(oauthError('invalid_scope', 'The requested scope is unknown or not allowed for this client'));
  const resourceUri = read.value.get('resource');
  const resource = resourceUri === undefined ? null : resourceOf(settings.issuer, resourceUri);
  if (resource === null || !client.value.resources.includes(resource)) return err(oauthError('invalid_target', 'A resource served by this authorization server is required'));
  if (!scopesFitResource(scopes, resource)) return err(oauthError('invalid_scope', 'The pat:issue scope is only granted for the API resource'));
  const now = new Date(deps.clock.nowIso());
  const device = mint(settings.crypto, 'device', deps.ids.nextId(), now, DEVICE_CODE_TTL_SECONDS * 1000);
  const userCode = await storeDeviceCode(device.record, client.value, scopes, resource, settings, deps);
  if (userCode === null) return err(oauthError('invalid_request', 'Could not allocate a user code, try again'));
  const verificationUri = `${settings.issuer}${OAUTH_DEVICE_PATH}`;
  return ok({
    device_code: device.raw,
    user_code: formatUserCode(userCode),
    verification_uri: verificationUri,
    verification_uri_complete: `${verificationUri}?user_code=${formatUserCode(userCode)}`,
    expires_in: DEVICE_CODE_TTL_SECONDS,
    interval: DEVICE_POLL_INTERVAL_SECONDS,
  });
};

export const findPendingDeviceAuthorization = async (
  rawUserCode: string | undefined,
  deps: Pick<OAuthDeps, 'oauth' | 'oauthSettings' | 'clock'>,
): Promise<{ device: OAuthDeviceRecord; userCode: string } | null> => {
  const settings = deps.oauthSettings;
  const normalized = normalizeUserCode(rawUserCode);
  if (settings === null || normalized === null) return null;
  const device = await deps.oauth.findPendingDeviceCode(userCodeDigest(settings.crypto, normalized), new Date(deps.clock.nowIso()));
  return device === null || device.client.disabledAt !== null || !device.client.deviceGrant ? null : { device, userCode: formatUserCode(normalized) };
};

export const approveDeviceAuthorization = async (
  ctx: Ctx,
  device: OAuthDeviceRecord,
  deps: OAuthDeps,
): Promise<Result<null, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  if (deps.oauthSettings === null) return err(unavailable('The OAuth server is not enabled on this instance'));
  const actor = ctx.identity.actor;
  if (actor === undefined || actor === null || actor.kind !== 'human') return err(forbidden('Authorizing a device requires a human session'));
  const now = new Date(deps.clock.nowIso());
  const approved = await deps.oauth.approveDeviceCode(device.id, {
    id: deps.ids.nextId(), clientId: device.client.id, tenantId: tenant.value, userId: ctx.identity.userId, actorId: actor.id,
    scopes: device.scopes, resource: device.resource, createdAt: now,
  }, now);
  return approved ? ok(null) : err(appError('conflict', 'The device code is no longer pending'));
};

export const denyDeviceAuthorization = async (device: OAuthDeviceRecord, deps: Pick<OAuthDeps, 'oauth' | 'clock'>): Promise<boolean> =>
  deps.oauth.denyDeviceCode(device.id, new Date(deps.clock.nowIso()));
