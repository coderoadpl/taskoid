import { describe, expect, it } from 'vitest';
import type { Identity } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import {
  OAUTH_TEST_ISSUER, OAUTH_TEST_TENANT, OAUTH_TEST_USER, createOAuthFixture, fakeOAuthCrypto, oauthTestActor, oauthTestClient,
} from '../testing/oauth.js';
import {
  approveOAuthAuthorization, authenticateOAuthAccessToken, deniedAuthorizationLocation, exchangeOAuthToken, oauthAuthorizationServerMetadata,
  oauthProtectedResourceMetadata, redirectUriAllowed, revokeOAuthToken, validateAuthorizationRequest, type AuthorizationRequest,
} from './oauth-server.js';

const VERIFIER = 'v'.repeat(43) + '-verifier._~';
const REDIRECT = 'http://127.0.0.1/callback';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  actor: oauthTestActor, userId: OAUTH_TEST_USER, email: 'ada@example.test', name: 'Ada', emailVerified: true,
  tenantId: OAUTH_TEST_TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: null, memberId: 'member-a', ...overrides,
});
const ctxOf = (overrides: Partial<Identity> = {}): Ctx => ({ identity: identity(overrides), tenantCreationMode: 'open' });

const authorizeParams = (overrides: Record<string, string | null> = {}): [string, string][] => {
  const base: Record<string, string | null> = {
    client_id: 'taskoid-cli', redirect_uri: REDIRECT, response_type: 'code', state: 'st-1',
    code_challenge: fakeOAuthCrypto().s256(VERIFIER), code_challenge_method: 'S256', scope: 'tasks:read tasks:update', resource: OAUTH_TEST_ISSUER,
    ...overrides,
  };
  return Object.entries(base).flatMap(([name, value]) => (value === null ? [] : [[name, value]]));
};

const query = (location: string): URLSearchParams => new URL(location).searchParams;

const setup = async (overrides: Record<string, string | null> = {}) => {
  const fixture = createOAuthFixture();
  const validation = await validateAuthorizationRequest(authorizeParams(overrides), fixture.deps, fixture.settings);
  if (validation.kind !== 'valid') throw new Error(`Expected a valid request, got ${validation.kind}`);
  const approved = await approveOAuthAuthorization(ctxOf(), validation.request, fixture.deps);
  if (!approved.ok) throw new Error('Expected approval');
  const code = query(approved.value.location).get('code') ?? '';
  return { ...fixture, request: validation.request, location: approved.value.location, code };
};

const tokenParams = (code: string, overrides: Record<string, string | null> = {}): [string, string][] =>
  Object.entries({
    grant_type: 'authorization_code', client_id: 'taskoid-cli', code, code_verifier: VERIFIER, redirect_uri: REDIRECT, ...overrides,
  }).flatMap(([name, value]) => (value === null ? [] : [[name, value]]));

const exchanged = async (overrides: Record<string, string | null> = {}) => {
  const setupResult = await setup(overrides);
  const tokens = await exchangeOAuthToken(tokenParams(setupResult.code), null, setupResult.deps);
  if (!tokens.ok) throw new Error(tokens.error.error);
  return { ...setupResult, tokens: tokens.value };
};

const refreshParams = (refreshToken: string, overrides: Record<string, string> = {}): [string, string][] =>
  Object.entries({ grant_type: 'refresh_token', client_id: 'taskoid-cli', refresh_token: refreshToken, ...overrides });

