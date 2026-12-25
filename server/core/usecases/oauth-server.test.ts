import { describe, expect, it } from 'vitest';
import type { Identity } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import {
  OAUTH_TEST_ISSUER, OAUTH_TEST_TENANT, OAUTH_TEST_USER, createOAuthFixture, fakeOAuthCrypto, oauthTestActor, oauthTestClient,
} from '../testing/oauth.js';
import {
  OAUTH_REFRESH_RETRY_GRACE_SECONDS, approveDeviceAuthorization, approveOAuthAuthorization, authenticateOAuthAccessToken, deniedAuthorizationLocation, denyDeviceAuthorization,
  exchangeOAuthToken, findLiveOAuthAccessToken, findPendingDeviceAuthorization, oauthAuthorizationServerMetadata, oauthProtectedResourceMetadata,
  redirectUriAllowed, revokeOAuthToken, startDeviceAuthorization, validateAuthorizationRequest, type AuthorizationRequest,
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

const refreshParams = (refreshToken: string | undefined, overrides: Record<string, string> = {}): [string, string][] =>
  Object.entries({ grant_type: 'refresh_token', client_id: 'taskoid-cli', refresh_token: refreshToken ?? '', ...overrides });

type Exchanged = Pick<Awaited<ReturnType<typeof exchanged>>, 'deps' | 'grants'>;

const refreshed = async ({ deps }: Exchanged, refreshToken: string | undefined, overrides: Record<string, string> = {}) => {
  const result = await exchangeOAuthToken(refreshParams(refreshToken, overrides), null, deps);
  if (!result.ok) throw new Error(result.error.error);
  return result.value;
};

const refreshError = async ({ deps }: Exchanged, refreshToken: string | undefined, overrides: Record<string, string> = {}) => {
  const result = await exchangeOAuthToken(refreshParams(refreshToken, overrides), null, deps);
  return result.ok ? null : result.error.error;
};

const revokedAt = ({ grants }: Exchanged) => [...grants.values()][0]?.revokedAt;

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

  it('revokes the family when a refresh token comes back after its successor was refreshed (SEC-43)', async () => {
    const result = await exchanged();
    const rotated = await refreshed(result, result.tokens.refresh_token);
    const next = await refreshed(result, rotated.refresh_token);
    expect(await refreshError(result, result.tokens.refresh_token)).toBe('invalid_grant');
    expect(await refreshError(result, next.refresh_token)).toBe('invalid_grant');
    expect(await authenticateOAuthAccessToken(next.access_token, result.deps)).toBeNull();
    expect(revokedAt(result)).not.toBeNull();
  });

  it('replaces an unused successor when the reply was lost (SEC-43)', async () => {
    const result = await exchanged();
    const lost = await refreshed(result, result.tokens.refresh_token);
    const retried = await refreshed(result, result.tokens.refresh_token);
    expect(retried.scope).toBe('tasks:read tasks:update');
    expect(await authenticateOAuthAccessToken(lost.access_token, result.deps)).toBeNull();
    expect(await authenticateOAuthAccessToken(retried.access_token, result.deps)).not.toBeNull();
    expect((await refreshed(result, retried.refresh_token)).refresh_token).toBeDefined();
    expect(revokedAt(result)).toBeNull();
  });

  it('revokes the family when a retry follows the first use of the successor access token (SEC-43)', async () => {
    const result = await exchanged();
    const rotated = await refreshed(result, result.tokens.refresh_token);
    expect(await authenticateOAuthAccessToken(rotated.access_token, result.deps)).not.toBeNull();
    expect(await refreshError(result, result.tokens.refresh_token)).toBe('invalid_grant');
    expect(revokedAt(result)).not.toBeNull();
  });

  it('revokes the family when a replaced successor refresh token comes back (SEC-43)', async () => {
    const result = await exchanged();
    const replaced = await refreshed(result, result.tokens.refresh_token);
    const retried = await refreshed(result, result.tokens.refresh_token);
    expect(await refreshError(result, replaced.refresh_token)).toBe('invalid_grant');
    expect(await authenticateOAuthAccessToken(retried.access_token, result.deps)).toBeNull();
  });

  it('counts the grace from the rotation and never extends it (SEC-43)', async () => {
    const result = await exchanged();
    const rotation = Date.parse('2026-12-19T10:00:00.000Z');
    await refreshed(result, result.tokens.refresh_token);
    result.setNow(new Date(rotation + OAUTH_REFRESH_RETRY_GRACE_SECONDS * 1000 - 1).toISOString());
    await refreshed(result, result.tokens.refresh_token);
    result.setNow(new Date(rotation + OAUTH_REFRESH_RETRY_GRACE_SECONDS * 1000).toISOString());
    expect(await refreshError(result, result.tokens.refresh_token)).toBe('invalid_grant');
    expect(revokedAt(result)).not.toBeNull();
  });

  it('revokes on the second use while the grace is off and still records the first use', async () => {
    const result = await exchanged();
    const off = { ...result, deps: { ...result.deps, oauthSettings: { ...result.settings, refreshRetryGrace: false } } };
    const rotated = await refreshed(off, result.tokens.refresh_token);
    expect(await authenticateOAuthAccessToken(rotated.access_token, off.deps)).not.toBeNull();
    expect([...result.accessTokens.values()].at(-1)).toMatchObject({ rotatedFromId: null, firstUsedAt: new Date('2026-12-19T10:00:00.000Z') });
    expect(await refreshError(off, result.tokens.refresh_token)).toBe('invalid_grant');
    expect(revokedAt(result)).not.toBeNull();
  });

  it('keeps one valid pair after two parallel refreshes', async () => {
    const result = await exchanged();
    const pairs = await Promise.all([refreshed(result, result.tokens.refresh_token), refreshed(result, result.tokens.refresh_token)]);
    const accepted = await Promise.all(pairs.map((pair) => authenticateOAuthAccessToken(pair.access_token, result.deps)));
    expect(accepted.filter((user) => user !== null)).toHaveLength(1);
  });

  it.each([
    ['a wider scope', { scope: 'tasks:read tasks:update' }],
    ['another resource', { resource: `${OAUTH_TEST_ISSUER}/mcp` }],
  ])('revokes the family when a retry asks for %s', async (_what, overrides) => {
    const result = await exchanged();
    const narrowed = await refreshed(result, result.tokens.refresh_token, { scope: 'tasks:read' });
    expect(await refreshError(result, result.tokens.refresh_token, overrides)).toBe('invalid_grant');
    expect(await authenticateOAuthAccessToken(narrowed.access_token, result.deps)).toBeNull();
  });

  it('keeps the narrowed scope when a retry names none', async () => {
    const result = await exchanged();
    await refreshed(result, result.tokens.refresh_token, { scope: 'tasks:read' });
    expect((await refreshed(result, result.tokens.refresh_token)).scope).toBe('tasks:read');
  });

  it('ignores a retry from another client', async () => {
    const result = await exchanged();
    const rotated = await refreshed(result, result.tokens.refresh_token);
    expect(await refreshError(result, result.tokens.refresh_token, { client_id: 'other-app' })).toBe('invalid_grant');
    expect(await authenticateOAuthAccessToken(rotated.access_token, result.deps)).not.toBeNull();
  });

  it('refuses a retry for a grant revoked meanwhile', async () => {
    const result = await exchanged();
    const rotated = await refreshed(result, result.tokens.refresh_token);
    await revokeOAuthToken([['client_id', 'taskoid-cli'], ['token', rotated.refresh_token ?? '']], null, result.deps);
    expect(await refreshError(result, result.tokens.refresh_token)).toBe('invalid_grant');
  });

  it('revokes the family when it keeps losing the race for the successor', async () => {
    const result = await exchanged();
    await refreshed(result, result.tokens.refresh_token);
    const contended = { ...result, deps: { ...result.deps, oauth: { ...result.deps.oauth, replaceUnusedSuccessor: () => Promise.resolve(false) } } };
    expect(await refreshError(contended, result.tokens.refresh_token)).toBe('invalid_grant');
    expect(revokedAt(result)).not.toBeNull();
  });

  it('refuses an access token replaced between its lookup and its first use', async () => {
    const result = await exchanged();
    const deps = { ...result.deps, oauth: { ...result.deps.oauth, useAccessToken: () => Promise.resolve(false) } };
    expect(await authenticateOAuthAccessToken(result.tokens.access_token, deps)).toBeNull();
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
    expect((await revokeOAuthToken([['client_id', 'taskoid-cli'], ['token', result.tokens.refresh_token ?? '']], null, result.deps)).ok).toBe(true);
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
    expect((await revokeOAuthToken([['client_id', 'other-app'], ['token', result.tokens.refresh_token ?? '']], null, result.deps)).ok).toBe(true);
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
      device_authorization_endpoint: `${OAUTH_TEST_ISSUER}/oauth/device_authorization`,
    });
    expect(oauthAuthorizationServerMetadata(settings).grant_types_supported).toContain('urn:ietf:params:oauth:grant-type:device_code');
    expect(oauthAuthorizationServerMetadata(settings).scopes_supported).toContain('pat:issue');
    expect(oauthProtectedResourceMetadata(settings, 'mcp').scopes_supported).not.toContain('pat:issue');
    expect(oauthProtectedResourceMetadata(settings, 'api').resource).toBe(OAUTH_TEST_ISSUER);
    expect(oauthProtectedResourceMetadata(settings, 'mcp')).toMatchObject({ resource: `${OAUTH_TEST_ISSUER}/mcp`, resource_name: 'Taskoid MCP' });
  });
});

