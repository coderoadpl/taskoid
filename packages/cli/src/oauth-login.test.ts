import { API_TOKEN_SCOPES } from '@taskoid/domain';
import { afterEach, describe, expect, it } from 'vitest';

import { browserCommand, callbackCode, launchBrowser, pkceChallenge, runOAuthLogin, type OAuthLoginOptions } from './oauth-login.js';
import { followAuthorizeRedirect, startMockOAuthServer, type MockOAuthServer } from './oauth-mock-server.js';

const servers: MockOAuthServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const start = async (options: Parameters<typeof startMockOAuthServer>[0] = {}): Promise<MockOAuthServer> => {
  const server = await startMockOAuthServer(options);
  servers.push(server);
  return server;
};

const NOW = Date.parse('2026-12-19T10:00:00.000Z');

const login = (server: MockOAuthServer, overrides: Partial<OAuthLoginOptions> = {}, browser: (url: string) => Promise<unknown> = followAuthorizeRedirect) => {
  const notes: string[] = [];
  const opened: string[] = [];
  const result = runOAuthLogin(
    { apiUrl: server.origin, explicit: true, openBrowser: true, timeoutMs: 5_000, ...overrides },
    {
      fetchImpl: fetch,
      launch: (url) => {
        opened.push(url);
        void browser(url);
        return Promise.resolve(true);
      },
      notify: (line) => {
        notes.push(line);
      },
      now: () => NOW,
    },
  );
  return { result, notes, opened };
};

const RAW_TOKEN = /tk(at|rt|ac)_/;

