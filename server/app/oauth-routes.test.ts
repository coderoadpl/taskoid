import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Identity } from '@taskoid/domain';
import { API_PATHS, TENANT_HEADER } from '@taskoid/contract';
import type { AuthenticatedUser } from '#core/index.js';
import type { ApiTokenRecord } from '#core/api-token-port.js';
import type { RateLimiter } from '#core/oauth-port.js';
import { createOAuthFixture, fakeOAuthCrypto, oauthTestActor } from '#core/testing/oauth.js';

import { createApiTokenAuthPort } from './api-token-auth.js';
import { buildApp } from './app.js';
import type { AppDeps } from './composition.js';
import { MCP_PATH } from './mcp-path.js';
import { registerOAuthRoutes } from './oauth-routes.js';
import { baseDeps } from './testing.js';

const VERIFIER = 'v'.repeat(50);
const REDIRECT = 'http://127.0.0.1/callback';
const ORIGIN = 'http://localhost';
const acme = { id: 'tenant-a', slug: 'acme', name: 'Acme <Inc>' };
const sessionUser: AuthenticatedUser = { sessionId: 'session-1', userId: 'user-a', email: 'ada@example.test', name: 'Ada', emailVerified: true };

const tokenUser = (audience: 'api' | 'mcp'): AuthenticatedUser => ({
  userId: 'user-a', email: 'ada@example.test', name: 'Ada', emailVerified: true,
  apiToken: {
    tokenId: `token-${audience}`, tenantId: acme.id, scopes: ['tasks:read'], projectAccess: { mode: 'all_including_future' }, audience,
    actor: { id: '00000000-0000-4000-8000-0000000000c1', tenantId: acme.id, kind: 'human', displayName: 'Ada', userId: 'user-a', agentKind: null, hostLabel: null, color: 'blue', disabledAt: null },
  },
});

const enabled = (overrides: Partial<AppDeps> = {}) => {
  const fixture = createOAuthFixture();
  const deps: AppDeps = {
    ...baseDeps(),
    oauth: fixture.deps.oauth,
    oauthSettings: fixture.settings,
    clock: fixture.deps.clock,
    ids: fixture.deps.ids,
    authPort: {
      getAuthenticatedUser: async (headers) => {
        const authorization = headers.get('authorization');
        if (authorization === 'Bearer session') return sessionUser;
        if (authorization === 'Bearer api-token') return tokenUser('api');
        if (authorization === 'Bearer mcp-token') return tokenUser('mcp');
        return null;
      },
    },
    ...overrides,
  };
  deps.tenants = { ...deps.tenants, findBySlug: async (slug) => (slug === 'acme' ? acme : null), findById: async () => acme };
  deps.tenantAccess = {
    ...deps.tenantAccess,
    findStaffGrant: async () => ({ tenant: acme, staffRole: 'owner' }),
    listTenantsForStaff: async () => [{ tenant: acme, staffRole: 'owner' }],
  };
  return { app: buildApp(deps), fixture, deps };
};

const authorizeQuery = (overrides: Record<string, string> = {}) => new URLSearchParams({
  client_id: 'taskoid-cli', redirect_uri: REDIRECT, response_type: 'code', state: 'st-1',
  code_challenge: fakeOAuthCrypto().s256(VERIFIER), code_challenge_method: 'S256', scope: 'tasks:read', resource: ORIGIN, ...overrides,
});

const consentPost = (params: URLSearchParams, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', authorization: 'Bearer session', ...headers },
  body: params.toString(),
});

const form = (fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(fields).toString(),
});

const approvedCode = async (app: ReturnType<typeof buildApp>, overrides: Record<string, string> = {}) => {
  const params = authorizeQuery(overrides);
  params.set('decision', 'approve');
  params.set('workspace', 'acme');
  const response = await app.request('/oauth/authorize', consentPost(params));
  expect(response.status).toBe(302);
  return new URL(response.headers.get('location') ?? '').searchParams.get('code') ?? '';
};