const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';

const deviceParams = (overrides: Record<string, string | null> = {}): [string, string][] =>
  Object.entries({ client_id: 'taskoid-cli', scope: 'tasks:read pat:issue', resource: OAUTH_TEST_ISSUER, ...overrides })
    .flatMap(([name, value]) => (value === null ? [] : [[name, value]]));

const devicePoll = (deviceCode: string, overrides: Record<string, string | null> = {}): [string, string][] =>
  Object.entries({ grant_type: DEVICE_GRANT, client_id: 'taskoid-cli', device_code: deviceCode, ...overrides })
    .flatMap(([name, value]) => (value === null ? [] : [[name, value]]));

const startDevice = async (overrides: Record<string, string | null> = {}) => {
  const fixture = createOAuthFixture();
  const started = await startDeviceAuthorization(deviceParams(overrides), null, fixture.deps);
  if (!started.ok) throw new Error(started.error.error);
  return { ...fixture, started: started.value };
};

const approvedDevice = async (overrides: Record<string, string | null> = {}) => {
  const result = await startDevice(overrides);
  const pending = await findPendingDeviceAuthorization(result.started.user_code, result.deps);
  if (pending === null) throw new Error('Expected a pending device code');
  const approved = await approveDeviceAuthorization(ctxOf(), pending.device, result.deps);
  if (!approved.ok) throw new Error(approved.error.message);
  return { ...result, pending };
};