describe('runOAuthLogin', () => {
  it('signs in with S256 PKCE, state, resource and iss through a 127.0.0.1 loopback and returns the token pair', async () => {
    const server = await start();
    const { result, notes, opened } = login(server);
    const outcome = await result;
    expect(outcome.ok).toBe(true);
    if (!outcome.ok || outcome.value.kind !== 'signed_in') throw new Error('expected a sign-in');
    const { credentials } = outcome.value;
    expect(credentials).toMatchObject({
      clientId: 'taskoid-cli', issuer: server.origin, resource: server.origin, expiresAt: new Date(NOW + 600_000).toISOString(),
      tokenEndpoint: `${server.origin}/oauth/token`, revocationEndpoint: `${server.origin}/oauth/revoke`,
    });
    expect(credentials.accessToken).toMatch(/^tkat_/);
    expect(credentials.refreshToken).toMatch(/^tkrt_/);
    expect(credentials.scopes).toEqual([...API_TOKEN_SCOPES]);

    const authorize = new URL(opened[0] ?? '');
    expect(authorize.pathname).toBe('/oauth/authorize');
    const redirect = new URL(authorize.searchParams.get('redirect_uri') ?? '');
    expect(redirect.hostname).toBe('127.0.0.1');
    expect(redirect.pathname).toBe('/callback');
    expect(Number(redirect.port)).toBeGreaterThan(0);
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorize.searchParams.get('client_id')).toBe('taskoid-cli');
    expect(authorize.searchParams.get('resource')).toBe(server.origin);
    expect(authorize.searchParams.get('state')).toMatch(/^[\w-]{43}$/);
    expect(notes[0]).toContain(authorize.href);

    const [exchange] = server.tokenRequests();
    expect(exchange?.authorization).toBeUndefined();
    expect(exchange?.form).toMatchObject({ grant_type: 'authorization_code', client_id: 'taskoid-cli', redirect_uri: redirect.href, resource: server.origin });
    expect(exchange?.form.client_secret).toBeUndefined();
    expect(pkceChallenge(exchange?.form.code_verifier ?? '')).toBe(authorize.searchParams.get('code_challenge'));
    await expect(fetch(redirect.href)).rejects.toThrow();
  });

  it('requests only the scopes asked for and rejects an unknown scope before opening anything', async () => {
    const server = await start();
    const narrowed = await login(server, { scopes: ['tasks:read', 'tasks:read', 'projects:read'] }).result;
    expect(narrowed.ok && narrowed.value.kind === 'signed_in' ? narrowed.value.credentials.scopes : null).toEqual(['tasks:read', 'projects:read']);
    const { result, opened } = login(server, { scopes: ['tasks:read', 'root:everything'] });
    const refused = await result;
    expect(refused.ok ? null : refused.error.code).toBe('validation');
    expect(opened).toEqual([]);
  });

  it('prints the URL and still completes when the browser cannot be opened (--no-browser)', async () => {
    const server = await start();
    const notes: string[] = [];
    const pending = runOAuthLogin(
      { apiUrl: server.origin, explicit: true, openBrowser: false, timeoutMs: 5_000 },
      {
        fetchImpl: fetch,
        launch: () => Promise.reject(new Error('must not launch')),
        notify: (line) => {
          notes.push(line);
          const url = /https?:\/\/\S+/.exec(line)?.[0];
          if (url !== undefined) void followAuthorizeRedirect(url);
        },
      },
    );
    const outcome = await pending;
    expect(outcome.ok && outcome.value.kind).toBe('signed_in');
    expect(notes).toHaveLength(1);
  });

  it('stays dormant when discovery answers 404 and the login was implicit', async () => {
    const server = await start({ dormant: true });
    const outcome = await login(server, { explicit: false }).result;
    expect(outcome).toEqual({ ok: true, value: { kind: 'dormant' } });
    expect(server.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
  });

  it('reports not_found when --oauth is asked of a server without OAuth', async () => {
    const server = await start({ dormant: true });
    const outcome = await login(server).result;
    expect(outcome.ok ? null : outcome.error.code).toBe('not_found');
  });

  it('treats an unreachable server as dormant only for an implicit login', async () => {
    const server = await start();
    const apiUrl = server.origin;
    await server.close();
    servers.splice(0);
    const implicit = await runOAuthLogin({ apiUrl, explicit: false, openBrowser: false, timeoutMs: 1_000 }, { fetchImpl: fetch, launch: () => Promise.resolve(false), notify: () => undefined });
    expect(implicit).toEqual({ ok: true, value: { kind: 'dormant' } });
    const explicit = await runOAuthLogin({ apiUrl, explicit: true, openBrowser: false, timeoutMs: 1_000 }, { fetchImpl: fetch, launch: () => Promise.resolve(false), notify: () => undefined });
    expect(explicit.ok ? null : explicit.error.code).toBe('unavailable');
  });

  it('refuses metadata whose endpoints leave the issuer origin', async () => {
    const forged: typeof fetch = () => Promise.resolve(Response.json({
      issuer: 'http://127.0.0.1:1', authorization_endpoint: 'https://attacker.example/authorize', token_endpoint: 'http://127.0.0.1:1/oauth/token',
      code_challenge_methods_supported: ['S256'],
    }));
    const outcome = await runOAuthLogin({ apiUrl: 'http://127.0.0.1:1', explicit: true, openBrowser: false, timeoutMs: 1_000 }, { fetchImpl: forged, launch: () => Promise.resolve(false), notify: () => undefined });
    expect(outcome.ok ? null : outcome.error.code).toBe('unavailable');
  });

  it.each([true, false])('refuses an issuer off the API origin before any browser or token exchange (explicit: %s)', async (explicit) => {
    const legitimate = await start();
    const attacker = await start({ advertisedIssuer: legitimate.origin });
    const { result, opened, notes } = login(attacker, { explicit });
    const outcome = await result;
    expect(outcome.ok ? null : outcome.error.code).toBe('unauthorized');
    expect(outcome.ok ? '' : outcome.error.message).toContain('not its own origin');
    expect(opened).toEqual([]);
    expect(notes).toEqual([]);
    expect(legitimate.seen).toEqual([]);
    expect(attacker.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
  });

  it.each([
    ['wrong_state', 'unauthorized', 'state does not match'],
    ['no_code', 'unauthorized', 'no authorization code'],
    ['access_denied', 'sign_in_denied', 'denied in the browser'],
    ['wrong_iss', 'unauthorized', 'different issuer'],
  ] as const)('fails closed on a %s callback without exchanging a code', async (variant, code, message) => {
    const server = await start();
    server.callback = variant;
    const outcome = await login(server).result;
    expect(outcome.ok ? null : outcome.error.code).toBe(code);
    expect(outcome.ok ? '' : outcome.error.message).toContain(message);
    expect(outcome.ok ? '' : outcome.error.message).toContain('nothing was stored');
    expect(server.tokenRequests()).toEqual([]);
  });

  it('ignores a callback on the wrong path and keeps waiting for the real one', async () => {
    const server = await start();
    server.callback = 'wrong_path';
    const statuses: number[] = [];
    const { result } = login(server, {}, async (url) => {
      const stray = await followAuthorizeRedirect(url);
      statuses.push(stray.status);
      const posted = await fetch(new URL('/callback', stray.location).href, { method: 'POST' });
      statuses.push(posted.status);
      server.callback = 'normal';
      statuses.push((await followAuthorizeRedirect(url)).status);
    });
    const outcome = await result;
    expect(statuses).toEqual([404, 404, 200]);
    expect(outcome.ok && outcome.value.kind).toBe('signed_in');
  });

  it('serves the callback once: a replayed callback after sign-in is refused', async () => {
    const server = await start();
    let replay: Promise<number> = Promise.resolve(0);
    const { result } = login(server, {}, async (url) => {
      const first = await followAuthorizeRedirect(url);
      replay = fetch(first.location).then((response) => response.status, () => -1);
    });
    expect((await result).ok).toBe(true);
    expect([-1, 404]).toContain(await replay);
  });

  it('gives up after the timeout without storing anything', async () => {
    const server = await start();
    const { result } = login(server, { timeoutMs: 150 }, () => Promise.resolve());
    const outcome = await result;
    expect(outcome.ok ? null : outcome.error.code).toBe('unauthorized');
    expect(outcome.ok ? '' : outcome.error.message).toContain('No sign-in completed');
    expect(server.tokenRequests()).toEqual([]);
  });

  it('maps a refused code exchange to unauthorized without echoing any token', async () => {
    const server = await start();
    server.tokenStatusOverride = 400;
    const outcome = await login(server).result;
    expect(outcome.ok ? null : outcome.error.code).toBe('unauthorized');
    expect(JSON.stringify(outcome)).not.toMatch(RAW_TOKEN);
  });
});

describe('callbackCode', () => {
  const expected = { state: 'expected-state', issuer: 'https://taskoid.example', issRequired: true };
  const params = (values: Record<string, string>) => new URLSearchParams(values);

  it('requires iss when the server advertises it and accepts a matching one', () => {
    expect(callbackCode(params({ state: 'expected-state', code: 'tkac_x' }), expected).ok).toBe(false);
    expect(callbackCode(params({ state: 'expected-state', code: 'tkac_x', iss: 'https://taskoid.example' }), expected)).toEqual({ ok: true, value: 'tkac_x' });
    expect(callbackCode(params({ state: 'expected-state', code: 'tkac_x' }), { ...expected, issRequired: false }).ok).toBe(true);
  });

  it('checks state before reading any error the callback carries', () => {
    const forged = callbackCode(params({ state: 'other', error: 'access_denied', iss: expected.issuer }), expected);
    expect(forged.ok ? null : forged.error.message).toContain('state does not match');
  });

  it('never echoes an arbitrary error parameter', () => {
    const hostile = callbackCode(params({ state: 'expected-state', iss: expected.issuer, error: '<script>alert(1)</script>' }), expected);
    expect(hostile.ok ? '' : hostile.error.message).toContain('invalid_response');
    expect(hostile.ok ? '' : hostile.error.message).not.toContain('<script>');
  });
});

describe('browser launch', () => {
  it('passes the URL as one argument to the platform opener, never through a shell', () => {
    const url = 'https://taskoid.example/oauth/authorize?a=1&b=$(rm -rf ~)';
    expect(browserCommand('darwin', url)).toEqual(['open', [url]]);
    expect(browserCommand('linux', url)).toEqual(['xdg-open', [url]]);
    expect(browserCommand('win32', url)).toEqual(['rundll32', ['url.dll,FileProtocolHandler', url]]);
  });

  it('refuses to open anything but an http(s) URL', async () => {
    await expect(launchBrowser('file:///etc/passwd')).resolves.toBe(false);
    await expect(launchBrowser('javascript:alert(1)')).resolves.toBe(false);
    await expect(launchBrowser('not a url')).resolves.toBe(false);
  });
});
