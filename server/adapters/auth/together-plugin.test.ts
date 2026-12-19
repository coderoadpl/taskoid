import { createHash } from 'node:crypto';

import { memoryAdapter } from 'better-auth/adapters/memory';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createMockOidcIssuer, type MockIssuerFaults } from '../../../scripts/mock-oidc-issuer.js';
import {
  AUTH_POLICY,
  TOGETHER_ONLY_AUTH_PATHS,
  composeAuth,
  createAuthPort,
  isAdditionalTwoFactorPath,
  isTogetherOnlyAuthPath,
  upstreamSessionExpiry,
  type AuthSettings,
} from './create-auth.js';
import {
  TOGETHER_CALLBACK_PATH,
  TOGETHER_PROVIDER_ID,
  TOGETHER_SIGN_IN_PATH,
  TOGETHER_SIGN_IN_POLICY,
  togetherRedirectUri,
  togetherReturnPath,
  type TogetherSignInEvent,
} from './together-plugin.js';
import { createUpstreamOidc } from './upstream-oidc.js';

const APP = 'https://taskoid.example';
const ISSUER = 'https://id.together.example';
const CLIENT_ID = 'taskoid-owner-instance';
const CLIENT_SECRET = 'fixture-client-secret-value';
const OWNER_SUBJECT = 'mock-subject';
const OWNER_ID = 'owner-user-id';
const OWNER_EMAIL = 'owner@taskoid.example';
const PROXY = '10.0.0.1';
const FAILURE = `${APP}${TOGETHER_SIGN_IN_POLICY.failurePath}`;
const SESSION_COOKIE = '__Secure-better-auth.session_token';
const TWO_FACTOR_COOKIE = '__Secure-better-auth.two_factor';
const BINDER_COOKIE = '__Host-taskoid.oidc';
const DAY_MS = 24 * 60 * 60 * 1000;

const sha256 = (value: string): string => createHash('sha256').update(value).digest('base64url');

const userRow = (id: string, email: string, twoFactorEnabled = false) => ({
  id,
  email,
  name: 'Owner',
  emailVerified: true,
  image: null,
  twoFactorEnabled,
  createdAt: new Date(),
  updatedAt: new Date(),
});

const linkRow = (id: string, userId: string, accountId: string, providerId: string = TOGETHER_PROVIDER_ID) => ({
  id,
  userId,
  providerId,
  accountId,
  createdAt: new Date(),
  updatedAt: new Date(),
});

type Tables = Record<'user' | 'account' | 'session' | 'verification' | 'rateLimit' | 'twoFactor' | 'passkey', unknown[]>;

interface HarnessOptions {
  faults?: MockIssuerFaults;
  settings?: Partial<AuthSettings>;
  tables?: Partial<Tables>;
  requiredClaims?: Record<string, string | number | boolean>;
}

const harness = ({ faults = {}, settings = {}, tables = {}, requiredClaims = {} }: HarnessOptions = {}) => {
  const issuer = createMockOidcIssuer({
    issuer: ISSUER,
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: togetherRedirectUri(APP),
  });
  issuer.faults = faults;
  const db: Tables = {
    user: [userRow(OWNER_ID, OWNER_EMAIL)],
    account: [linkRow('owner-link', OWNER_ID, OWNER_SUBJECT)],
    session: [],
    verification: [],
    rateLimit: [],
    twoFactor: [],
    passkey: [],
    ...tables,
  };
  const events: TogetherSignInEvent[] = [];
  const auth = composeAuth(memoryAdapter(db), {
    secret: 'test-secret-value-that-is-at-least-32-chars',
    baseUrl: APP,
    baseDomain: 'taskoid.example',
    trustedOrigins: [APP],
    secureCookies: true,
    rateLimitEnabled: false,
    trustedProxies: [PROXY],
    email: { sendMail: async () => {} },
    sessionCookieScope: 'host',
    together: {
      upstream: createUpstreamOidc({
        issuer: ISSUER,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        redirectUri: togetherRedirectUri(APP),
        insecureIssuerAllowed: false,
        fetch: issuer.fetch,
      }),
      owner: { issuer: ISSUER, subject: OWNER_SUBJECT, userId: OWNER_ID, requiredClaims },
      report: (event) => {
        events.push(event);
      },
    },
    ...settings,
  });
  return { issuer, db, events, auth };
};

type Harness = ReturnType<typeof harness>;

const setCookies = (response: Response): Map<string, string> =>
  new Map(
    response.headers.getSetCookie().map((line) => {
      const separator = line.indexOf('=');
      return [line.slice(0, separator), line] as const;
    }),
  );

const cookieValue = (line: string | undefined): string => {
  if (line === undefined) return '';
  const [pair = ''] = line.split(';');
  return pair.slice(pair.indexOf('=') + 1);
};

const cookieHeader = (cookies: Map<string, string>): string =>
  [...cookies.entries()].map(([name, line]) => `${name}=${cookieValue(line)}`).join('; ');

const startSchema = z.object({ url: z.string() });