describe('startDeviceAuthorization (SEC-45)', () => {
  it('returns RFC 8628 fields and stores only digests of both codes', async () => {
    const { started, deviceCodes } = await startDevice();
    expect(started).toMatchObject({
      user_code: expect.stringMatching(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/),
      verification_uri: `${OAUTH_TEST_ISSUER}/oauth/device`,
      expires_in: 600,
      interval: 5,
    });
    expect(started.device_code).toMatch(/^tkdc_[0-9a-f]{24}_[A-Za-z0-9_-]{43}$/);
    expect(started.verification_uri_complete).toBe(`${OAUTH_TEST_ISSUER}/oauth/device?user_code=${started.user_code}`);
    const [row] = [...deviceCodes.values()];
    expect(row).toMatchObject({ scopes: ['tasks:read', 'pat:issue'], resource: 'api', intervalSeconds: 5 });
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(started.device_code.slice(-43));
    expect(stored).not.toContain(started.user_code.replace('-', ''));
  });

  it.each([
    [{ client_id: 'other-app' }, 'unauthorized_client'],
    [{ client_id: 'retired-app' }, 'invalid_client'],
    [{ client_id: null }, 'invalid_client'],
    [{ scope: 'tasks:read admin:everything' }, 'invalid_scope'],
    [{ resource: null }, 'invalid_target'],
    [{ resource: 'https://evil.example' }, 'invalid_target'],
    [{ resource: `${OAUTH_TEST_ISSUER}/mcp` }, 'invalid_scope'],
  ])('refuses %o', async (overrides, error) => {
    const fixture = createOAuthFixture();
    const result = await startDeviceAuthorization(deviceParams(overrides), null, fixture.deps);
    expect(result).toMatchObject({ ok: false, error: { error } });
  });

  it('refuses a confidential client, a dormant server and an exhausted user code space', async () => {
    const fixture = createOAuthFixture();
    expect(await startDeviceAuthorization(deviceParams(), 'Basic abc', fixture.deps)).toMatchObject({ ok: false, error: { error: 'invalid_client' } });
    expect(await startDeviceAuthorization(deviceParams(), null, { ...fixture.deps, oauthSettings: null })).toMatchObject({ ok: false });
    const crowded = createOAuthFixture();
    const sameCode = { ...crowded.deps, oauthSettings: { ...crowded.settings, crypto: { ...crowded.settings.crypto, newUserCode: () => 'BCDFGHJK' } } };
    expect((await startDeviceAuthorization(deviceParams(), null, sameCode)).ok).toBe(true);
    expect(await startDeviceAuthorization(deviceParams(), null, sameCode)).toMatchObject({ ok: false, error: { error: 'invalid_request' } });
  });
});

