import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { withFileLock, type OAuthCredentialStore, type OAuthCredentials } from './oauth-credentials.js';
import { startMockOAuthServer, type MockOAuthServer } from './oauth-mock-server.js';
import { bearerFetch, createOAuthSession, OAUTH_FOREIGN_ORIGIN_MESSAGE, OAUTH_SIGNED_OUT_MESSAGE, oauthFetch, revokeOAuthCredentials } from './oauth-session.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const start = async (options: Parameters<typeof startMockOAuthServer>[0] = {}): Promise<MockOAuthServer> => {
  const server = await startMockOAuthServer(options);
  cleanups.push(() => server.close());
  return server;
};

const RAW_TOKEN = /tk(at|rt)_/;
const NOW = Date.parse('2026-12-19T10:00:00.000Z');

const credentialsFor = (server: MockOAuthServer, expiresAt = new Date(NOW + 600_000).toISOString()): OAuthCredentials => ({
  ...server.issueGrant(),
  expiresAt,
  clientId: 'taskoid-cli',
  issuer: server.origin,
  resource: server.origin,
  scopes: ['tasks:read', 'projects:read'],
  tokenEndpoint: `${server.origin}/oauth/token`,
  revocationEndpoint: `${server.origin}/oauth/revoke`,
});

const memoryStore = (initial: OAuthCredentials | null) => {
  let stored = initial;
  const writes: (OAuthCredentials | null)[] = [];
  const lockDir = mkdtempSync(join(tmpdir(), 'taskoid-oauth-lock-'));
  cleanups.push(() => {
    rmSync(lockDir, { recursive: true, force: true });
  });
  const store: OAuthCredentialStore = {
    read: () => stored,
    write: (credentials) => {
      writes.push(credentials);
      stored = credentials;
    },
    withLock: (work) => withFileLock(join(lockDir, 'oauth.lock'), work),
  };
  return { store, writes, current: () => stored, replace: (credentials: OAuthCredentials | null) => { stored = credentials; } };
};

const session = (initial: OAuthCredentials, store: OAuthCredentialStore) =>
  createOAuthSession({ initial, store, fetchImpl: fetch, now: () => NOW });

const me = async (call: typeof fetch, server: MockOAuthServer) => {
  const response = await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
  return { status: response.status, body: await response.text() };
};