const start = (h: Harness, body: unknown = { callbackURL: '/app' }) =>
  h.auth.handler(
    new Request(`${APP}/api/auth${TOGETHER_SIGN_IN_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': '203.0.113.7' },
      body: JSON.stringify(body),
    }),
  );

const callback = (h: Harness, url: URL | string, cookie: string, method = 'GET') =>
  h.auth.handler(
    new Request(url, { method, headers: { cookie, origin: APP, 'x-forwarded-for': '203.0.113.7' } }),
  );

const begin = async (h: Harness, body?: unknown) => {
  const response = await start(h, body);
  const cookies = setCookies(response);
  const { url } = startSchema.parse(await response.json());
  return { response, cookies, authorizationUrl: url, callbackUrl: await h.issuer.authorize(url) };
};

const signIn = async (h: Harness, body?: unknown) => {
  const started = await begin(h, body);
  const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));
  return { started, response, cookies: setCookies(response) };
};

const getSession = (h: Harness, cookie: string) =>
  h.auth.handler(new Request(`${APP}/api/auth/get-session`, { headers: { cookie } }));

const sessionCookieOf = (cookies: Map<string, string>): string => {
  const line = cookies.get(SESSION_COOKIE);
  return line === undefined ? '' : `${SESSION_COOKIE}=${cookieValue(line)}`;
};

const sessionRowSchema = z.object({
  id: z.string(),
  token: z.string(),
  userId: z.string(),
  createdAt: z.date(),
  expiresAt: z.date(),
});
const sessionRows = (h: Harness) => z.array(sessionRowSchema).parse(h.db.session);

const transactionRowSchema = z.object({ identifier: z.string(), value: z.string(), expiresAt: z.date() });
const transactionRows = (h: Harness) => z.array(transactionRowSchema).parse(h.db.verification);
const storedTransactionSchema = z.object({
  nonce: z.string(),
  codeVerifier: z.string(),
  returnPath: z.string(),
  binderHash: z.string(),
});
const storedTransaction = (h: Harness) => {
  const [row] = transactionRows(h);
  if (row === undefined) throw new Error('no stored transaction');
  return storedTransactionSchema.parse(JSON.parse(row.value));
};

const sessionBodySchema = z.object({ session: z.object({ token: z.string() }) }).nullable();
const activeSession = async (h: Harness, cookie: string) => {
  const response = await getSession(h, cookie);
  return sessionBodySchema.parse(await response.json());
};

const expectNoSession = (h: Harness, response: Response) => {
  expect(h.db.session).toEqual([]);
  expect(setCookies(response).has(SESSION_COOKIE)).toBe(false);
};

const expectFailure = (h: Harness, response: Response, reason: string) => {
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(FAILURE);
  expectNoSession(h, response);
  expect(h.events).toEqual([{ event: 'auth.upstream.failed', stage: 'callback', reason }]);
};

const expectDenial = (h: Harness, response: Response, reason: string, subject: string) => {
  expect(response.status).toBe(302);
  expect(response.headers.get('location')).toBe(
    `${APP}${TOGETHER_SIGN_IN_POLICY.denialPath}#subject=${encodeURIComponent(subject)}`,
  );
  expectNoSession(h, response);
  expect(h.events).toEqual([{ event: 'auth.upstream.denied', reason, subjectHash: sha256(subject) }]);
};