describe('validateAuthorizationRequest', () => {
  const validate = async (overrides: Record<string, string | null>, extra: [string, string][] = []) => {
    const fixture = createOAuthFixture();
    return validateAuthorizationRequest([...authorizeParams(overrides), ...extra], fixture.deps, fixture.settings);
  };

  it('accepts a complete PKCE S256 request', async () => {
    const result = await validate({});
    expect(result.kind).toBe('valid');
    if (result.kind === 'valid') expect(result.request).toMatchObject({ resource: 'api', scopes: ['tasks:read', 'tasks:update'], state: 'st-1' });
  });

  it.each([
    [{ client_id: null }, 'invalid_client'],
    [{ client_id: 'nobody' }, 'invalid_client'],
    [{ client_id: 'retired-app' }, 'invalid_client'],
    [{ redirect_uri: null }, 'invalid_request'],
    [{ redirect_uri: 'https://evil.example/callback' }, 'invalid_request'],
    [{ redirect_uri: 'http://127.0.0.1/callback/../evil' }, 'invalid_request'],
    [{ redirect_uri: 'http://127.0.0.1/callback?next=https://evil.example' }, 'invalid_request'],
    [{ redirect_uri: 'taskoid://oauth/callback/extra' }, 'invalid_request'],
    [{ redirect_uri: 'http://localhost/callback' }, 'invalid_request'],
  ])('refuses %o without redirecting (SEC-44)', async (overrides, error) => {
    const result = await validate(overrides);
    expect(result).toEqual({ kind: 'fatal', error: expect.objectContaining({ error }) });
  });

  it('refuses a repeated parameter without redirecting', async () => {
    expect((await validate({}, [['state', 'again']])).kind).toBe('fatal');
  });

  it.each([
    [{ response_type: 'token' }, 'unsupported_response_type'],
    [{ state: null }, 'invalid_request'],
    [{ state: 's'.repeat(513) }, 'invalid_request'],
    [{ code_challenge_method: null }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: null }, 'invalid_request'],
    [{ code_challenge: 'short' }, 'invalid_request'],
    [{ scope: null }, 'invalid_scope'],
    [{ scope: 'tasks:read root' }, 'invalid_scope'],
    [{ resource: null }, 'invalid_target'],
    [{ resource: 'https://evil.example' }, 'invalid_target'],
  ])('redirects %o back to the registered client with %s (SEC-40)', async (overrides, error) => {
    const result = await validate(overrides);
    expect(result.kind).toBe('redirect');
    if (result.kind !== 'redirect') return;
    const url = new URL(result.location);
    expect(`${url.origin}${url.pathname}`).toBe(REDIRECT);
    expect(url.searchParams.get('error')).toBe(error);
    expect(url.searchParams.get('iss')).toBe(OAUTH_TEST_ISSUER);
  });

  it('accepts the MCP resource and the API resource with a trailing slash', async () => {
    const mcp = await validate({ resource: `${OAUTH_TEST_ISSUER}/mcp` });
    const api = await validate({ resource: `${OAUTH_TEST_ISSUER}/` });
    expect(mcp.kind === 'valid' && mcp.request.resource).toBe('mcp');
    expect(api.kind === 'valid' && api.request.resource).toBe('api');
  });
});

describe('redirectUriAllowed', () => {
  it('allows any port on a registered loopback redirect and nothing else', () => {
    expect(redirectUriAllowed(oauthTestClient, 'http://127.0.0.1:53111/callback')).toBe(true);
    expect(redirectUriAllowed(oauthTestClient, 'taskoid://oauth/callback')).toBe(true);
    expect(redirectUriAllowed(oauthTestClient, 'http://127.0.0.1:53111/other')).toBe(false);
    expect(redirectUriAllowed(oauthTestClient, 'http://127.0.0.1:53111/callback#frag')).toBe(false);
    expect(redirectUriAllowed(oauthTestClient, 'http://user:pw@127.0.0.1:53111/callback')).toBe(false);
    expect(redirectUriAllowed(oauthTestClient, 'https://127.0.0.1:53111/callback')).toBe(false);
    expect(redirectUriAllowed(oauthTestClient, 'not a url')).toBe(false);
    expect(redirectUriAllowed({ ...oauthTestClient, redirectUris: ['http://127.0.0.1:8000/callback'] }, 'http://127.0.0.1:9000/callback')).toBe(false);
  });
});

