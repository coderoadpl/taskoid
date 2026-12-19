import { createHash } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMockOidcIssuer, type MockIssuerFaults, type MockOidcIssuer } from '../../../scripts/mock-oidc-issuer.js';
import type { UpstreamSignInPort } from '#core/index.js';
import { UPSTREAM_OIDC_POLICY, createUpstreamOidc, type UpstreamOidcSettings } from './upstream-oidc.js';

const ISSUER = 'https://id.together.example';
const CLIENT_ID = 'taskoid-owner-instance';
const CLIENT_SECRET = 'fixture-client-secret-value';
const REDIRECT_URI = 'https://taskoid.example/api/auth/together/callback';

interface Harness {
  issuer: MockOidcIssuer;
  upstream: UpstreamSignInPort;
}

const harness = (settings: Partial<UpstreamOidcSettings> = {}, faults: MockIssuerFaults = {}): Harness => {
  const issuerUrl = settings.issuer ?? ISSUER;
  const issuer = createMockOidcIssuer({
    issuer: issuerUrl,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: REDIRECT_URI,
  });
  issuer.faults = faults;
  const upstream = createUpstreamOidc({
    issuer: issuerUrl,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: REDIRECT_URI,
    insecureIssuerAllowed: false,
    fetch: issuer.fetch,
    ...settings,
  });
  return { issuer, upstream };
};

const signIn = async ({ issuer, upstream }: Harness) => {
  const started = await upstream.begin();
  if (!started.ok) return started;
  const callback = await issuer.authorize(started.value.authorizationUrl);
  return upstream.complete(callback.searchParams, started.value.transaction);
};

const signInWith = (faults: MockIssuerFaults, settings: Partial<UpstreamOidcSettings> = {}) =>
  signIn(harness(settings, faults));

const refusal = (code: 'unauthorized' | 'sign_in_unavailable', reason: string) => ({
  ok: false,
  error: { code, message: 'Upstream sign-in failed', details: { reason } },
});

const now = (): number => Math.floor(Date.now() / 1000);

const withClaims =
  (changes: Record<string, unknown>) =>
  (claims: Record<string, unknown>): Record<string, unknown> => ({ ...claims, ...changes });

const withoutClaim =
  (name: string) =>
  (claims: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(claims).filter(([claim]) => claim !== name));

afterEach(() => {
  vi.useRealTimers();
});