describe('device verification (SEC-45)', () => {
  it('finds a pending code from any spelling of the user code', async () => {
    const { started, deps } = await startDevice();
    const compact = started.user_code.replace('-', '');
    expect(await findPendingDeviceAuthorization(` ${compact.toLowerCase().slice(0, 4)} ${compact.slice(4)} `, deps)).toMatchObject({ userCode: started.user_code });
    expect(await findPendingDeviceAuthorization('BCDF-GHJA', deps)).toBeNull();
    expect(await findPendingDeviceAuthorization(undefined, deps)).toBeNull();
    expect(await findPendingDeviceAuthorization(started.user_code, { ...deps, oauthSettings: null })).toBeNull();
  });

  it('requires token management and a human actor to approve, and approves once', async () => {
    const { started, deps } = await startDevice();
    const pending = await findPendingDeviceAuthorization(started.user_code, deps);
    if (pending === null) throw new Error('Expected a pending device code');
    expect(await approveDeviceAuthorization(ctxOf({ memberId: null }), pending.device, deps)).toMatchObject({ ok: false });
    expect(await approveDeviceAuthorization(ctxOf({ actor: { ...oauthTestActor, kind: 'agent' } }), pending.device, deps))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await approveDeviceAuthorization(ctxOf(), pending.device, deps)).toEqual({ ok: true, value: null });
    expect(await approveDeviceAuthorization(ctxOf(), pending.device, deps)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await findPendingDeviceAuthorization(started.user_code, deps)).toBeNull();
  });

  it('expires the user code with the device code', async () => {
    const { started, deps, setNow } = await startDevice();
    setNow('2026-12-19T10:10:00.000Z');
    expect(await findPendingDeviceAuthorization(started.user_code, deps)).toBeNull();
  });
});