describe('approveOAuthAuthorization', () => {
  it('stores a grant and redirects with a code, state and issuer', async () => {
    const result = await setup();
    const params = query(result.location);
    expect(params.get('code')).toMatch(/^tkac_[0-9a-f]{24}_[A-Za-z0-9_-]{43}$/);
    expect(params.get('state')).toBe('st-1');
    expect(params.get('iss')).toBe(OAUTH_TEST_ISSUER);
    expect([...result.grants.values()]).toEqual([expect.objectContaining({
      tenantId: OAUTH_TEST_TENANT, userId: OAUTH_TEST_USER, actorId: oauthTestActor.id, resource: 'api', revokedAt: null,
    })]);
  });

  it('requires token management, the enabled server and a human actor', async () => {
    const fixture = createOAuthFixture();
    const validation = await validateAuthorizationRequest(authorizeParams(), fixture.deps, fixture.settings);
    if (validation.kind !== 'valid') throw new Error('invalid');
    const viewer = await approveOAuthAuthorization(ctxOf({ staffRole: null, memberId: null }), validation.request, fixture.deps);
    expect(viewer.ok).toBe(false);
    const off = await approveOAuthAuthorization(ctxOf(), validation.request, { ...fixture.deps, oauthSettings: null });
    expect(!off.ok && off.error.code).toBe('unavailable');
    const agent = await approveOAuthAuthorization(ctxOf({ actor: { ...oauthTestActor, kind: 'agent' } }), validation.request, fixture.deps);
    expect(!agent.ok && agent.error.code).toBe('forbidden');
    expect(fixture.grants.size).toBe(0);
  });

  it('builds an access_denied redirect for a refusal', () => {
    const request: AuthorizationRequest = {
      client: oauthTestClient, redirectUri: REDIRECT, state: 'st', codeChallenge: 'c'.repeat(43), scopes: ['tasks:read'], resource: 'api',
    };
    const params = query(deniedAuthorizationLocation(request, createOAuthFixture().settings));
    expect(params.get('error')).toBe('access_denied');
    expect(params.get('state')).toBe('st');
  });
});