const freezeClock = (at = new Date('2027-01-10T12:00:00.000Z')) => {
  vi.useFakeTimers({ toFake: ['Date'], now: at });
  return {
    advance: (milliseconds: number) => {
      vi.setSystemTime(Date.now() + milliseconds);
    },
  };
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('together sign-in — the start request', () => {
  it('answers the authorization URL and binds the browser with a __Host- cookie', async () => {
    const h = harness();
    const { response, cookies, authorizationUrl } = await begin(h);

    expect(response.status).toBe(200);
    expect(new URL(authorizationUrl).origin).toBe(ISSUER);
    expect(new URL(authorizationUrl).searchParams.get('redirect_uri')).toBe(
      `${APP}/api/auth${TOGETHER_CALLBACK_PATH}`,
    );
    expect([...cookies.keys()]).toEqual([BINDER_COOKIE]);
    expect(cookies.get(BINDER_COOKIE)).toMatch(
      /^__Host-taskoid\.oidc=[\w-]{43}; Max-Age=600; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect(h.db.session).toEqual([]);
  });

  it('stores the transaction under the hashed state for ten minutes, with the binder hashed', async () => {
    freezeClock();
    const h = harness();
    const { cookies, authorizationUrl } = await begin(h);
    const state = new URL(authorizationUrl).searchParams.get('state') ?? '';
    const binder = cookieValue(cookies.get(BINDER_COOKIE));
    const [row] = transactionRows(h);

    expect(transactionRows(h)).toHaveLength(1);
    expect(row?.identifier).toBe(`together-oidc:${sha256(state)}`);
    expect(row?.expiresAt.getTime()).toBe(Date.now() + TOGETHER_SIGN_IN_POLICY.transactionTtlSeconds * 1000);
    expect(storedTransaction(h)).toMatchObject({ returnPath: '/app', binderHash: sha256(binder) });
    expect(JSON.stringify(h.db.verification)).not.toContain(state);
    expect(JSON.stringify(h.db.verification)).not.toContain(binder);
  });

  it('takes the redirect URI from the configured base URL, never from the request host', async () => {
    const h = harness();
    const response = await h.auth.handler(
      new Request(`https://attacker.example/api/auth${TOGETHER_SIGN_IN_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP, host: 'attacker.example' },
        body: JSON.stringify({}),
      }),
    );
    const { url } = startSchema.parse(await response.json());

    expect(new URL(url).searchParams.get('redirect_uri')).toBe(togetherRedirectUri(APP));
  });

  it('answers 404 to a GET', async () => {
    const h = harness();
    const response = await h.auth.handler(new Request(`${APP}/api/auth${TOGETHER_SIGN_IN_PATH}`));

    expect(response.status).toBe(404);
    expect(h.db.verification).toEqual([]);
  });

  it.each<[string, MockIssuerFaults, string]>([
    ['an unreachable issuer', { unreachable: true }, 'unreachable'],
    ['an issuer that only offers public clients', { tokenAuthMethods: ['none'] }, 'client_authentication_unsupported'],
    ['an issuer without PKCE S256', { codeChallengeMethods: ['plain'] }, 'pkce_s256_unsupported'],
    ['an issuer naming itself differently', { discoveryIssuer: 'https://evil.example' }, 'oauth_json_attribute_comparison_failed'],
  ])('answers 503 without a transaction for %s', async (_name, faults, reason) => {
    const h = harness({ faults });
    const response = await start(h);

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'SIGN_IN_UNAVAILABLE' });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(h.db.verification).toEqual([]);
    expect(h.events).toEqual([{ event: 'auth.upstream.failed', stage: 'start', reason }]);
  });

  it('answers 503 without a cookie when the transaction cannot be stored', async () => {
    const readOnly: unknown[] = [];
    Object.freeze(readOnly);
    const h = harness({ tables: { verification: readOnly } });
    const response = await start(h);

    expect(response.status).toBe(503);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(h.events).toEqual([{ event: 'auth.upstream.failed', stage: 'start', reason: 'unexpected_error' }]);
  });
});

describe('together sign-in — where the browser lands afterwards', () => {
  it.each([
    ['/app', '/app'],
    ['/app/board?view=week#today', '/app/board?view=week#today'],
    ['/', '/'],
    ['//evil.example', '/app'],
    ['/\\evil.example', '/app'],
    ['/\\/evil.example', '/app'],
    ['https://evil.example/app', '/app'],
    [`${APP}/app`, '/app'],
    ['app', '/app'],
    ['', '/app'],
    ['javascript:alert(1)', '/app'],
    [undefined, '/app'],
    [42, '/app'],
    [null, '/app'],
  ])('reads %j as %s', (candidate, expected) => {
    expect(togetherReturnPath(candidate, APP)).toBe(expected);
  });

  it('keeps a same-origin relative path through the whole flow', async () => {
    const h = harness();
    const { response } = await signIn(h, { callbackURL: '/app/board?view=week' });

    expect(response.headers.get('location')).toBe(`${APP}/app/board?view=week`);
  });

  it('lands on /app when no path was asked for', async () => {
    const h = harness();
    const { response } = await signIn(h, {});

    expect(response.headers.get('location')).toBe(`${APP}/app`);
  });

  it.each(['https://evil.example/app', '//evil.example', '/\\evil.example', 'https://taskoid.example.evil.example/'])(
    'lands on /app for the off-origin %s',
    async (callbackURL) => {
      const h = harness();
      const started = await begin(h, { callbackURL });
      const stored = storedTransaction(h);
      const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

      expect(stored.returnPath).toBe('/app');
      expect(response.headers.get('location')).toBe(`${APP}/app`);
    },
  );

  it('lands on /app for an absolute URL on a trusted origin', async () => {
    const h = harness({ settings: { trustedOrigins: [APP, 'https://tenant.taskoid.example'] } });
    const { response } = await signIn(h, { callbackURL: 'https://tenant.taskoid.example/app/board' });

    expect(response.headers.get('location')).toBe(`${APP}/app`);
  });
});

describe('together sign-in — the callback for the pinned owner', () => {
  it('opens a host-only session and clears the binder', async () => {
    const h = harness();
    const { response, cookies } = await signIn(h);
    const [session] = sessionRows(h);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${APP}/app`);
    expect(cookies.get(SESSION_COOKIE)).toMatch(
      /^__Secure-better-auth\.session_token=[^;]+; Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Lax$/,
    );
    expect(cookies.get(BINDER_COOKIE)).toBe(
      '__Host-taskoid.oidc=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax',
    );
    expect(sessionRows(h)).toHaveLength(1);
    expect(session?.userId).toBe(OWNER_ID);
    expect(h.db.verification).toEqual([]);
    expect(h.events).toEqual([{ event: 'auth.upstream.signed_in', subjectHash: sha256(OWNER_SUBJECT) }]);
    expect(await activeSession(h, sessionCookieOf(cookies))).toMatchObject({ session: { token: session?.token } });
  });

  it('issues a new session on every login and never adopts a presented one', async () => {
    const h = harness();
    const first = await signIn(h);
    const presented = sessionCookieOf(first.cookies);
    const started = await begin(h);
    const second = await callback(h, started.callbackUrl, `${cookieHeader(started.cookies)}; ${presented}`);
    const [one, two] = sessionRows(h);

    expect(sessionRows(h)).toHaveLength(2);
    expect(one?.id).not.toBe(two?.id);
    expect(one?.token).not.toBe(two?.token);
    expect(sessionCookieOf(setCookies(second))).not.toBe(presented);
    expect(sessionCookieOf(setCookies(second))).toContain(two?.token ?? 'missing');
  });

  it('writes no upstream token, code or secret to any table', async () => {
    const h = harness();
    const { started } = await signIn(h);
    const stored = JSON.stringify(h.db);
    const secrets = [
      ...h.issuer.issuedIdTokens,
      ...h.issuer.issuedAccessTokens,
      ...h.issuer.issuedCodes,
      started.callbackUrl.searchParams.get('code') ?? 'missing-code',
      CLIENT_SECRET,
    ];

    expect(h.issuer.issuedIdTokens).toHaveLength(1);
    expect(h.issuer.issuedAccessTokens).toHaveLength(1);
    for (const secret of secrets) expect(stored).not.toContain(secret);
    expect(h.db.account).toEqual([expect.not.objectContaining({ idToken: expect.anything() })]);
    expect(h.db.account).toEqual([expect.not.objectContaining({ accessToken: expect.anything() })]);
    expect(h.db.account).toEqual([expect.not.objectContaining({ refreshToken: expect.anything() })]);
  });

  it('challenges an owner with TOTP and opens no session before it passes', async () => {
    const h = harness({ tables: { user: [userRow(OWNER_ID, OWNER_EMAIL, true)] } });
    const { response, cookies } = await signIn(h);

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${APP}/login?twoFactor=required`);
    expect(h.db.session).toEqual([]);
    expect(cookies.get(SESSION_COOKIE)).toMatch(/^__Secure-better-auth\.session_token=; Max-Age=0;/);
    expect(cookies.has(TWO_FACTOR_COOKIE)).toBe(true);
    expect(await activeSession(h, cookieHeader(cookies))).toBeNull();
  });

  it('refuses when the pinned user row is gone', async () => {
    const h = harness({ tables: { user: [] } });
    const { response } = await signIn(h);

    expectFailure(h, response, 'owner_missing');
  });
});

describe('together sign-in — a callback that is not the answer to our request', () => {
  it('answers 404 to a POST', async () => {
    const h = harness();
    const started = await begin(h);
    const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies), 'POST');

    expect(response.status).toBe(404);
    expectNoSession(h, response);
    expect(transactionRows(h)).toHaveLength(1);
  });

  it('refuses a callback without state', async () => {
    const h = harness();
    const started = await begin(h);
    started.callbackUrl.searchParams.delete('state');
    const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

    expectFailure(h, response, 'state_missing');
  });

  it('refuses a callback that repeats state', async () => {
    const h = harness();
    const started = await begin(h);
    started.callbackUrl.searchParams.append('state', 'second-state');
    const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

    expectFailure(h, response, 'state_missing');
  });

  it('refuses an unknown state', async () => {
    const h = harness();
    const started = await begin(h);
    started.callbackUrl.searchParams.set('state', 'never-issued-state');
    const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

    expectFailure(h, response, 'state_unknown');
  });

  it('refuses a state older than ten minutes', async () => {
    const clock = freezeClock();
    const h = harness();
    const started = await begin(h);
    clock.advance(TOGETHER_SIGN_IN_POLICY.transactionTtlSeconds * 1000 + 1000);
    const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

    expectFailure(h, response, 'state_unknown');
  });

  it('accepts a state just inside ten minutes', async () => {
    const clock = freezeClock();
    const h = harness();
    const response = await start(h);
    const cookies = setCookies(response);
    const { url } = startSchema.parse(await response.json());
    clock.advance(TOGETHER_SIGN_IN_POLICY.transactionTtlSeconds * 1000 - 1000);
    const answer = await callback(h, await h.issuer.authorize(url), cookieHeader(cookies));

    expect(answer.headers.get('location')).toBe(`${APP}/app`);
    expect(sessionRows(h)).toHaveLength(1);
  });

  it('accepts a state once and refuses the replay', async () => {
    const h = harness();
    const { started, response } = await signIn(h);
    const replay = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

    expect(response.headers.get('location')).toBe(`${APP}/app`);
    expect(replay.headers.get('location')).toBe(FAILURE);
    expect(setCookies(replay).has(SESSION_COOKIE)).toBe(false);
    expect(sessionRows(h)).toHaveLength(1);
    expect(h.events.at(-1)).toEqual({ event: 'auth.upstream.failed', stage: 'callback', reason: 'state_unknown' });
  });

  it('refuses a callback without the binder cookie and keeps the transaction for its browser', async () => {
    const h = harness();
    const started = await begin(h);
    const response = await callback(h, started.callbackUrl, '');

    expectFailure(h, response, 'binder_missing');
    expect(transactionRows(h)).toHaveLength(1);
  });

  it('refuses a callback carrying the binder of another browser', async () => {
    const h = harness();
    const victim = await begin(h);
    const attacker = await begin(h);
    const response = await callback(h, victim.callbackUrl, cookieHeader(attacker.cookies));

    expectFailure(h, response, 'binder_mismatch');
  });

  it('refuses a transaction row it cannot read', async () => {
    const h = harness();
    const started = await begin(h);
    const state = started.callbackUrl.searchParams.get('state') ?? '';
    h.db.verification = [
      {
        id: 'tampered',
        identifier: `together-oidc:${sha256(state)}`,
        value: JSON.stringify({ nonce: 'only-a-nonce' }),
        expiresAt: new Date(Date.now() + 60_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

    expectFailure(h, response, 'transaction_malformed');
  });

  it.each<[string, MockIssuerFaults, string]>([
    ['an iss parameter naming another issuer', { issParameter: 'https://evil.example' }, 'oauth_invalid_response'],
    ['an authorization error', { authorizationError: 'access_denied' }, 'authorization_error'],
    ['a token signed outside the published keys', { signWithUnpublishedKey: true }, 'oauth_key_selection_failed'],
    [
      'a forged signature under a published key id',
      { signWithUnpublishedKey: true, idTokenKid: 'mock-1' },
      'oauth_invalid_response',
    ],
    ['an unsigned token', { idTokenAlg: 'none' }, 'oauth_invalid_response'],
    [
      'a token for another audience',
      { claims: (claims) => ({ ...claims, aud: 'another-client' }) },
      'oauth_jwt_claim_comparison_failed',
    ],
    [
      'a token with another nonce',
      { claims: (claims) => ({ ...claims, nonce: 'another-nonce' }) },
      'oauth_jwt_claim_comparison_failed',
    ],
    ['a token endpoint that redirects', { tokenRedirect: 'https://evil.example/token' }, 'redirect_refused'],
    ['a token endpoint refusing the code', { tokenError: 'invalid_grant' }, 'token_invalid_grant'],
  ])('refuses %s', async (_name, faults, reason) => {
    const h = harness();
    const started = await start(h);
    const cookies = setCookies(started);
    const { url } = startSchema.parse(await started.json());
    h.issuer.faults = faults;
    const response = await callback(h, await h.issuer.authorize(url), cookieHeader(cookies));

    expectFailure(h, response, reason);
  });

  it('raises the alertable event when the issuer rejects the client', async () => {
    const h = harness();
    const started = await start(h);
    const cookies = setCookies(started);
    const { url } = startSchema.parse(await started.json());
    h.issuer.faults = { tokenError: 'invalid_client' };
    const response = await callback(h, await h.issuer.authorize(url), cookieHeader(cookies));

    expect(response.headers.get('location')).toBe(FAILURE);
    expectNoSession(h, response);
    expect(h.events).toEqual([
      { event: 'auth.upstream.client_rejected', stage: 'callback', reason: 'invalid_client' },
    ]);
  });

  it('refuses without detail when storage fails mid-callback', async () => {
    const h = harness();
    const started = await begin(h);
    const driverDetail = 'driver-message-carrying-row-values';
    Object.defineProperty(h.db, 'account', {
      get: () => {
        throw new Error(`connection lost near ${driverDetail}`);
      },
    });
    const response = await callback(h, started.callbackUrl, cookieHeader(started.cookies));

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(FAILURE);
    expect(setCookies(response).has(SESSION_COOKIE)).toBe(false);
    expect(h.db.session).toEqual([]);
    expect(h.events).toEqual([{ event: 'auth.upstream.failed', stage: 'callback', reason: 'unexpected_error' }]);
    expect(JSON.stringify(h.events)).not.toContain(driverDetail);
    expect(await response.text()).not.toContain(driverDetail);
  });
});

describe('together sign-in — anyone but the pinned owner', () => {
  const denied = async (options: HarnessOptions, identity: Record<string, unknown> = {}) => {
    const h = harness(options);
    Object.assign(h.issuer.identity, identity);
    const before = structuredClone({ user: h.db.user, account: h.db.account });
    const { response } = await signIn(h);
    return { h, response, before };
  };

  it('denies another subject and creates nothing', async () => {
    const { h, response, before } = await denied({}, { sub: 'someone-else' });

    expectDenial(h, response, 'subject', 'someone-else');
    expect({ user: h.db.user, account: h.db.account }).toEqual(before);
  });

  it('denies another subject asserting the owner e-mail and links nothing', async () => {
    const { h, response, before } = await denied(
      {},
      { sub: 'intruder', email: OWNER_EMAIL, email_verified: true },
    );

    expectDenial(h, response, 'subject', 'intruder');
    expect({ user: h.db.user, account: h.db.account }).toEqual(before);
  });

  it('denies the pinned subject when its link points at another user', async () => {
    const { h, response, before } = await denied({
      tables: {
        user: [userRow(OWNER_ID, OWNER_EMAIL), userRow('other-user', 'other@taskoid.example')],
        account: [linkRow('other-link', 'other-user', OWNER_SUBJECT)],
      },
    });

    expectDenial(h, response, 'link', OWNER_SUBJECT);
    expect({ user: h.db.user, account: h.db.account }).toEqual(before);
  });

  it('denies the pinned subject when no link exists and provisions none', async () => {
    const { h, response } = await denied({ tables: { account: [] } });

    expectDenial(h, response, 'link', OWNER_SUBJECT);
    expect(h.db.account).toEqual([]);
    expect(h.db.user).toHaveLength(1);
  });

  it('denies the pinned subject when it is linked twice', async () => {
    const { h, response } = await denied({
      tables: {
        user: [userRow(OWNER_ID, OWNER_EMAIL), userRow('other-user', 'other@taskoid.example')],
        account: [linkRow('owner-link', OWNER_ID, OWNER_SUBJECT), linkRow('other-link', 'other-user', OWNER_SUBJECT)],
      },
    });

    expectDenial(h, response, 'link', OWNER_SUBJECT);
  });

  it('ignores a link of the same subject under another provider', async () => {
    const { h, response } = await denied({
      tables: { account: [linkRow('google-link', OWNER_ID, OWNER_SUBJECT, 'google')] },
    });

    expectDenial(h, response, 'link', OWNER_SUBJECT);
  });

  it('denies the pinned subject without a required claim', async () => {
    const { h, response } = await denied({ requiredClaims: { role: 'owner' } });

    expectDenial(h, response, 'claim', OWNER_SUBJECT);
  });

  it('denies the pinned subject whose required claim differs', async () => {
    const { h, response } = await denied({ requiredClaims: { role: 'owner' } }, { role: 'member' });

    expectDenial(h, response, 'claim', OWNER_SUBJECT);
  });

  it('admits the pinned subject carrying the required claim', async () => {
    const h = harness({ requiredClaims: { role: 'owner' } });
    Object.assign(h.issuer.identity, { role: 'owner' });
    const { response } = await signIn(h);

    expect(response.headers.get('location')).toBe(`${APP}/app`);
    expect(sessionRows(h)).toHaveLength(1);
  });

  it('keeps a subject with reserved characters inside the fragment', async () => {
    const { response } = await denied({}, { sub: 'a b&c=d#e/f?g' });

    expect(response.headers.get('location')).toBe(
      `${APP}/login?error=sign_in_denied#subject=a%20b%26c%3Dd%23e%2Ff%3Fg`,
    );
  });
});

describe('together sign-in — what reaches logs and the browser', () => {
  it('never carries code, state, nonce, verifier, token, secret or the raw subject', async () => {
    const printed: unknown[][] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
        printed.push(parts);
      });
    }
    const h = harness();
    const sensitive: string[] = [CLIENT_SECRET];
    const answers: string[] = [];
    const run = async (prepare: () => void, corrupt: (url: URL) => void = () => {}) => {
      const response = await start(h);
      const cookies = setCookies(response);
      const { url } = startSchema.parse(await response.json());
      const request = new URL(url).searchParams;
      const { nonce, codeVerifier } = storedTransaction(h);
      prepare();
      const callbackUrl = await h.issuer.authorize(url);
      sensitive.push(
        request.get('state') ?? 'missing-state',
        nonce,
        codeVerifier,
        cookieValue(cookies.get(BINDER_COOKIE)),
        callbackUrl.searchParams.get('code') ?? 'missing-code',
      );
      corrupt(callbackUrl);
      const answer = await callback(h, callbackUrl, cookieHeader(cookies));
      answers.push(
        JSON.stringify([answer.status, answer.headers.get('location'), answer.headers.getSetCookie(), await answer.text()]),
      );
      h.db.verification = [];
    };

    await run(() => {});
    await run(() => {
      h.issuer.faults = { tokenError: 'invalid_client' };
    });
    await run(() => {
      h.issuer.faults = { claims: (claims) => ({ ...claims, nonce: 'another-nonce' }) };
    });
    await run(() => {
      h.issuer.faults = { signWithUnpublishedKey: true };
    });
    await run(
      () => {
        h.issuer.faults = {};
      },
      (url) => {
        url.searchParams.set('state', 'never-issued-state');
      },
    );
    const deniedSubject = 'someone-else-entirely';
    await run(() => {
      h.issuer.faults = {};
      h.issuer.identity.sub = deniedSubject;
    });
    sensitive.push(...h.issuer.issuedIdTokens, ...h.issuer.issuedAccessTokens, ...h.issuer.issuedCodes);

    const reported = JSON.stringify(h.events);
    const logged = JSON.stringify(printed.map((parts) => parts.map(String)));
    const answered = answers.join('\n');
    expect(h.events.map(({ event }) => event)).toEqual([
      'auth.upstream.signed_in',
      'auth.upstream.client_rejected',
      'auth.upstream.failed',
      'auth.upstream.failed',
      'auth.upstream.failed',
      'auth.upstream.denied',
    ]);
    expect(sensitive.length).toBeGreaterThan(30);
    for (const value of sensitive) {
      expect(reported).not.toContain(value);
      expect(logged).not.toContain(value);
      expect(answered).not.toContain(value);
    }
    expect(reported).not.toContain(OWNER_SUBJECT);
    expect(reported).not.toContain(deniedSubject);
    expect(logged).not.toContain(OWNER_SUBJECT);
    expect(logged).not.toContain(deniedSubject);
  });
});