describe('exchangeOAuthToken: device_code (SEC-45)', () => {
  it('answers authorization_pending, then slow_down when polled faster than the interval', async () => {
    const { started, deps, setNow, deviceCodes } = await startDevice();
    expect(await exchangeOAuthToken(devicePoll(started.device_code), null, deps)).toMatchObject({ ok: false, error: { error: 'authorization_pending' } });
    setNow('2026-12-19T10:00:02.000Z');
    expect(await exchangeOAuthToken(devicePoll(started.device_code), null, deps)).toMatchObject({ ok: false, error: { error: 'slow_down' } });
    expect([...deviceCodes.values()][0]?.intervalSeconds).toBe(10);
    setNow('2026-12-19T10:00:13.000Z');
    expect(await exchangeOAuthToken(devicePoll(started.device_code), null, deps)).toMatchObject({ ok: false, error: { error: 'authorization_pending' } });
  });

  it('issues a scoped access token bound to the resource, without a refresh token for pat:issue', async () => {
    const { started, deps } = await approvedDevice();
    const result = await exchangeOAuthToken(devicePoll(started.device_code), null, deps);
    if (!result.ok) throw new Error(result.error.error);
    expect(result.value).toMatchObject({ token_type: 'Bearer', expires_in: 600, scope: 'tasks:read pat:issue' });
    expect(result.value.refresh_token).toBeUndefined();
    expect(await findLiveOAuthAccessToken(result.value.access_token, deps)).toMatchObject({ scopes: ['tasks:read', 'pat:issue'], grant: { resource: 'api' } });
  });

  it('issues a refresh token when pat:issue is not requested', async () => {
    const { started, deps } = await approvedDevice({ scope: 'tasks:read', resource: `${OAUTH_TEST_ISSUER}/mcp` });
    const result = await exchangeOAuthToken(devicePoll(started.device_code, { resource: `${OAUTH_TEST_ISSUER}/mcp` }), null, deps);
    if (!result.ok) throw new Error(result.error.error);
    expect(result.value.refresh_token).toMatch(/^tkrt_[0-9a-f]{24}_[A-Za-z0-9_-]{43}$/);
    expect(await authenticateOAuthAccessToken(result.value.access_token, deps)).toMatchObject({ apiToken: { audience: 'mcp', scopes: ['tasks:read'] } });
  });

  it('fails closed on replay and revokes the issued grant', async () => {
    const { started, deps } = await approvedDevice();
    const first = await exchangeOAuthToken(devicePoll(started.device_code), null, deps);
    if (!first.ok) throw new Error(first.error.error);
    expect(await exchangeOAuthToken(devicePoll(started.device_code), null, deps)).toMatchObject({ ok: false, error: { error: 'invalid_grant' } });
    expect(await findLiveOAuthAccessToken(first.value.access_token, deps)).toBeNull();
  });

  it('revokes the grant when a racing exchange consumed the code after this one read it', async () => {
    const { started, deps } = await approvedDevice();
    const selector = /^tkdc_([0-9a-f]{24})_/.exec(started.device_code)?.[1] ?? '';
    const stale = await deps.oauth.findDeviceCode(selector);
    const first = await exchangeOAuthToken(devicePoll(started.device_code), null, deps);
    if (!first.ok) throw new Error(first.error.error);
    const racing = { ...deps, oauth: { ...deps.oauth, findDeviceCode: () => Promise.resolve(stale) } };
    expect(await exchangeOAuthToken(devicePoll(started.device_code), null, racing)).toMatchObject({ ok: false, error: { error: 'invalid_grant' } });
    expect(await findLiveOAuthAccessToken(first.value.access_token, deps)).toBeNull();
  });

  it('reports access_denied after a denial and expired_token after expiry', async () => {
    const denied = await startDevice();
    const pending = await findPendingDeviceAuthorization(denied.started.user_code, denied.deps);
    if (pending === null) throw new Error('Expected a pending device code');
    expect(await denyDeviceAuthorization(pending.device, denied.deps)).toBe(true);
    expect(await denyDeviceAuthorization(pending.device, denied.deps)).toBe(false);
    expect(await exchangeOAuthToken(devicePoll(denied.started.device_code), null, denied.deps)).toMatchObject({ ok: false, error: { error: 'access_denied' } });
    const expired = await approvedDevice();
    expired.setNow('2026-12-19T10:10:00.000Z');
    expect(await exchangeOAuthToken(devicePoll(expired.started.device_code), null, expired.deps)).toMatchObject({ ok: false, error: { error: 'expired_token' } });
  });

  it.each([
    [{ device_code: 'tkdc_bad' }, 'invalid_grant'],
    [{ client_id: 'other-app' }, 'unauthorized_client'],
    [{ resource: `${OAUTH_TEST_ISSUER}/mcp` }, 'invalid_target'],
  ])('refuses %o', async (overrides, error) => {
    const { started, deps } = await approvedDevice();
    expect(await exchangeOAuthToken(devicePoll(started.device_code, overrides), null, deps)).toMatchObject({ ok: false, error: { error } });
  });

  it('refuses a forged secret behind a real selector', async () => {
    const { started, deps } = await approvedDevice();
    const forged = started.device_code.replace(/[A-Za-z0-9_-]{43}$/, 'f'.repeat(43));
    expect(await exchangeOAuthToken(devicePoll(forged), null, deps)).toMatchObject({ ok: false, error: { error: 'invalid_grant' } });
  });
});