describe('OAuth routes while dormant', () => {
  it.each([
    ['GET', '/.well-known/oauth-authorization-server'],
    ['GET', '/.well-known/oauth-protected-resource'],
    ['GET', '/.well-known/oauth-protected-resource/mcp'],
    ['GET', '/oauth/authorize'],
    ['POST', '/oauth/token'],
    ['POST', '/oauth/revoke'],
    ['POST', '/oauth/device_authorization'],
    ['GET', '/oauth/device'],
    ['POST', '/oauth/device'],
  ])('answers 404 for %s %s without settings', async (method, path) => {
    const response = await buildApp(baseDeps()).request(path, { method });
    expect(response.status).toBe(404);
  });

  it('stays dormant in Tailscale single-owner mode even with settings', async () => {
    const fixture = createOAuthFixture();
    const deps: AppDeps = {
      ...baseDeps(),
      oauth: fixture.deps.oauth,
      oauthSettings: fixture.settings,
      tailscaleOwner: {
        settings: {
          origin: 'https://service.example-tailnet.ts.net', host: 'service.example-tailnet.ts.net', login: 'fixture@example.test', userId: 'owner',
          workspaceId: '019b0000-0000-7000-8000-000000000022', port: 46317, taggedAgents: new Map(), tailnetSuffix: 'example-tailnet.ts.net', localApiSocket: null,
        },
        reader: { findOwner: async () => null, findAgent: async () => null },
        peers: null,
      },
    };
    const app = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
    registerOAuthRoutes(app, deps);
    for (const path of ['/.well-known/oauth-authorization-server', '/oauth/authorize', '/oauth/device', '/.well-known/oauth-protected-resource/mcp']) {
      expect((await app.request(path)).status).toBe(404);
    }
  });

  it('keeps the plain MCP challenge without resource metadata', async () => {
    const response = await buildApp(baseDeps()).request(MCP_PATH, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="taskoid"');
  });
});

describe('OAuth metadata', () => {
  it('publishes the authorization server and protected resource documents', async () => {
    const { app } = enabled();
    const server = await app.request('/.well-known/oauth-authorization-server');
    expect(server.status).toBe(200);
    expect(server.headers.get('access-control-allow-origin')).toBe('*');
    expect(await server.json()).toMatchObject({ issuer: ORIGIN, code_challenge_methods_supported: ['S256'] });
    expect(await (await app.request('/.well-known/oauth-protected-resource')).json()).toMatchObject({ resource: ORIGIN });
    expect(await (await app.request('/.well-known/oauth-protected-resource/mcp')).json()).toMatchObject({ resource: `${ORIGIN}/mcp` });
    expect((await app.request('/.well-known/oauth-protected-resource/other')).status).toBe(404);
    expect((await app.request('/oauth/unknown')).status).toBe(404);
  });

  it('points an unauthenticated MCP client at the resource metadata (SEC-47)', async () => {
    const { app } = enabled();
    const response = await app.request(MCP_PATH, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(`Bearer realm="taskoid", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`);
  });
});

describe('GET /oauth/authorize', () => {
  it('renders an error page for an unknown client or redirect without redirecting (SEC-44)', async () => {
    const { app } = enabled();
    for (const overrides of [{ client_id: 'nobody' }, { redirect_uri: 'https://evil.example/callback' }]) {
      const response = await app.request(`/oauth/authorize?${authorizeQuery(overrides).toString()}`, { headers: { authorization: 'Bearer session' } });
      expect(response.status).toBe(400);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('content-type')).toContain('text/html');
    }
  });

  it('redirects a request without PKCE S256 back to the client with an error (SEC-40)', async () => {
    const { app } = enabled();
    const response = await app.request(`/oauth/authorize?${authorizeQuery({ code_challenge_method: 'plain' }).toString()}`, { headers: { authorization: 'Bearer session' } });
    expect(response.status).toBe(302);
    const location = new URL(response.headers.get('location') ?? '');
    expect(`${location.origin}${location.pathname}`).toBe(REDIRECT);
    expect(location.searchParams.get('error')).toBe('invalid_request');
  });

  it('sends a visitor without a session to the login page (SEC-49)', async () => {
    const { app } = enabled();
    for (const headers of [{}, { authorization: 'Bearer api-token' }]) {
      const response = await app.request(`/oauth/authorize?${authorizeQuery().toString()}`, { headers });
      expect(response.status).toBe(302);
      const location = response.headers.get('location') ?? '';
      expect(location.startsWith('/login?returnTo=')).toBe(true);
      expect(decodeURIComponent(location)).toContain('/oauth/authorize?client_id=taskoid-cli');
    }
  });

  it('renders an escaped, unframeable consent page with the workspaces (SEC-48)', async () => {
    const { app } = enabled();
    const response = await app.request(`/oauth/authorize?${authorizeQuery({ state: '"><script>alert(1)</script>' }).toString()}`, {
      headers: { authorization: 'Bearer session' },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await response.text();
    expect(html).not.toContain('<script>');
    expect(html).toContain('&quot;&gt;&lt;script&gt;');
    expect(html).toContain('<option value="acme">Acme &lt;Inc&gt;</option>');
    expect(html).toContain('<code>tasks:read</code>');
  });

  it('refuses consent when the user has no workspace', async () => {
    const { app, deps } = enabled();
    deps.tenantAccess.listTenantsForStaff = async () => [];
    const response = await app.request(`/oauth/authorize?${authorizeQuery().toString()}`, { headers: { authorization: 'Bearer session' } });
    expect(response.status).toBe(403);
  });
});

describe('POST /oauth/authorize', () => {
  it.each([
    [{ origin: 'https://evil.example' }],
    [{ origin: '' }],
    [{ 'sec-fetch-site': 'cross-site' }],
  ])('refuses a cross-origin submission %o (SEC-48)', async (headers) => {
    const { app, fixture } = enabled();
    const params = authorizeQuery();
    params.set('decision', 'approve');
    params.set('workspace', 'acme');
    const response = await app.request('/oauth/authorize', consentPost(params, headers));
    expect(response.status).toBe(403);
    expect(fixture.grants.size).toBe(0);
  });

  it('requires a form body, a session and a decision', async () => {
    const { app } = enabled();
    const json = await app.request('/oauth/authorize', { ...consentPost(authorizeQuery()), headers: { origin: ORIGIN, 'content-type': 'application/json' } });
    expect(json.status).toBe(400);
    const anonymous = await app.request('/oauth/authorize', consentPost(authorizeQuery(), { authorization: '' }));
    expect(anonymous.headers.get('location')?.startsWith('/login?returnTo=')).toBe(true);
    const undecided = await app.request('/oauth/authorize', consentPost(authorizeQuery()));
    expect(undecided.status).toBe(400);
    const bad = await app.request('/oauth/authorize', consentPost(authorizeQuery({ client_id: 'nobody' })));
    expect(bad.status).toBe(400);
    const noPkce = await app.request('/oauth/authorize', consentPost(authorizeQuery({ code_challenge_method: 'plain' })));
    expect(noPkce.status).toBe(302);
  });

  it('redirects a denial with access_denied', async () => {
    const { app, fixture } = enabled();
    const params = authorizeQuery();
    params.set('decision', 'deny');
    const response = await app.request('/oauth/authorize', consentPost(params));
    expect(new URL(response.headers.get('location') ?? '').searchParams.get('error')).toBe('access_denied');
    expect(fixture.grants.size).toBe(0);
  });

  it('refuses approval without a usable workspace', async () => {
    const { app } = enabled();
    const params = authorizeQuery();
    params.set('decision', 'approve');
    const missing = await app.request('/oauth/authorize', consentPost(params));
    expect(missing.status).toBe(400);
    params.set('workspace', 'nowhere');
    const unknown = await app.request('/oauth/authorize', consentPost(params));
    expect(unknown.status).toBe(403);
  });

  it('issues a code that the token endpoint exchanges once (SEC-41)', async () => {
    const { app } = enabled();
    const code = await approvedCode(app);
    const exchange = { grant_type: 'authorization_code', client_id: 'taskoid-cli', code, code_verifier: VERIFIER, redirect_uri: REDIRECT };
    const first = await app.request('/oauth/token', form(exchange));
    expect(first.status).toBe(200);
    expect(first.headers.get('cache-control')).toBe('no-store');
    const body: unknown = await first.json();
    expect(body).toMatchObject({ token_type: 'Bearer', scope: 'tasks:read' });
    const replay = await app.request('/oauth/token', form(exchange));
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: 'invalid_grant' });
  });
});

describe('POST /oauth/token and /oauth/revoke', () => {
  it('answers OAuth errors with the right status', async () => {
    const { app } = enabled();
    const json = await app.request('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(json.status).toBe(400);
    const confidential = await app.request('/oauth/token', form({ grant_type: 'authorization_code', client_id: 'taskoid-cli' }, { authorization: 'Basic eDp5' }));
    expect(confidential.status).toBe(401);
    expect(await confidential.json()).toMatchObject({ error: 'invalid_client' });
    const wrongVerifier = await app.request('/oauth/token', form({
      grant_type: 'authorization_code', client_id: 'taskoid-cli', code: await approvedCode(app), code_verifier: 'w'.repeat(50), redirect_uri: REDIRECT,
    }));
    expect(await wrongVerifier.json()).toMatchObject({ error: 'invalid_grant' });
    const large = await app.request('/oauth/token', form({ grant_type: 'x'.repeat(20_000) }));
    expect(large.status).toBe(400);
  });

  it('revokes a refresh token and reports form errors', async () => {
    const { app } = enabled();
    const code = await approvedCode(app);
    const tokens = await app.request('/oauth/token', form({ grant_type: 'authorization_code', client_id: 'taskoid-cli', code, code_verifier: VERIFIER, redirect_uri: REDIRECT }));
    const body: unknown = await tokens.json();
    const refreshToken = typeof body === 'object' && body !== null && 'refresh_token' in body && typeof body.refresh_token === 'string' ? body.refresh_token : '';
    const revoked = await app.request('/oauth/revoke', form({ client_id: 'taskoid-cli', token: refreshToken }));
    expect(revoked.status).toBe(200);
    const refreshed = await app.request('/oauth/token', form({ grant_type: 'refresh_token', client_id: 'taskoid-cli', refresh_token: refreshToken }));
    expect(refreshed.status).toBe(400);
    expect((await app.request('/oauth/revoke', { method: 'POST', body: 'token=x' })).status).toBe(400);
    expect((await app.request('/oauth/revoke', form({ client_id: 'taskoid-cli' }))).status).toBe(400);
  });
});

describe('OAuth audience', () => {
  it('refuses an MCP-audience token on the REST API (SEC-42)', async () => {
    const { app } = enabled();
    const mcp = await app.request(API_PATHS.me, { headers: { authorization: 'Bearer mcp-token', [TENANT_HEADER]: 'acme' } });
    expect(mcp.status).toBe(401);
    const api = await app.request(API_PATHS.me, { headers: { authorization: 'Bearer api-token', [TENANT_HEADER]: 'acme' } });
    expect(api.status).not.toBe(401);
  });

  it('refuses an API-audience token on the MCP endpoint and accepts an MCP one (SEC-42)', async () => {
    const { app } = enabled();
    const call = (authorization: string) => app.request(MCP_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization, [TENANT_HEADER]: 'acme' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } }),
    });
    expect((await call('Bearer api-token')).status).toBe(401);
    expect((await call('Bearer mcp-token')).status).not.toBe(401);
  });
});