describe('exchangeOAuthToken: authorization_code', () => {
  it('issues an access and refresh pair once', async () => {
    const result = await exchanged();
    expect(result.tokens).toMatchObject({ token_type: 'Bearer', expires_in: 600, scope: 'tasks:read tasks:update' });
    expect(result.tokens.access_token).toMatch(/^tkat_/);
    expect(result.tokens.refresh_token).toMatch(/^tkrt_/);
  });

  it('accepts an explicit matching resource and a loopback redirect with a port', async () => {
    const result = await setup({ redirect_uri: 'http://127.0.0.1:4711/callback', resource: `${OAUTH_TEST_ISSUER}/mcp` });
    const tokens = await exchangeOAuthToken(
      tokenParams(result.code, { redirect_uri: 'http://127.0.0.1:4711/callback', resource: `${OAUTH_TEST_ISSUER}/mcp` }), null, result.deps,
    );
    expect(tokens.ok).toBe(true);
  });

  it('revokes the whole grant when a code is replayed (SEC-41)', async () => {
    const result = await exchanged();
    const replay = await exchangeOAuthToken(tokenParams(result.code), null, result.deps);
    expect(!replay.ok && replay.error.error).toBe('invalid_grant');
    expect([...result.grants.values()][0]?.revokedAt).not.toBeNull();
    expect(await authenticateOAuthAccessToken(result.tokens.access_token, result.deps)).toBeNull();
    const refresh = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token), null, result.deps);
    expect(refresh.ok).toBe(false);
  });

  it.each([
    [{ code_verifier: null }],
    [{ code_verifier: 'short' }],
    [{ code_verifier: 'w'.repeat(64) }],
  ])('refuses a missing or wrong PKCE verifier %o and burns the code (SEC-40)', async (overrides) => {
    const result = await setup();
    const wrong = await exchangeOAuthToken(tokenParams(result.code, overrides), null, result.deps);
    expect(!wrong.ok && wrong.error.error).toBe('invalid_grant');
    const retry = await exchangeOAuthToken(tokenParams(result.code), null, result.deps);
    expect(retry.ok).toBe(false);
  });

  it.each([
    [{ redirect_uri: 'taskoid://oauth/callback' }, 'invalid_grant'],
    [{ redirect_uri: null }, 'invalid_grant'],
    [{ client_id: 'other-app' }, 'invalid_grant'],
    [{ resource: `${OAUTH_TEST_ISSUER}/mcp` }, 'invalid_target'],
    [{ code: 'tkac_nope' }, 'invalid_grant'],
    [{ code: `tkac_${'f'.repeat(24)}_${'x'.repeat(43)}` }, 'invalid_grant'],
  ])('refuses a mismatched exchange %o', async (overrides, error) => {
    const result = await setup();
    const tokens = await exchangeOAuthToken(tokenParams(result.code, overrides), null, result.deps);
    expect(!tokens.ok && tokens.error.error).toBe(error);
  });

  it('refuses a tampered code secret', async () => {
    const result = await setup();
    const tampered = `${result.code.slice(0, -1)}${result.code.endsWith('A') ? 'B' : 'A'}`;
    const tokens = await exchangeOAuthToken(tokenParams(tampered), null, result.deps);
    expect(tokens.ok).toBe(false);
  });

  it('refuses an expired code', async () => {
    const result = await setup();
    result.setNow('2026-12-19T10:01:00.000Z');
    const tokens = await exchangeOAuthToken(tokenParams(result.code), null, result.deps);
    expect(!tokens.ok && tokens.error.error).toBe('invalid_grant');
  });

  it('refuses confidential client credentials, unknown clients and grant types', async () => {
    const result = await setup();
    const basic = await exchangeOAuthToken(tokenParams(result.code), 'Basic abc', result.deps);
    expect(!basic.ok && basic.error.error).toBe('invalid_client');
    const secret = await exchangeOAuthToken(tokenParams(result.code, { client_secret: 's' }), null, result.deps);
    expect(!secret.ok && secret.error.error).toBe('invalid_client');
    const unknown = await exchangeOAuthToken(tokenParams(result.code, { client_id: 'nobody' }), null, result.deps);
    expect(!unknown.ok && unknown.error.error).toBe('invalid_client');
    const implicit = await exchangeOAuthToken(tokenParams(result.code, { grant_type: 'password' }), null, result.deps);
    expect(!implicit.ok && implicit.error.error).toBe('unsupported_grant_type');
    const repeated = await exchangeOAuthToken([...tokenParams(result.code), ['code', 'again']], null, result.deps);
    expect(!repeated.ok && repeated.error.error).toBe('invalid_request');
    const off = await exchangeOAuthToken(tokenParams(result.code), null, { ...result.deps, oauthSettings: null });
    expect(off.ok).toBe(false);
  });

  it('refuses a code of a grant revoked meanwhile', async () => {
    const result = await setup();
    const grant = [...result.grants.values()][0];
    if (grant === undefined) throw new Error('no grant');
    await result.deps.oauth.revokeGrant(grant.id, new Date(), 'revoked');
    const tokens = await exchangeOAuthToken(tokenParams(result.code), null, result.deps);
    expect(!tokens.ok && tokens.error.error).toBe('invalid_grant');
  });
});