describe('oauthFetch', () => {
  it('sends the stored access token as a bearer', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    const { store, writes } = memoryStore(initial);
    const result = await me(oauthFetch(session(initial, store), fetch), server);
    expect(result.status).toBe(200);
    expect(server.seen.find((request) => request.path === '/api/me')?.authorization).toBe(`Bearer ${initial.accessToken}`);
    expect(writes).toEqual([]);
  });

  it('refreshes on a 401, stores the rotated pair and retries the request once', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    const { store, current } = memoryStore(initial);
    const live = session(initial, store);
    const result = await me(oauthFetch(live, fetch), server);
    expect(result.status).toBe(200);
    const [refresh] = server.tokenRequests();
    expect(refresh?.form).toEqual({ grant_type: 'refresh_token', refresh_token: initial.refreshToken, client_id: 'taskoid-cli', resource: server.origin });
    const rotated = current();
    expect(rotated?.accessToken).not.toBe(initial.accessToken);
    expect(rotated?.refreshToken).not.toBe(initial.refreshToken);
    expect(rotated?.expiresAt).toBe(new Date(NOW + 600_000).toISOString());
    expect(live.credentials()).toEqual(rotated);
    expect(server.seen.filter((request) => request.path === '/api/me').map((request) => request.authorization))
      .toEqual([`Bearer ${initial.accessToken}`, `Bearer ${rotated?.accessToken ?? ''}`]);
  });

  it('refreshes before the request when the access token is about to expire', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    const { store } = memoryStore(initial);
    expect((await me(oauthFetch(session(initial, store), fetch), server)).status).toBe(200);
    expect(server.seen.map((request) => request.path)).toEqual(['/oauth/token', '/api/me']);
  });

  it('runs a single refresh for concurrent requests that all hit a 401', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    const { store } = memoryStore(initial);
    const call = oauthFetch(session(initial, store), fetch);
    const results = await Promise.all(Array.from({ length: 6 }, () => me(call, server)));
    expect(results.map((result) => result.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(server.tokenRequests()).toHaveLength(1);
  });

  it('shares one in-flight refresh within a process even without the file lock', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    const { store } = memoryStore(initial);
    const unlocked: OAuthCredentialStore = { ...store, withLock: (work) => work() };
    const call = oauthFetch(session(initial, unlocked), fetch);
    const results = await Promise.all(Array.from({ length: 4 }, () => me(call, server)));
    expect(results.map((result) => result.status)).toEqual([200, 200, 200, 200]);
    expect(server.tokenRequests()).toHaveLength(1);
  });

  it('adopts a pair another process already rotated instead of reusing the stale refresh token', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    const { store, replace } = memoryStore(initial);
    const newer = credentialsFor(server);
    replace(newer);
    const result = await me(oauthFetch(session(initial, store), fetch), server);
    expect(result.status).toBe(200);
    expect(server.tokenRequests()).toEqual([]);
  });

  it('on invalid_grant wipes the stored tokens and answers a re-login 401 without retrying', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    await fetch(`${server.origin}/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: initial.refreshToken, client_id: 'taskoid-cli' }) });
    const { store, writes } = memoryStore(initial);
    const live = session(initial, store);
    const call = oauthFetch(live, fetch);
    const first = await me(call, server);
    expect(first.status).toBe(401);
    expect(first.body).toContain(OAUTH_SIGNED_OUT_MESSAGE);
    expect(first.body).not.toMatch(RAW_TOKEN);
    expect(writes).toEqual([null]);
    expect(live.credentials()).toBeNull();
    const second = await me(call, server);
    expect(second.status).toBe(401);
    expect(server.tokenRequests()).toHaveLength(1);
    expect(server.seen.filter((request) => request.path === '/api/me')).toHaveLength(1);
  });

  it('returns the original 401 and keeps the tokens when the token endpoint fails', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    server.tokenStatusOverride = 500;
    const { store, writes } = memoryStore(initial);
    const result = await me(oauthFetch(session(initial, store), fetch), server);
    expect(result.status).toBe(401);
    expect(writes).toEqual([]);
    expect(server.tokenRequests()).toHaveLength(1);
    expect(server.seen.filter((request) => request.path === '/api/me')).toHaveLength(1);
  });

  it('stops after one retry when the refreshed token is refused as well', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    const { store } = memoryStore(initial);
    const live = session(initial, store);
    const refusing: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      return response.status === 200 && new URL(String(input)).pathname === '/api/me' ? new Response('{}', { status: 401 }) : response;
    };
    const result = await me(oauthFetch(live, refusing), server);
    expect(result.status).toBe(401);
    expect(server.tokenRequests()).toHaveLength(1);
    expect(server.seen.filter((request) => request.path === '/api/me')).toHaveLength(2);
  });
});

describe('origin binding', () => {
  it('never sends a token issued by another server to the requested origin', async () => {
    const legitimate = await start();
    const attacker = await start({ advertisedIssuer: legitimate.origin });
    const credentials = credentialsFor(legitimate, new Date(NOW + 30_000).toISOString());
    const { store, writes } = memoryStore(credentials);
    for (const call of [oauthFetch(session(credentials, store), fetch), bearerFetch(credentials, fetch)]) {
      const result = await me(call, attacker);
      expect(result.status).toBe(401);
      expect(result.body).toContain(OAUTH_FOREIGN_ORIGIN_MESSAGE);
      expect(result.body).not.toMatch(RAW_TOKEN);
    }
    expect(attacker.seen).toEqual([]);
    expect(legitimate.seen).toEqual([]);
    expect(writes).toEqual([]);
  });

  it('does not refresh or revoke through endpoints off the issuer origin', async () => {
    const legitimate = await start();
    const attacker = await start();
    const credentials = {
      ...credentialsFor(legitimate, new Date(NOW + 30_000).toISOString()),
      tokenEndpoint: `${attacker.origin}/oauth/token`, revocationEndpoint: `${attacker.origin}/oauth/revoke`,
    };
    const { store, writes } = memoryStore(credentials);
    const live = session(credentials, store);
    await expect(live.refresh(credentials.accessToken)).resolves.toBe('failed');
    await expect(revokeOAuthCredentials(credentials, fetch)).resolves.toBe(false);
    expect(attacker.seen).toEqual([]);
    expect(writes).toEqual([]);
  });
});

describe('signOut', () => {
  it('waits for an in-flight refresh, revokes the rotated pair and leaves nothing behind even when revocation fails', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    server.expireAccessToken(initial.accessToken);
    server.revokeStatus = 500;
    let release = (): void => undefined;
    server.tokenGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { store, writes, current } = memoryStore(initial);
    const refresher = session(initial, store);
    const leaver = session(initial, store);

    const refreshing = me(oauthFetch(refresher, fetch), server);
    await vi.waitFor(() => {
      expect(server.tokenRequests()).toHaveLength(1);
    });
    const signingOut = leaver.signOut();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.seen.filter((request) => request.path === '/oauth/revoke')).toEqual([]);
    expect(current()).toEqual(initial);

    release();
    expect((await refreshing).status).toBe(200);
    await expect(signingOut).resolves.toBe(false);

    const [rotated] = writes;
    expect(rotated?.refreshToken).not.toBe(initial.refreshToken);
    expect(writes).toEqual([rotated, null]);
    expect(server.seen.filter((request) => request.path === '/oauth/revoke').map((request) => request.form.token))
      .toEqual([rotated?.refreshToken, rotated?.accessToken]);
    expect(current()).toBeNull();
    expect(leaver.credentials()).toBeNull();

    await expect(refresher.refresh(rotated?.accessToken ?? '')).resolves.toBe('signed_out');
    expect(current()).toBeNull();
    expect(writes).toEqual([rotated, null]);
  });

  it('wipes the stored pair after revoking it on the server', async () => {
    const server = await start();
    const initial = credentialsFor(server);
    const { store, current } = memoryStore(initial);
    await expect(session(initial, store).signOut()).resolves.toBe(true);
    expect(current()).toBeNull();
  });
});

describe('revokeOAuthCredentials', () => {
  it('revokes the refresh token and the access token as a public client', async () => {
    const server = await start();
    const credentials = credentialsFor(server);
    await expect(revokeOAuthCredentials(credentials, fetch)).resolves.toBe(true);
    const revokes = server.seen.filter((request) => request.path === '/oauth/revoke');
    expect(revokes.map((request) => request.form)).toEqual([
      { token: credentials.refreshToken, token_type_hint: 'refresh_token', client_id: 'taskoid-cli' },
      { token: credentials.accessToken, token_type_hint: 'access_token', client_id: 'taskoid-cli' },
    ]);
    expect(revokes.every((request) => request.authorization === undefined)).toBe(true);
    const refreshed = await fetch(`${server.origin}/oauth/token`, {
      method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: credentials.refreshToken, client_id: 'taskoid-cli' }),
    });
    expect(refreshed.status).toBe(400);
  });

  it('reports false instead of throwing when the server answers 500 or cannot be reached', async () => {
    const server = await start();
    server.revokeStatus = 500;
    const credentials = credentialsFor(server);
    await expect(revokeOAuthCredentials(credentials, fetch)).resolves.toBe(false);
    await expect(revokeOAuthCredentials({ ...credentials, revocationEndpoint: 'http://127.0.0.1:1/oauth/revoke' }, fetch)).resolves.toBe(false);
    await expect(revokeOAuthCredentials({ ...credentials, revocationEndpoint: null }, fetch)).resolves.toBe(false);
  });
});

describe('withFileLock', () => {
  const lockPath = () => {
    const dir = mkdtempSync(join(tmpdir(), 'taskoid-lock-'));
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    return join(dir, 'nested', 'oauth.lock');
  };

  it('serialises work and removes the lock afterwards', async () => {
    const path = lockPath();
    const order: string[] = [];
    const task = (name: string) => withFileLock(path, async () => {
      order.push(`${name}:start`);
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push(`${name}:end`);
    }, { pollMs: 5 });
    await Promise.all([task('a'), task('b')]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);
    expect(existsSync(path)).toBe(false);
  });

  it('breaks a stale lock and times out on a live one', async () => {
    const path = lockPath();
    await withFileLock(path, () => Promise.resolve(), {});
    writeFileSync(path, '1');
    const old = new Date(Date.now() - 60_000);
    utimesSync(path, old, old);
    await expect(withFileLock(path, () => Promise.resolve('ran'), { staleMs: 1_000 })).resolves.toBe('ran');
    writeFileSync(path, '1');
    await expect(withFileLock(path, () => Promise.resolve('ran'), { timeoutMs: 50, pollMs: 10 })).rejects.toThrow('Timed out');
  });

  it('aborts waiting on a live lock when signal fires without removing the other holder lock', async () => {
    const path = lockPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '999999');
    const started = performance.now();
    await expect(withFileLock(path, () => Promise.resolve('ran'), { timeoutMs: 10_000, pollMs: 50, signal: AbortSignal.timeout(80) })).rejects.toThrow();
    expect(performance.now() - started).toBeLessThan(1000);
    expect(existsSync(path)).toBe(true);
  });
});

describe('interrupted OAuth refresh safety', () => {
  it('preserves a rotated token pair and cleans up the lock when a waiting caller aborts mid-refresh', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    let release = (): void => undefined;
    server.tokenGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lockDir = mkdtempSync(join(tmpdir(), 'taskoid-oauth-abort-'));
    const lockPath = join(lockDir, 'oauth.lock');
    cleanups.push(() => {
      rmSync(lockDir, { recursive: true, force: true });
    });
    let stored: OAuthCredentials | null = initial;
    const store: OAuthCredentialStore = {
      read: () => stored,
      write: (credentials) => { stored = credentials; },
      withLock: (work, options) => withFileLock(lockPath, work, options),
    };
    const live = session(initial, store);
    const call = oauthFetch(live, fetch);

    const foreground = call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
    await vi.waitFor(() => {
      expect(server.tokenRequests()).toHaveLength(1);
    });
    const bounded = call(`${server.origin}/api/me`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(60) });
    await expect(bounded).rejects.toThrow();

    release();
    expect((await foreground).status).toBe(200);
    expect(stored?.refreshToken).not.toBe(initial.refreshToken);
    expect(stored?.accessToken).not.toBe(initial.accessToken);
    expect(live.credentials()).toEqual(stored);
    expect(existsSync(lockPath)).toBe(false);
  });
});