const jsonBody = async (response: Response): Promise<Record<string, unknown>> => {
  const body: unknown = await response.json();
  return typeof body === 'object' && body !== null ? Object.fromEntries(Object.entries(body)) : {};
};
const text = (value: unknown): string => (typeof value === 'string' ? value : '');

const deviceApp = (overrides: Partial<AppDeps> = {}) => {
  const issued: ApiTokenRecord[] = [];
  const setup = enabled({
    apiTokenSettings: {
      maxDays: 180,
      crypto: { env: 'self', currentPepperVersion: 1, newSelector: () => 'a'.repeat(24), newSecret: () => 'b'.repeat(43), digest: () => 'c'.repeat(64), equals: (left, right) => left === right },
    },
    ...overrides,
  });
  const { deps, fixture } = setup;
  deps.workspaces = { ...deps.workspaces, findActor: async () => oauthTestActor };
  deps.apiTokens = {
    ...deps.apiTokens,
    selfIssue: async (request) => {
      const grant = fixture.grants.get(request.grantId);
      if (grant === undefined || grant.revokedAt !== null) throw new Error('Unexpected replay');
      fixture.grants.set(grant.id, { ...grant, revokedAt: request.token.createdAt });
      const { token } = request;
      const record: ApiTokenRecord = {
        id: token.id, tenantId: token.tenantId, userId: token.userId, actorId: token.actor.actorId, name: token.name, kind: token.kind, env: token.env,
        selector: token.selector, secretDigest: token.secretDigest, pepperVersion: token.pepperVersion, scopes: token.scopes, projectAccess: token.projectAccess,
        agent: null, createdAt: token.createdAt, expiresAt: token.expiresAt, lastUsedAt: null, revokedAt: null, rotatedFromId: null,
      };
      issued.push(record);
      return { ok: true, value: record };
    },
  };
  deps.authPort = createApiTokenAuthPort(deps.authPort, deps);
  return { ...setup, app: buildApp(deps), issued };
};