describe('together sign-in — rate limiting', () => {
  const limited = () => harness({ settings: { rateLimitEnabled: true } });

  it('answers 429 to a start beyond the limit', async () => {
    const h = limited();
    const statuses: number[] = [];
    for (let attempt = 0; attempt <= TOGETHER_SIGN_IN_POLICY.rateLimitMax; attempt += 1) {
      statuses.push((await start(h)).status);
    }

    expect(statuses).toEqual([...Array<number>(TOGETHER_SIGN_IN_POLICY.rateLimitMax).fill(200), 429]);
    expect(transactionRows(h)).toHaveLength(TOGETHER_SIGN_IN_POLICY.rateLimitMax);
  });

  it('answers 429 to a callback beyond the limit', async () => {
    const h = limited();
    const url = `${APP}/api/auth${TOGETHER_CALLBACK_PATH}?code=guess&state=guess`;
    const statuses: number[] = [];
    for (let attempt = 0; attempt <= TOGETHER_SIGN_IN_POLICY.rateLimitMax; attempt += 1) {
      statuses.push((await callback(h, url, `${BINDER_COOKIE}=guess`)).status);
    }

    expect(statuses).toEqual([...Array<number>(TOGETHER_SIGN_IN_POLICY.rateLimitMax).fill(302), 429]);
  });

  it('opens the window again after a minute', async () => {
    const clock = freezeClock();
    const h = limited();
    for (let attempt = 0; attempt <= TOGETHER_SIGN_IN_POLICY.rateLimitMax; attempt += 1) await start(h);
    clock.advance(TOGETHER_SIGN_IN_POLICY.rateLimitWindowSeconds * 1000 + 1000);

    expect((await start(h)).status).toBe(200);
  });

  it('counts each client address on its own', async () => {
    const h = limited();
    for (let attempt = 0; attempt <= TOGETHER_SIGN_IN_POLICY.rateLimitMax; attempt += 1) await start(h);
    const other = await h.auth.handler(
      new Request(`${APP}/api/auth${TOGETHER_SIGN_IN_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': '198.51.100.9' },
        body: JSON.stringify({}),
      }),
    );

    expect((await start(h)).status).toBe(429);
    expect(other.status).toBe(200);
  });
});

describe('together sign-in — session lifetime and revocation', () => {
  it('ends a session left idle for seven days', async () => {
    const clock = freezeClock();
    const h = harness();
    const { cookies } = await signIn(h);
    clock.advance(AUTH_POLICY.sessionExpiresInSeconds * 1000 + 1000);

    expect(await activeSession(h, sessionCookieOf(cookies))).toBeNull();
    expect(h.db.session).toEqual([]);
  });

  it('keeps a session alive while it is used inside the idle window', async () => {
    const clock = freezeClock();
    const h = harness();
    const { cookies } = await signIn(h);
    const cookie = sessionCookieOf(cookies);
    clock.advance(AUTH_POLICY.sessionExpiresInSeconds * 1000 - 1000);
    expect(await activeSession(h, cookie)).not.toBeNull();
    clock.advance(AUTH_POLICY.sessionExpiresInSeconds * 1000 - 1000);

    expect(await activeSession(h, cookie)).not.toBeNull();
  });

  it('ends a session used every day thirty days after the upstream login', async () => {
    const clock = freezeClock();
    const h = harness();
    const { cookies } = await signIn(h);
    const cookie = sessionCookieOf(cookies);
    const [created] = sessionRows(h);
    const limit = (created?.createdAt.getTime() ?? 0) + AUTH_POLICY.upstreamSessionMaxAgeSeconds * 1000;

    for (let day = 1; day <= 29; day += 1) {
      clock.advance(DAY_MS);
      expect(await activeSession(h, cookie)).not.toBeNull();
      expect(sessionRows(h)[0]?.expiresAt.getTime()).toBeLessThanOrEqual(limit);
    }
    expect(sessionRows(h)[0]?.expiresAt.getTime()).toBe(limit);
    clock.advance(DAY_MS - 1000);
    expect(await activeSession(h, cookie)).not.toBeNull();
    clock.advance(2000);

    expect(await activeSession(h, cookie)).toBeNull();
    expect(h.db.session).toEqual([]);
  });

  it('holds the API, which reads the session without the HTTP route, to the same thirty days', async () => {
    const clock = freezeClock();
    const h = harness();
    const { cookies } = await signIn(h);
    const port = createAuthPort(h.auth);
    const headers = new Headers({ cookie: sessionCookieOf(cookies) });

    for (let day = 1; day <= 29; day += 1) {
      clock.advance(DAY_MS);
      expect(await port.getAuthenticatedUser(headers)).toMatchObject({ userId: OWNER_ID });
    }
    clock.advance(DAY_MS + 1000);

    expect(await port.getAuthenticatedUser(headers)).toBeNull();
    expect(await port.getAuthenticatedUser(headers, { dryRun: true })).toBeNull();
  });

  it('leaves the lifetime of an instance without the block as it was', async () => {
    const clock = freezeClock();
    const h = harness();
    const { cookies } = await signIn(h);
    const cookie = sessionCookieOf(cookies);
    const dormant = composeAuth(memoryAdapter(h.db), {
      secret: 'test-secret-value-that-is-at-least-32-chars',
      baseUrl: APP,
      baseDomain: 'taskoid.example',
      trustedOrigins: [APP],
      secureCookies: true,
      rateLimitEnabled: false,
      trustedProxies: [],
      email: { sendMail: async () => {} },
    });
    const read = async () =>
      sessionBodySchema.parse(
        await (await dormant.handler(new Request(`${APP}/api/auth/get-session`, { headers: { cookie } }))).json(),
      );

    for (let day = 1; day <= 31; day += 1) {
      clock.advance(DAY_MS);
      expect(await read()).not.toBeNull();
    }
  });

  it.each([
    ['inside the limit', 5, 5],
    ['at the limit', 30, 30],
    ['past the limit', 37, 30],
  ])('caps a requested expiry %s', (_name, requestedDays, expectedDays) => {
    const createdAt = new Date('2027-01-01T00:00:00.000Z');
    const at = (days: number) => new Date(createdAt.getTime() + days * DAY_MS);

    expect(upstreamSessionExpiry(at(requestedDays), createdAt, at(1))).toEqual(at(expectedDays));
  });

  it('expires at once a refresh that cannot name its session', () => {
    const now = new Date('2027-01-02T00:00:00.000Z');

    expect(upstreamSessionExpiry(new Date('2027-01-09T00:00:00.000Z'), undefined, now)).toEqual(now);
  });

  it('keeps existing sessions working and refuses new logins while the issuer is down', async () => {
    const h = harness();
    const { cookies } = await signIn(h);
    const pending = await begin(h);
    h.issuer.faults = { unreachable: true };
    h.events.length = 0;
    const response = await callback(h, pending.callbackUrl, cookieHeader(pending.cookies));

    expect(response.headers.get('location')).toBe(FAILURE);
    expect(h.events).toEqual([{ event: 'auth.upstream.failed', stage: 'callback', reason: 'unreachable' }]);
    expect(sessionRows(h)).toHaveLength(1);
    expect(await activeSession(h, sessionCookieOf(cookies))).not.toBeNull();
  });

  it('ends every session of the owner when they revoke them', async () => {
    const h = harness();
    const first = sessionCookieOf((await signIn(h)).cookies);
    const second = sessionCookieOf((await signIn(h)).cookies);
    const revoked = await h.auth.handler(
      new Request(`${APP}/api/auth/revoke-sessions`, {
        method: 'POST',
        headers: { cookie: first, origin: APP, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );

    expect(revoked.status).toBe(200);
    expect(h.db.session).toEqual([]);
    expect(await activeSession(h, first)).toBeNull();
    expect(await activeSession(h, second)).toBeNull();
  });
});

describe('together-only — every other way in', () => {
  const locked = () => harness({ settings: { signInPolicy: 'together-only' } });
  const request = (h: Harness, method: string, path: string) =>
    h.auth.handler(
      new Request(`${APP}/api/auth${path}`, {
        method,
        headers: { origin: APP, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify({ email: OWNER_EMAIL, password: 'correct-horse-battery' }) } : {}),
      }),
    );

  const mounted = [
    ['POST', '/sign-in/email'],
    ['POST', '/sign-up/email'],
    ['POST', '/sign-in/magic-link'],
    ['GET', '/magic-link/verify?token=any'],
    ['POST', '/sign-in/social'],
    ['GET', '/callback/google?code=any&state=any'],
    ['POST', '/callback/google'],
    ['GET', '/passkey/generate-authenticate-options'],
    ['POST', '/passkey/verify-authentication'],
    ['GET', '/passkey/generate-register-options'],
    ['POST', '/passkey/verify-registration'],
    ['POST', '/passkey/delete-passkey'],
    ['POST', '/request-password-reset'],
    ['GET', '/reset-password/any-token?callbackURL=%2Flogin'],
    ['POST', '/reset-password'],
    ['POST', '/verify-password'],
    ['POST', '/change-password'],
    ['POST', '/change-email'],
    ['GET', '/verify-email?token=any'],
    ['POST', '/send-verification-email'],
    ['POST', '/link-social'],
    ['POST', '/unlink-account'],
    ['GET', '/list-accounts'],
    ['POST', '/delete-user'],
    ['GET', '/delete-user/callback?token=any'],
    ['POST', '/refresh-token'],
    ['POST', '/get-access-token'],
    ['GET', '/account-info'],
  ] as const;
  const unknown = [
    ['POST', '/set-password'],
    ['POST', '/sign-in/together/extra'],
    ['GET', '/together/callback/extra'],
    ['GET', '/two-factor'],
    ['GET', '/'],
  ] as const;

  it.each([...mounted, ...unknown])('answers 404 to %s %s', async (method, path) => {
    const h = locked();
    const response = await request(h, method, path);

    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
    expect(h.db.session).toEqual([]);
    expect(h.db.user).toHaveLength(1);
    expect(h.db.verification).toEqual([]);
  });

  it.each(mounted)('still serves %s %s under the open policy', async (method, path) => {
    const h = harness();
    const response = await request(h, method, path);

    expect(isTogetherOnlyAuthPath(new URL(path, APP).pathname)).toBe(false);
    expect([response.status, await response.text()]).not.toEqual([404, '']);
  });

  it('keeps the upstream sign-in, the session and the second factor reachable', async () => {
    const h = locked();
    const { response, cookies } = await signIn(h);
    const cookie = sessionCookieOf(cookies);
    const signedOut = await h.auth.handler(
      new Request(`${APP}/api/auth/sign-out`, {
        method: 'POST',
        headers: { cookie, origin: APP, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }),
    );

    expect(response.headers.get('location')).toBe(`${APP}/app`);
    expect((await request(h, 'GET', '/ok')).status).toBe(200);
    expect((await request(h, 'GET', '/get-session')).status).toBe(200);
    expect((await request(h, 'POST', '/two-factor/verify-totp')).status).not.toBe(404);
    expect(signedOut.status).toBe(200);
    expect(h.db.session).toEqual([]);
  });

  it('lists exactly the routes it leaves open', () => {
    expect(TOGETHER_ONLY_AUTH_PATHS).toEqual([
      '/ok',
      '/error',
      '/get-session',
      '/sign-out',
      '/list-sessions',
      '/revoke-session',
      '/revoke-sessions',
      '/revoke-other-sessions',
      '/update-user',
      '/sign-in/together',
      '/together/callback',
    ]);
    expect(isTogetherOnlyAuthPath('/two-factor/verify-totp')).toBe(true);
    expect(isTogetherOnlyAuthPath('/two-factor')).toBe(false);
    expect(isTogetherOnlyAuthPath('/sign-in/together/extra')).toBe(false);
    expect(isTogetherOnlyAuthPath('/SIGN-IN/TOGETHER')).toBe(false);
  });

  it('counts the callback among the sign-ins that owe a second factor', () => {
    expect(isAdditionalTwoFactorPath(TOGETHER_CALLBACK_PATH)).toBe(true);
  });

  it('ignores a session token presented as a bearer credential', async () => {
    const bearerSession = async (h: Harness) => {
      const { cookies } = await signIn(h);
      const token = decodeURIComponent(sessionCookieOf(cookies).slice(SESSION_COOKIE.length + 1));
      const response = await h.auth.handler(new Request(`${APP}/api/auth/get-session`, { headers: { authorization: `Bearer ${token}` } }));
      return sessionBodySchema.parse(await response.json());
    };

    expect(await bearerSession(harness())).not.toBeNull();
    expect(await bearerSession(locked())).toBeNull();
  });
});

describe('an instance without the block', () => {
  const dormant = () => {
    const db: Tables = { user: [], account: [], session: [], verification: [], rateLimit: [], twoFactor: [], passkey: [] };
    const auth = composeAuth(memoryAdapter(db), {
      secret: 'test-secret-value-that-is-at-least-32-chars',
      baseUrl: APP,
      baseDomain: 'taskoid.example',
      trustedOrigins: [APP],
      secureCookies: true,
      rateLimitEnabled: false,
      trustedProxies: [],
      email: { sendMail: async () => {} },
    });
    return { db, auth };
  };

  it('mounts neither endpoint', async () => {
    const { auth } = dormant();
    const started = await auth.handler(
      new Request(`${APP}/api/auth${TOGETHER_SIGN_IN_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP },
        body: JSON.stringify({}),
      }),
    );
    const returned = await auth.handler(new Request(`${APP}/api/auth${TOGETHER_CALLBACK_PATH}?code=a&state=b`));

    expect(started.status).toBe(404);
    expect(returned.status).toBe(404);
  });

  it('keeps password sign-up and the base-domain session cookie', async () => {
    const { db, auth } = dormant();
    const response = await auth.handler(
      new Request(`${APP}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP },
        body: JSON.stringify({ email: 'new@taskoid.example', password: 'correct-horse-battery', name: 'New' }),
      }),
    );

    expect(response.status).toBe(200);
    expect(db.user).toHaveLength(1);
    expect(setCookies(response).get(SESSION_COOKIE)).toContain('Domain=.taskoid.example');
  });

  it('scopes the session cookie to the host when asked to', async () => {
    const db: Tables = { user: [], account: [], session: [], verification: [], rateLimit: [], twoFactor: [], passkey: [] };
    const auth = composeAuth(memoryAdapter(db), {
      secret: 'test-secret-value-that-is-at-least-32-chars',
      baseUrl: APP,
      baseDomain: 'taskoid.example',
      trustedOrigins: [APP],
      secureCookies: true,
      rateLimitEnabled: false,
      trustedProxies: [],
      email: { sendMail: async () => {} },
      sessionCookieScope: 'host',
    });
    const response = await auth.handler(
      new Request(`${APP}/api/auth/sign-up/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: APP },
        body: JSON.stringify({ email: 'new@taskoid.example', password: 'correct-horse-battery', name: 'New' }),
      }),
    );

    expect(setCookies(response).get(SESSION_COOKIE)).not.toContain('Domain=');
  });
});