describe('exchangeOAuthToken: refresh_token', () => {
  it('rotates the refresh token and keeps the scope', async () => {
    const result = await exchanged();
    const rotated = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token), null, result.deps);
    expect(rotated.ok && rotated.value.scope).toBe('tasks:read tasks:update');
    expect(rotated.ok && rotated.value.refresh_token).not.toBe(result.tokens.refresh_token);
  });

  it('revokes the family when a used refresh token comes back (SEC-43)', async () => {
    const result = await exchanged();
    const rotated = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token), null, result.deps);
    if (!rotated.ok) throw new Error('rotation failed');
    const reuse = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token), null, result.deps);
    expect(!reuse.ok && reuse.error.error).toBe('invalid_grant');
    const next = await exchangeOAuthToken(refreshParams(rotated.value.refresh_token), null, result.deps);
    expect(next.ok).toBe(false);
    expect(await authenticateOAuthAccessToken(rotated.value.access_token, result.deps)).toBeNull();
  });

  it('lets only one of two parallel refreshes win and revokes the family', async () => {
    const result = await exchanged();
    const [first, second] = await Promise.all([
      exchangeOAuthToken(refreshParams(result.tokens.refresh_token), null, result.deps),
      exchangeOAuthToken(refreshParams(result.tokens.refresh_token), null, result.deps),
    ]);
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    expect([...result.grants.values()][0]?.revokedAt).not.toBeNull();
  });

  it('allows narrowing and refuses escalation', async () => {
    const result = await exchanged();
    const narrowed = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token, { scope: 'tasks:read' }), null, result.deps);
    if (!narrowed.ok) throw new Error('narrowing failed');
    expect(narrowed.value.scope).toBe('tasks:read');
    const widened = await exchangeOAuthToken(refreshParams(narrowed.value.refresh_token, { scope: 'tasks:read tasks:update' }), null, result.deps);
    expect(!widened.ok && widened.error.error).toBe('invalid_scope');
    const escalated = await exchanged();
    const admin = await exchangeOAuthToken(refreshParams(escalated.tokens.refresh_token, { scope: 'tasks:read tokens:manage' }), null, escalated.deps);
    expect(!admin.ok && admin.error.error).toBe('invalid_scope');
  });

  it('refuses a refresh from another client, for another resource or after expiry', async () => {
    const result = await exchanged();
    const other = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token, { client_id: 'other-app' }), null, result.deps);
    expect(!other.ok && other.error.error).toBe('invalid_grant');
    const target = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token, { resource: `${OAUTH_TEST_ISSUER}/mcp` }), null, result.deps);
    expect(!target.ok && target.error.error).toBe('invalid_target');
    const later = await exchanged();
    later.setNow('2027-01-19T10:00:00.000Z');
    const expired = await exchangeOAuthToken(refreshParams(later.tokens.refresh_token), null, later.deps);
    expect(!expired.ok && expired.error.error).toBe('invalid_grant');
    const malformed = await exchangeOAuthToken(refreshParams('tkrt_nope'), null, later.deps);
    expect(malformed.ok).toBe(false);
  });

  it('stops refreshing once the grant reaches its absolute lifetime', async () => {
    const result = await exchanged();
    let refreshToken = result.tokens.refresh_token;
    for (const day of ['2027-01-10', '2027-02-05', '2027-03-03']) {
      result.setNow(`${day}T10:00:00.000Z`);
      const rotated = await exchangeOAuthToken(refreshParams(refreshToken), null, result.deps);
      if (!rotated.ok) throw new Error(`refresh on ${day} failed`);
      refreshToken = rotated.value.refresh_token;
    }
    result.setNow('2027-03-19T10:00:00.000Z');
    const capped = await exchangeOAuthToken(refreshParams(refreshToken), null, result.deps);
    expect(capped.ok).toBe(false);
  });
});