const startDevice = async (app: ReturnType<typeof buildApp>, scope = 'tasks:read pat:issue') => {
  const response = await app.request('/oauth/device_authorization', form({ client_id: 'taskoid-cli', scope, resource: ORIGIN }));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return jsonBody(response);
};

const devicePoll = (app: ReturnType<typeof buildApp>, deviceCode: string) =>
  app.request('/oauth/token', form({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', client_id: 'taskoid-cli', device_code: deviceCode }));

const deviceDecision = (app: ReturnType<typeof buildApp>, userCode: string, decision: string, headers: Record<string, string> = {}) =>
  app.request('/oauth/device', consentPost(new URLSearchParams({ user_code: userCode, decision, workspace: 'acme' }), headers));

describe('OAuth device authorization (SEC-45)', () => {
  it('issues device and user codes only to the CLI client', async () => {
    const { app } = deviceApp();
    const started = await startDevice(app);
    expect(started).toMatchObject({ verification_uri: `${ORIGIN}/oauth/device`, expires_in: 600, interval: 5 });
    expect(text(started.device_code)).toMatch(/^tkdc_[0-9a-f]{24}_[A-Za-z0-9_-]{43}$/);
    expect(text(started.verification_uri_complete)).toBe(`${ORIGIN}/oauth/device?user_code=${text(started.user_code)}`);
    const other = await app.request('/oauth/device_authorization', form({ client_id: 'other-app', scope: 'tasks:read', resource: ORIGIN }));
    expect(other.status).toBe(400);
    expect(await jsonBody(other)).toMatchObject({ error: 'unauthorized_client' });
    const unknown = await app.request('/oauth/device_authorization', form({ client_id: 'nobody', scope: 'tasks:read', resource: ORIGIN }));
    expect(await jsonBody(unknown)).toMatchObject({ error: 'invalid_client' });
    expect((await app.request('/oauth/device_authorization', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })).status).toBe(400);
  });

  it('renders the verification page only to a signed-in user, unframeable and uncached', async () => {
    const { app } = deviceApp();
    const started = await startDevice(app);
    const anonymous = await app.request(`/oauth/device?user_code=${text(started.user_code)}`);
    expect(anonymous.status).toBe(302);
    expect(anonymous.headers.get('location')).toContain('/login');
    const prompt = await app.request('/oauth/device', { headers: { authorization: 'Bearer session' } });
    expect(prompt.status).toBe(200);
    expect(await prompt.text()).toContain('name="user_code"');
    const consent = await app.request(`/oauth/device?user_code=${text(started.user_code).toLowerCase().replace('-', '')}`, { headers: { authorization: 'Bearer session' } });
    expect(consent.status).toBe(200);
    expect(consent.headers.get('cache-control')).toBe('no-store');
    expect(consent.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(await consent.text()).toContain(text(started.user_code));
    const unknown = await app.request('/oauth/device?user_code=BBBB-BBBB', { headers: { authorization: 'Bearer session' } });
    expect(unknown.status).toBe(400);
  });

  it('refuses a cross-site decision and lets the user deny the device', async () => {
    const { app } = deviceApp();
    const started = await startDevice(app);
    expect((await deviceDecision(app, text(started.user_code), 'approve', { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await deviceDecision(app, text(started.user_code), 'approve', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await deviceDecision(app, text(started.user_code), 'maybe')).status).toBe(400);
    expect(await jsonBody(await devicePoll(app, text(started.device_code)))).toMatchObject({ error: 'authorization_pending' });
    expect((await deviceDecision(app, text(started.user_code), 'deny')).status).toBe(200);
    expect(await jsonBody(await devicePoll(app, text(started.device_code)))).toMatchObject({ error: 'access_denied' });
    expect((await deviceDecision(app, text(started.user_code), 'approve')).status).toBe(400);
  });

  it('exchanges an approved device code once', async () => {
    const { app } = deviceApp();
    const started = await startDevice(app, 'tasks:read');
    const approved = await deviceDecision(app, text(started.user_code), 'approve');
    expect(approved.status).toBe(200);
    const tokens = await devicePoll(app, text(started.device_code));
    expect(tokens.status).toBe(200);
    expect(await jsonBody(tokens)).toMatchObject({ token_type: 'Bearer', scope: 'tasks:read' });
    expect(await jsonBody(await devicePoll(app, text(started.device_code)))).toMatchObject({ error: 'invalid_grant' });
  });

  it('throttles the token, device and verification endpoints with Retry-After', async () => {
    const keys: string[] = [];
    const oauthRateLimiter: RateLimiter = {
      hit: async (key) => {
        keys.push(key);
        return { allowed: false, retryAfterSeconds: 42 };
      },
    };
    const { app } = deviceApp({ oauthRateLimiter });
    const forwarded = { 'x-forwarded-for': '203.0.113.9' };
    const token = await app.request('/oauth/token', form({ grant_type: 'refresh_token', client_id: 'taskoid-cli' }, forwarded));
    expect(token.status).toBe(429);
    expect(token.headers.get('retry-after')).toBe('42');
    expect(await jsonBody(token)).toMatchObject({ error: 'slow_down' });
    expect((await app.request('/oauth/device_authorization', form({ client_id: 'taskoid-cli' }, forwarded))).status).toBe(429);
    const verification = await app.request('/oauth/device?user_code=BBBB-BBBB', { headers: { authorization: 'Bearer session', ...forwarded } });
    expect(verification.status).toBe(429);
    expect((await deviceDecision(app, 'BBBB-BBBB', 'approve', forwarded)).status).toBe(429);
    expect(keys).toEqual([
      'oauth:token:203.0.113.9:taskoid-cli', 'oauth:device_authorization:203.0.113.9:taskoid-cli', 'oauth:device:203.0.113.9', 'oauth:device:203.0.113.9',
    ]);
  });
});

describe('API bearer challenge', () => {
  it('points an unauthenticated API client at the API resource metadata', async () => {
    const { app } = enabled();
    const response = await app.request(API_PATHS.me, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(`Bearer realm="taskoid", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`);
    const allowed = await app.request(API_PATHS.me, { headers: { authorization: 'Bearer api-token', [TENANT_HEADER]: 'acme' } });
    expect(allowed.headers.get('www-authenticate')).toBeNull();
  });

  it('stays silent while the authorization server is off', async () => {
    const response = await buildApp(baseDeps()).request(API_PATHS.me, { headers: { [TENANT_HEADER]: 'acme' } });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBeNull();
  });
});

describe('POST /api/v1/tokens/self-issue (SEC-46)', () => {
  const patIssueToken = async (app: ReturnType<typeof buildApp>) => {
    const started = await startDevice(app);
    expect((await deviceDecision(app, text(started.user_code), 'approve')).status).toBe(200);
    const tokens = await jsonBody(await devicePoll(app, text(started.device_code)));
    expect(tokens.refresh_token).toBeUndefined();
    return text(tokens.access_token);
  };
  const call = (app: ReturnType<typeof buildApp>, method: string, path: string, authorization: string, body?: object) => app.request(path, {
    method, headers: { authorization, 'content-type': 'application/json', [TENANT_HEADER]: 'acme' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  it('mints one personal token from a pat:issue access token and nothing else', async () => {
    const { app, issued } = deviceApp();
    const accessToken = await patIssueToken(app);
    const bearer = `Bearer ${accessToken}`;
    expect((await call(app, 'GET', API_PATHS.tokens, bearer)).status).toBe(403);
    expect((await call(app, 'POST', API_PATHS.tokenCreate, bearer, { name: 'x', scopes: ['tasks:read'] })).status).toBe(403);
    expect((await call(app, 'POST', '/api/v1/tokens/tok_x/rotate', bearer, {})).status).toBe(403);
    expect((await call(app, 'POST', '/api/v1/tokens/tok_x/revoke', bearer, {})).status).toBe(403);
    expect((await call(app, 'GET', API_PATHS.me, bearer)).status).toBe(403);
    expect((await call(app, 'POST', API_PATHS.tokenSelfIssue, bearer, { name: 'x', extra: true })).status).toBe(400);
    const minted = await call(app, 'POST', API_PATHS.tokenSelfIssue, bearer, { name: 'Laptop CLI' });
    expect(minted.status).toBe(200);
    const body = await jsonBody(minted);
    expect(body).toMatchObject({ data: { token: { name: 'Laptop CLI', scopes: ['tasks:read'] } } });
    expect(issued).toHaveLength(1);
    expect((await call(app, 'POST', API_PATHS.tokenSelfIssue, bearer, { name: 'again' })).status).toBe(401);
  });

  it('refuses a session without an OAuth bearer', async () => {
    const { app } = deviceApp();
    expect((await call(app, 'POST', API_PATHS.tokenSelfIssue, 'Bearer session', { name: 'x' })).status).toBe(401);
  });
});