describe('upstream OIDC sign-in — the authorization request', () => {
  it('asks for the code flow with PKCE S256, state and nonce and nothing else', async () => {
    const { upstream } = harness();
    const started = await upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const url = new URL(started.value.authorizationUrl);
    const { state, nonce, codeVerifier } = started.value.transaction;

    expect(`${url.origin}${url.pathname}`).toBe(`${ISSUER}/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT_URI,
      scope: 'openid',
      state,
      nonce,
      code_challenge: createHash('sha256').update(codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
  });

  it('draws 256 fresh random bits for the state and a fresh nonce and verifier per attempt', async () => {
    const { upstream } = harness();
    const first = await upstream.begin();
    const second = await upstream.begin();
    if (!first.ok || !second.ok) throw new Error('begin failed');

    expect(Buffer.from(first.value.transaction.state, 'base64url')).toHaveLength(32);
    expect(first.value.transaction.state).not.toBe(second.value.transaction.state);
    expect(first.value.transaction.nonce).not.toBe(second.value.transaction.nonce);
    expect(first.value.transaction.codeVerifier).not.toBe(second.value.transaction.codeVerifier);
  });

  it('never puts the client secret or the verifier into the authorization URL', async () => {
    const { upstream } = harness();
    const started = await upstream.begin();
    if (!started.ok) throw new Error('begin failed');

    expect(started.value.authorizationUrl).not.toContain(CLIENT_SECRET);
    expect(started.value.authorizationUrl).not.toContain(started.value.transaction.codeVerifier);
  });
});

describe('upstream OIDC sign-in — a valid login', () => {
  it('returns the verified issuer, subject and claims', async () => {
    const h = harness();
    h.issuer.identity.email = 'owner@together.example';

    const result = await signIn(h);

    expect(result).toMatchObject({
      ok: true,
      value: {
        issuer: ISSUER,
        subject: 'mock-subject',
        claims: { iss: ISSUER, sub: 'mock-subject', aud: CLIENT_ID, email: 'owner@together.example' },
      },
    });
  });

  it('hands back no upstream token', async () => {
    const h = harness();
    const result = await signIn(h);

    const serialized = JSON.stringify(result);
    expect(h.issuer.issuedIdTokens).toHaveLength(1);
    expect(h.issuer.issuedAccessTokens).toHaveLength(1);
    for (const token of [...h.issuer.issuedIdTokens, ...h.issuer.issuedAccessTokens]) {
      expect(serialized).not.toContain(token);
    }
  });

  it('authenticates with client_secret_basic and keeps the secret out of the form', async () => {
    const h = harness();
    await signIn(h);

    const [request] = h.issuer.tokenRequests;
    const credentials = Buffer.from((request?.authorization ?? '').replace(/^Basic /, ''), 'base64').toString('utf8');
    expect(credentials.split(':').map((part) => decodeURIComponent(part))).toEqual([CLIENT_ID, CLIENT_SECRET]);
    expect(request?.form.has('client_secret')).toBe(false);
    expect(request?.form.has('client_id')).toBe(false);
    expect(request?.form.get('grant_type')).toBe('authorization_code');
    expect(request?.form.get('redirect_uri')).toBe(REDIRECT_URI);
  });

  it('accepts an ES256 signature when the issuer advertises it', async () => {
    const h = harness();
    h.issuer.rotateSigningKey('ES256');

    expect(await signIn(h)).toMatchObject({ ok: true, value: { subject: 'mock-subject' } });
  });

  it('works for an issuer that lives under a path', async () => {
    const result = await signIn(harness({ issuer: 'https://id.together.example/realms/main' }));

    expect(result).toMatchObject({ ok: true, value: { issuer: 'https://id.together.example/realms/main' } });
  });
});

describe('SEC-01 — the discovery document must name the pinned issuer byte for byte', () => {
  it.each([
    ['another issuer', 'https://evil.example'],
    ['a trailing slash', `${ISSUER}/`],
    ['another case', 'https://ID.together.example'],
    ['an explicit default port', 'https://id.together.example:443'],
    ['a path', `${ISSUER}/tenant`],
  ])('refuses %s', async (_label, discoveryIssuer) => {
    const h = harness({}, { discoveryIssuer });

    expect(await h.upstream.begin()).toMatchObject({ ok: false, error: { code: 'sign_in_unavailable' } });
    expect(h.issuer.requests.authorization).toBe(0);
  });

  it('names the mismatch when only the spelling differs', async () => {
    const h = harness({}, { discoveryIssuer: `${ISSUER}/` });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'issuer_mismatch'));
  });
});

describe('SEC-02 — every endpoint is HTTPS, on the issuer origin and never redirected', () => {
  it.each([
    ['authorization_endpoint', 'https://evil.example/authorize'],
    ['token_endpoint', 'https://evil.example/token'],
    ['jwks_uri', 'https://evil.example/jwks'],
    ['userinfo_endpoint', 'https://evil.example/userinfo'],
    ['end_session_endpoint', 'https://id.together.example.evil.example/logout'],
    ['token_endpoint', 'http://id.together.example/token'],
    ['jwks_uri', 'https://id.together.example:8443/jwks'],
  ])('refuses a discovery document whose %s is %s', async (name, value) => {
    const h = harness({}, { endpointOverrides: { [name]: value } });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'endpoint_off_origin'));
  });

  it.each([['token_endpoint'], ['jwks_uri'], ['authorization_endpoint']])(
    'refuses a discovery document with an unusable %s',
    async (name) => {
      const h = harness({}, { endpointOverrides: { [name]: 'not a url' } });

      expect(await h.upstream.begin()).toMatchObject({ ok: false, error: { code: 'sign_in_unavailable' } });
    },
  );

  it('refuses a plain-http issuer outright on a deployed instance, before any request', async () => {
    const h = harness({ issuer: 'http://id.together.example' });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'oauth_http_request_forbidden'));
    expect(h.issuer.requests.discovery).toBe(0);
  });

  it('allows a plain-http issuer only where the instance is not deployed', async () => {
    const result = await signIn(harness({ issuer: 'http://127.0.0.1:49152', insecureIssuerAllowed: true }));

    expect(result).toMatchObject({ ok: true, value: { issuer: 'http://127.0.0.1:49152' } });
  });

  it('does not follow a redirect on discovery', async () => {
    const h = harness({}, { discoveryRedirect: 'https://evil.example/.well-known/openid-configuration' });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'redirect_refused'));
    expect(h.issuer.requests.discovery).toBe(1);
  });

  it('does not follow a same-origin redirect on discovery either', async () => {
    const h = harness({}, { discoveryRedirect: `${ISSUER}/elsewhere` });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'redirect_refused'));
  });

  it('does not follow a redirect on the token endpoint', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);
    h.issuer.faults = { tokenRedirect: 'https://evil.example/token' };

    expect(await h.upstream.complete(callback.searchParams, started.value.transaction)).toEqual(
      refusal('sign_in_unavailable', 'redirect_refused'),
    );
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });

  it('does not follow a redirect on the key set', async () => {
    expect(await signInWith({ jwksRedirect: 'https://evil.example/jwks' })).toEqual(
      refusal('sign_in_unavailable', 'redirect_refused'),
    );
  });

  it('refuses a response larger than the size limit', async () => {
    const h = harness({}, { discoveryPaddingBytes: UPSTREAM_OIDC_POLICY.responseLimitBytes });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'response_too_large'));
  });

  it('gives up on an issuer that does not answer in time', async () => {
    const h = harness({ requestTimeoutMs: 20 }, { delayMs: 2_000 });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'oauth_timeout'));
  });

  it('pins a five second timeout and a bounded response', () => {
    expect(UPSTREAM_OIDC_POLICY.requestTimeoutSeconds).toBe(5);
    expect(UPSTREAM_OIDC_POLICY.responseLimitBytes).toBe(256 * 1024);
  });
});

describe('SEC-03 — only the code flow is accepted', () => {
  it('refuses a callback that carries an id_token', async () => {
    const h = harness({}, { idTokenInCallback: true });

    expect(await signIn(h)).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });

  it('refuses a callback without a code', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');

    const result = await h.upstream.complete(
      new URLSearchParams({ state: started.value.transaction.state, iss: ISSUER }),
      started.value.transaction,
    );

    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('refuses an error response from the issuer without echoing it', async () => {
    const result = await signInWith({ authorizationError: 'access_denied<script>' });

    expect(result).toEqual(refusal('unauthorized', 'authorization_error'));
  });

  it('refuses a callback with a repeated parameter', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);
    callback.searchParams.append('code', 'second-code');

    expect(await h.upstream.complete(callback.searchParams, started.value.transaction)).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });
});

describe('SEC-04 — PKCE S256 always', () => {
  it.each([[['plain']], [[]]])('refuses an issuer that advertises %j as its challenge methods', async (methods) => {
    const h = harness({}, { codeChallengeMethods: methods });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'pkce_s256_unsupported'));
  });

  it('sends the verifier that matches the challenge', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);
    await h.upstream.complete(callback.searchParams, started.value.transaction);

    expect(h.issuer.tokenRequests[0]?.form.get('code_verifier')).toBe(started.value.transaction.codeVerifier);
  });

  it('fails when the verifier does not match the challenge', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    const other = await h.upstream.begin();
    if (!started.ok || !other.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);

    const result = await h.upstream.complete(callback.searchParams, {
      ...started.value.transaction,
      codeVerifier: other.value.transaction.codeVerifier,
    });

    expect(result).toEqual(refusal('unauthorized', 'token_invalid_grant'));
  });
});

describe('SEC-05 — the callback must carry the state of this attempt', () => {
  it('refuses a callback whose state belongs to another attempt', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    const other = await h.upstream.begin();
    if (!started.ok || !other.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(other.value.authorizationUrl);

    expect(await h.upstream.complete(callback.searchParams, started.value.transaction)).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });

  it('refuses a callback without a state', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);
    callback.searchParams.delete('state');

    expect(await h.upstream.complete(callback.searchParams, started.value.transaction)).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });

  it('cannot redeem the same code twice', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);
    await h.upstream.complete(callback.searchParams, started.value.transaction);

    expect(await h.upstream.complete(callback.searchParams, started.value.transaction)).toEqual(
      refusal('unauthorized', 'token_invalid_grant'),
    );
  });
});

describe('SEC-06 — the RFC 9207 issuer parameter', () => {
  it('refuses a callback that names another issuer', async () => {
    const h = harness({}, { issParameter: 'https://evil.example' });

    expect(await signIn(h)).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });

  it('refuses a callback without the parameter when the issuer advertises it', async () => {
    const h = harness({}, { issParameter: null });

    expect(await signIn(h)).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });

  it('refuses another issuer even when the parameter is not advertised', async () => {
    const h = harness({}, { issParameterUnsupported: true, issParameter: 'https://evil.example' });

    expect(await signIn(h)).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(h.issuer.tokenRequests).toHaveLength(0);
  });

  it('accepts a callback without the parameter when the issuer does not advertise it', async () => {
    const result = await signInWith({ issParameterUnsupported: true, issParameter: null });

    expect(result).toMatchObject({ ok: true, value: { subject: 'mock-subject' } });
  });
});

describe('SEC-07 — the client always authenticates with its secret', () => {
  it.each([[['none']], [['private_key_jwt']], [[]]])(
    'refuses an issuer that offers only %j',
    async (tokenAuthMethods) => {
      const h = harness({}, { tokenAuthMethods });

      expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'client_authentication_unsupported'));
      expect(h.issuer.requests.authorization).toBe(0);
    },
  );

  it('falls back to client_secret_post only when basic is not offered', async () => {
    const h = harness({}, { tokenAuthMethods: ['client_secret_post'] });

    expect(await signIn(h)).toMatchObject({ ok: true });
    expect(h.issuer.tokenRequests[0]?.authorization).toBeNull();
    expect(h.issuer.tokenRequests[0]?.form.get('client_secret')).toBe(CLIENT_SECRET);
  });

  it('prefers basic when both are offered', async () => {
    const h = harness({}, { tokenAuthMethods: ['none', 'client_secret_post', 'client_secret_basic'] });

    expect(await signIn(h)).toMatchObject({ ok: true });
    expect(h.issuer.tokenRequests[0]?.authorization).toMatch(/^Basic /);
    expect(h.issuer.tokenRequests[0]?.form.has('client_secret')).toBe(false);
  });
});

describe('SEC-08 — the ID token signature', () => {
  it('refuses an unsigned token', async () => {
    expect(await signInWith({ idTokenAlg: 'none' })).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('refuses a token signed with the client secret', async () => {
    expect(await signInWith({ idTokenAlg: 'HS256' })).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('refuses a token signed with the client secret even when the issuer advertises HS256', async () => {
    const result = await signInWith({ idTokenAlg: 'HS256', signingAlgs: ['RS256', 'HS256'] });

    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('refuses a token signed by a key outside the key set', async () => {
    const h = harness({}, { signWithUnpublishedKey: true });

    expect(await signIn(h)).toEqual(refusal('unauthorized', 'oauth_key_selection_failed'));
    expect(h.issuer.requests.jwks).toBe(1);
  });

  it('refuses a forged signature that borrows a published key id', async () => {
    const h = harness({}, { signWithUnpublishedKey: true, idTokenKid: 'mock-1' });

    expect(await signIn(h)).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(h.issuer.requests.jwks).toBe(1);
  });

  it('refuses an algorithm the issuer does not advertise', async () => {
    expect(await signInWith({ signingAlgs: ['ES256'] })).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it.each([[['HS256']], [['none']], [['RS384', 'ES512']], [[]]])(
    'refuses an issuer whose advertised algorithms %j miss the allow-list',
    async (signingAlgs) => {
      const h = harness({}, { signingAlgs });

      expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'signing_algorithm_unsupported'));
    },
  );

  it('pins the allow-list', () => {
    expect(UPSTREAM_OIDC_POLICY.idTokenAlgorithms).toEqual(['RS256', 'PS256', 'ES256', 'EdDSA']);
  });
});

describe('SEC-09 — the ID token claims', () => {
  it.each([
    ['another issuer', withClaims({ iss: 'https://evil.example' })],
    ['an issuer that differs by a trailing slash', withClaims({ iss: `${ISSUER}/` })],
    ['another audience', withClaims({ aud: 'another-client' })],
    ['an audience list without this client', withClaims({ aud: ['another-client', 'third-client'] })],
    ['several audiences and no authorized party', withClaims({ aud: [CLIENT_ID, 'another-client'] })],
    [
      'several audiences and another authorized party',
      withClaims({ aud: [CLIENT_ID, 'another-client'], azp: 'another-client' }),
    ],
    ['one audience and another authorized party', withClaims({ azp: 'another-client' })],
    ['another nonce', withClaims({ nonce: 'nonce-of-another-attempt' })],
    ['no nonce', withoutClaim('nonce')],
    ['no subject', withoutClaim('sub')],
    ['an empty subject', withClaims({ sub: '' })],
    ['a numeric subject', withClaims({ sub: 42 })],
    ['no expiry', withoutClaim('exp')],
    ['no issue time', withoutClaim('iat')],
  ])('refuses %s', async (_label, claims) => {
    expect(await signInWith({ claims })).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('refuses an expired token', async () => {
    const result = await signInWith({ claims: withClaims({ exp: now() - 61 }) });

    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('refuses a token that is not valid yet', async () => {
    const result = await signInWith({ claims: withClaims({ nbf: now() + 120 }) });

    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('refuses a token issued more than ten minutes ago', async () => {
    const result = await signInWith({ claims: withClaims({ iat: now() - 601, exp: now() + 300 }) });

    expect(result).toEqual(refusal('unauthorized', 'id_token_stale'));
  });

  it('refuses a token issued in the future', async () => {
    const result = await signInWith({ claims: withClaims({ iat: now() + 120, exp: now() + 300 }) });

    expect(result).toEqual(refusal('unauthorized', 'id_token_issued_in_future'));
  });

  it('names the authorized-party mismatch', async () => {
    expect(await signInWith({ claims: withClaims({ azp: 'another-client' }) })).toEqual(
      refusal('unauthorized', 'id_token_azp_mismatch'),
    );
  });

  it('tolerates sixty seconds of clock skew and no more', async () => {
    expect(UPSTREAM_OIDC_POLICY.clockSkewSeconds).toBe(60);
    expect(UPSTREAM_OIDC_POLICY.maxIdTokenAgeSeconds).toBe(600);
    expect(await signInWith({ claims: withClaims({ exp: now() - 30 }) })).toMatchObject({ ok: true });
    expect(await signInWith({ claims: withClaims({ nbf: now() + 30 }) })).toMatchObject({ ok: true });
    expect(await signInWith({ claims: withClaims({ iat: now() + 30 }) })).toMatchObject({ ok: true });
  });

  it('accepts several audiences when this client is the authorized party', async () => {
    const result = await signInWith({ claims: withClaims({ aud: [CLIENT_ID, 'another-client'], azp: CLIENT_ID }) });

    expect(result).toMatchObject({ ok: true, value: { subject: 'mock-subject' } });
  });
});

describe('SEC-10 — key set and discovery caching', () => {
  it('reuses the discovery document and the key set across logins', async () => {
    const h = harness();
    await signIn(h);
    await signIn(h);
    await signIn(h);

    expect(h.issuer.requests.discovery).toBe(1);
    expect(h.issuer.requests.jwks).toBe(1);
  });

  it('refetches the key set once for an unknown key id and not again within the window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    const h = harness();
    expect(await signIn(h)).toMatchObject({ ok: true });
    expect(h.issuer.requests.jwks).toBe(1);

    h.issuer.rotateSigningKey();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await signIn(h)).toEqual(refusal('unauthorized', 'oauth_key_selection_failed'));
    }
    expect(h.issuer.requests.jwks).toBe(1);

    vi.setSystemTime(new Date('2026-12-18T10:01:01Z'));
    expect(await signIn(h)).toMatchObject({ ok: true });
    expect(h.issuer.requests.jwks).toBe(2);
  });

  it('does not let a flood of unknown key ids fan out into key set requests', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    const h = harness();
    await signIn(h);

    for (let attempt = 0; attempt < 10; attempt += 1) {
      h.issuer.faults = { idTokenKid: `unknown-${attempt}` };
      expect(await signIn(h)).toMatchObject({ ok: false });
    }
    expect(h.issuer.requests.jwks).toBe(1);

    vi.setSystemTime(new Date('2026-12-18T10:01:01Z'));
    for (let attempt = 0; attempt < 10; attempt += 1) {
      h.issuer.faults = { idTokenKid: `unknown-again-${attempt}` };
      expect(await signIn(h)).toMatchObject({ ok: false });
    }
    expect(h.issuer.requests.jwks).toBe(2);
  });

  it('keeps the discovery document for one hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    const h = harness();
    await h.upstream.begin();

    vi.setSystemTime(new Date('2026-12-18T10:59:59Z'));
    await h.upstream.begin();
    expect(h.issuer.requests.discovery).toBe(1);

    vi.setSystemTime(new Date('2026-12-18T11:00:00Z'));
    await h.upstream.begin();
    expect(h.issuer.requests.discovery).toBe(2);
    expect(UPSTREAM_OIDC_POLICY.discoveryTtlSeconds).toBe(3600);
  });

  it('shares one discovery request between concurrent logins', async () => {
    const h = harness();
    await Promise.all([h.upstream.begin(), h.upstream.begin(), h.upstream.begin()]);

    expect(h.issuer.requests.discovery).toBe(1);
  });

  it('re-validates the issuer after the document expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-18T10:00:00Z'));
    const h = harness();
    expect(await h.upstream.begin()).toMatchObject({ ok: true });

    h.issuer.faults = { endpointOverrides: { token_endpoint: 'https://evil.example/token' } };
    vi.setSystemTime(new Date('2026-12-18T11:00:01Z'));

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'endpoint_off_origin'));
  });
});

describe('SEC-19 — the issuer is down', () => {
  it('fails a new login without throwing', async () => {
    const h = harness({}, { unreachable: true });

    expect(await h.upstream.begin()).toEqual(refusal('sign_in_unavailable', 'unreachable'));
  });

  it('fails a login whose token exchange cannot reach the issuer', async () => {
    const h = harness();
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);
    h.issuer.faults = { unreachable: true };

    expect(await h.upstream.complete(callback.searchParams, started.value.transaction)).toEqual(
      refusal('sign_in_unavailable', 'unreachable'),
    );
  });

  it('does not cache a failed discovery', async () => {
    const h = harness({}, { unreachable: true });
    expect(await h.upstream.begin()).toMatchObject({ ok: false });

    h.issuer.faults = {};

    expect(await signIn(h)).toMatchObject({ ok: true });
  });
});

describe('SEC-21 — the issuer rejects the client', () => {
  it.each([[false], [true]])('reports invalid_client as its own reason (challenge header: %s)', async (tokenChallenge) => {
    const result = await signInWith({ tokenError: 'invalid_client', tokenChallenge });

    expect(result).toEqual(refusal('sign_in_unavailable', 'invalid_client'));
  });

  it('reports invalid_client when the configured secret is wrong', async () => {
    const result = await signIn(harness({ clientSecret: 'a-secret-the-issuer-does-not-know' }));

    expect(result).toEqual(refusal('sign_in_unavailable', 'invalid_client'));
  });

  it('keeps other token errors apart and never echoes an unsafe error code', async () => {
    expect(await signInWith({ tokenError: 'invalid_grant' })).toEqual(refusal('unauthorized', 'token_invalid_grant'));
    expect(await signInWith({ tokenError: 'boom <script>alert(1)</script>' })).toEqual(
      refusal('unauthorized', 'token_error'),
    );
  });
});

describe('SEC-24 — a refusal carries a reason and no protocol secret', () => {
  const failures: [string, MockIssuerFaults][] = [
    ['a wrong issuer parameter', { issParameter: 'https://evil.example' }],
    ['a forged signature', { signWithUnpublishedKey: true, idTokenKid: 'mock-1' }],
    ['a wrong nonce', { claims: withClaims({ nonce: 'nonce-of-another-attempt' }) }],
    ['a stale token', { claims: withClaims({ iat: now() - 601, exp: now() + 300 }) }],
    ['a rejected client', { tokenError: 'invalid_client' }],
    ['a rejected grant', { tokenError: 'invalid_grant' }],
    ['an authorization error', { authorizationError: 'access_denied' }],
  ];

  it.each(failures)('after %s', async (_label, faults) => {
    const h = harness({}, faults);
    const started = await h.upstream.begin();
    if (!started.ok) throw new Error('begin failed');
    const callback = await h.issuer.authorize(started.value.authorizationUrl);
    const result = await h.upstream.complete(callback.searchParams, started.value.transaction);

    expect(result.ok).toBe(false);
    const serialized = JSON.stringify(result);
    const secrets = [
      CLIENT_SECRET,
      started.value.transaction.state,
      started.value.transaction.nonce,
      started.value.transaction.codeVerifier,
      ...h.issuer.issuedCodes,
      ...h.issuer.issuedIdTokens,
      ...h.issuer.issuedAccessTokens,
    ];
    for (const secret of secrets) expect(serialized).not.toContain(secret);
    expect(serialized).toMatch(/"reason":"[a-z0-9_]{1,80}"/);
  });
});