describe('revokeOAuthToken', () => {
  it('revokes the grant family through its refresh token', async () => {
    const result = await exchanged();
    expect((await revokeOAuthToken([['client_id', 'taskoid-cli'], ['token', result.tokens.refresh_token]], null, result.deps)).ok).toBe(true);
    expect(await authenticateOAuthAccessToken(result.tokens.access_token, result.deps)).toBeNull();
  });

  it('revokes a single access token', async () => {
    const result = await exchanged();
    await revokeOAuthToken([['client_id', 'taskoid-cli'], ['token', result.tokens.access_token]], null, result.deps);
    expect(await authenticateOAuthAccessToken(result.tokens.access_token, result.deps)).toBeNull();
    const rotated = await exchangeOAuthToken(refreshParams(result.tokens.refresh_token), null, result.deps);
    expect(rotated.ok).toBe(true);
  });

  it('ignores tokens of another client or unknown tokens and validates the request', async () => {
    const result = await exchanged();
    expect((await revokeOAuthToken([['client_id', 'other-app'], ['token', result.tokens.access_token]], null, result.deps)).ok).toBe(true);
    expect((await revokeOAuthToken([['client_id', 'other-app'], ['token', result.tokens.refresh_token]], null, result.deps)).ok).toBe(true);
    expect(await authenticateOAuthAccessToken(result.tokens.access_token, result.deps)).not.toBeNull();
    expect((await revokeOAuthToken([['client_id', 'taskoid-cli'], ['token', 'garbage']], null, result.deps)).ok).toBe(true);
    const missing = await revokeOAuthToken([['client_id', 'taskoid-cli']], null, result.deps);
    expect(!missing.ok && missing.error.error).toBe('invalid_request');
    const secret = await revokeOAuthToken([['client_id', 'taskoid-cli'], ['token', 'x']], 'Basic abc', result.deps);
    expect(!secret.ok && secret.error.error).toBe('invalid_client');
    const repeated = await revokeOAuthToken([['token', 'x'], ['token', 'y']], null, result.deps);
    expect(repeated.ok).toBe(false);
    const off = await revokeOAuthToken([['client_id', 'taskoid-cli'], ['token', 'x']], null, { ...result.deps, oauthSettings: null });
    expect(off.ok).toBe(false);
  });
});

describe('authenticateOAuthAccessToken', () => {
  it('maps a live access token to a scoped principal with its audience', async () => {
    const result = await exchanged({ resource: `${OAUTH_TEST_ISSUER}/mcp` });
    const user = await authenticateOAuthAccessToken(result.tokens.access_token, result.deps);
    expect(user).toMatchObject({
      userId: OAUTH_TEST_USER,
      apiToken: { tenantId: OAUTH_TEST_TENANT, scopes: ['tasks:read', 'tasks:update'], audience: 'mcp', projectAccess: { mode: 'all_including_future' } },
    });
  });

  it('rejects expired, malformed, disabled-actor and dormant cases', async () => {
    const result = await exchanged();
    expect(await authenticateOAuthAccessToken('tkat_bad', result.deps)).toBeNull();
    expect(await authenticateOAuthAccessToken(result.tokens.access_token, { ...result.deps, oauthSettings: null })).toBeNull();
    result.disableActor();
    expect(await authenticateOAuthAccessToken(result.tokens.access_token, result.deps)).toBeNull();
    const fresh = await exchanged();
    fresh.setNow('2026-12-19T10:10:00.000Z');
    expect(await authenticateOAuthAccessToken(fresh.tokens.access_token, fresh.deps)).toBeNull();
  });
});

describe('metadata', () => {
  it('describes the authorization server and both protected resources', () => {
    const { settings } = createOAuthFixture();
    expect(oauthAuthorizationServerMetadata(settings)).toMatchObject({
      issuer: OAUTH_TEST_ISSUER,
      token_endpoint: `${OAUTH_TEST_ISSUER}/oauth/token`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    });
    expect(oauthProtectedResourceMetadata(settings, 'api').resource).toBe(OAUTH_TEST_ISSUER);
    expect(oauthProtectedResourceMetadata(settings, 'mcp')).toMatchObject({ resource: `${OAUTH_TEST_ISSUER}/mcp`, resource_name: 'Taskoid MCP' });
  });
});
