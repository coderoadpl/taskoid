import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodePublicId } from '@taskoid/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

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

it.each([false, true])('a visible rotation retries only directory sync unless superseded=%s', async (superseded) => {
  const server = await start();
  const initial = credentialsFor(server);
  const memory = memoryStore(initial);
  const sync = vi.fn(() => undefined);
  const write = vi.fn((value: OAuthCredentials | null) => {
    memory.store.write(value);
    throw new Error('fixture post-publication sync failure');
  });
  const store = { ...memory.store, write, sync };
  const live = createOAuthSession({ initial, store, fetchImpl: fetch, now: () => NOW, onPersistError: () => undefined });
  expect(await live.refresh(initial.accessToken)).toBe('refreshed');
  const replacement = credentialsFor(server);
  if (superseded) memory.replace(replacement);
  await live.flushPendingSave();
  expect(sync).toHaveBeenCalledTimes(superseded ? 0 : 1);
  expect(write).toHaveBeenCalledTimes(1);
  expect(server.tokenRequests()).toHaveLength(1);
  if (superseded) expect(live.credentials()).toEqual(replacement);
});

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

  it('leaves the lock of a successor that took over after the stale limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'taskoid-oauth-lock-'));
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const path = join(dir, 'oauth.lock');
    await withFileLock(path, () => {
      writeFileSync(path, 'successor');
      return Promise.resolve();
    });
    expect(readFileSync(path, 'utf8')).toBe('successor');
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

  it('saves a rotated pair and releases the lock even when the caller that started the refresh aborts first', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    let release = (): void => undefined;
    server.tokenGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const lockDir = mkdtempSync(join(tmpdir(), 'taskoid-oauth-starter-abort-'));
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

    const starter = call(`${server.origin}/api/me`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(60) });
    await vi.waitFor(() => {
      expect(server.tokenRequests()).toHaveLength(1);
    });
    await expect(starter).rejects.toThrow();

    release();
    await vi.waitFor(() => {
      expect(stored?.refreshToken).not.toBe(initial.refreshToken);
      expect(stored?.accessToken).not.toBe(initial.accessToken);
      expect(existsSync(lockPath)).toBe(false);
    });
    const next = await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
    expect(next.status).toBe(200);
    expect(server.tokenRequests()).toHaveLength(1);
  });

  it('does not send a refresh request when the caller signal is already aborted', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    const { store } = memoryStore(initial);
    const live = session(initial, store);
    const call = oauthFetch(live, fetch);
    const controller = new AbortController();
    controller.abort(new DOMException('already aborted', 'AbortError'));
    await expect(call(`${server.origin}/api/me`, { headers: { accept: 'application/json' }, signal: controller.signal })).rejects.toThrow();
    expect(server.tokenRequests()).toEqual([]);
  });

  it('real CLI brief, status, and doctor save rotated OAuth pairs when the reply arrives after the command deadline', async () => {
    const cliMain = resolve(dirname(fileURLToPath(import.meta.url)), 'main.ts');
    const tsxBin = resolve(dirname(fileURLToPath(import.meta.url)), '../../../node_modules/.bin/tsx');
    const projectId = z.string().parse(encodePublicId('prj', '019b0000-0000-7000-8000-000000000001'));

    const runScenario = async (name: 'brief' | 'status' | 'doctor', args: string[], delayMs: number) => {
      const usedRefreshTokens = new Set<string>();
      let reusedCount = 0;
      let currentAccess = 'tkat_expired_0';
      let currentRefresh = 'tkrt_initial_0';
      let rotatedCounter = 0;
      const server = createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
          if (path === '/oauth/token') {
            const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
            const rt = params.get('refresh_token') ?? '';
            if (usedRefreshTokens.has(rt) || rt !== currentRefresh) {
              reusedCount += 1;
              res.writeHead(400, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ error: 'invalid_grant' }));
              return;
            }
            usedRefreshTokens.add(rt);
            rotatedCounter += 1;
            const nextAccess = `tkat_rotated_${String(rotatedCounter)}`;
            const nextRefresh = `tkrt_rotated_${String(rotatedCounter)}`;
            currentAccess = nextAccess;
            currentRefresh = nextRefresh;
            setTimeout(() => {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({
                access_token: nextAccess,
                token_type: 'Bearer',
                expires_in: 600,
                refresh_token: nextRefresh,
                scope: 'projects:read tasks:read comments:read epics:read worklogs:read',
              }));
            }, delayMs);
            return;
          }
          if (path === '/api/health/live') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: { status: 'ok', version: '0.1.0', sha: 'deadbeef' } }));
            return;
          }
          if (path === '/api/health') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: { status: 'ok', database: 'up', version: '0.1.0', sha: 'deadbeef' } }));
            return;
          }
          if (req.headers.authorization !== `Bearer ${currentAccess}`) {
            res.writeHead(401, { 'content-type': 'application/problem+json' });
            res.end(JSON.stringify({ type: 'about:blank', title: 'unauthorized', status: 401, detail: 'Unauthorized', instance: path, ok: false, code: 'unauthorized', requestId: 'r1', retryable: false }));
            return;
          }
          if (path === '/api/v1/overview') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              data: {
                projects: [{ id: projectId, key: 'WEB', name: 'Website', color: 'blue', openCount: 0, startedCount: 0, nextDueOn: null, lastActivityAt: '2026-12-28T10:00:00.000Z' }],
                epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
                readable: { tasks: true, comments: true, epics: true, workLogs: true },
              },
            }));
            return;
          }
          if (path === '/api/v1/tasks' || path === '/api/v1/worklogs') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }));
            return;
          }
          if (path === '/api/v1/me') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
              ok: true,
              data: {
                user: { id: 'u1' },
                email: 'owner@example.test',
                name: 'Owner',
                emailVerified: true,
                actor: { id: z.string().parse(encodePublicId('act', '019b0000-0000-7000-8000-000000000002')), kind: 'human', displayName: 'Owner' },
                workspace: {
                  id: z.string().parse(encodePublicId('wsp', '019b0000-0000-7000-8000-000000000003')),
                  slug: 'acme', name: 'Acme', timezone: 'UTC', weekStart: 1, locale: 'en',
                },
                inboxProjectId: projectId,
                scopes: [],
              },
            }));
            return;
          }
          res.writeHead(404);
          res.end();
        });
      });
      await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
      const home = mkdtempSync(join(tmpdir(), `taskoid-cli-oauth-${name}-`));
      const configDir = join(home, '.config', 'taskoid');
      mkdirSync(configDir, { recursive: true, mode: 0o700 });
      try {
        const addr = server.address();
        if (addr === null || typeof addr === 'string') throw new Error('Expected TCP address');
        const origin = `http://127.0.0.1:${String(addr.port)}`;
        writeFileSync(join(configDir, 'config.json'), JSON.stringify({
          version: 2,
          currentOrigin: origin,
          profiles: {
            [origin]: {
              token: null,
              tenant: 'acme',
              oauth: {
                accessToken: currentAccess,
                refreshToken: currentRefresh,
                expiresAt: new Date(Date.now() - 60_000).toISOString(),
                clientId: 'taskoid-cli',
                issuer: origin,
                resource: origin,
                scopes: ['projects:read', 'tasks:read', 'comments:read', 'epics:read', 'worklogs:read'],
                tokenEndpoint: `${origin}/oauth/token`,
                revocationEndpoint: null,
              },
            },
          },
        }), { mode: 0o600 });

        const execCli = (cliArgs: string[]) => new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveProc, rejectProc) => {
          const child = spawn(tsxBin, [cliMain, '--origin', origin, '--workspace', 'acme', ...cliArgs], {
            cwd: home,
            env: { ...process.env, HOME: home, TASKOID_API_URL: undefined, TASKOID_ORIGIN: undefined, TASKOID_WORKSPACE: undefined, TASKOID_TENANT: undefined },
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let stdout = '';
          let stderr = '';
          child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
          child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
          child.on('error', rejectProc);
          child.on('close', (code) => resolveProc({ code, stdout, stderr }));
        });

        const first = await execCli(args);
        expect(first.stdout.trim().length, `${name} first stdout: ${first.stdout} stderr: ${first.stderr}`).toBeGreaterThan(0);
        const savedAfterFirst = z.object({
          profiles: z.record(z.string(), z.object({ oauth: z.object({ refreshToken: z.string(), accessToken: z.string() }).nullable().optional() })),
        }).parse(JSON.parse(readFileSync(join(configDir, 'config.json'), 'utf8')));
        expect(savedAfterFirst.profiles[origin]?.oauth?.refreshToken, `${name} saved rotated refresh token`).toBe('tkrt_rotated_1');
        expect(existsSync(join(configDir, 'oauth-refresh.lock')), `${name} lock released`).toBe(false);

        const second = await execCli(args);
        expect(second.code, `${name} second run stderr=${second.stderr} stdout=${second.stdout}`).toBe(0);
        expect(reusedCount, `${name} zero reused refresh tokens`).toBe(0);
      } finally {
        await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
        rmSync(home, { recursive: true, force: true });
      }
    };

    await Promise.all([
      runScenario('status', ['--json', 'status'], 2_300),
      runScenario('doctor', ['--json', 'doctor'], 2_300),
      runScenario('brief', ['--json', 'brief', '--project', projectId], 5_300),
    ]);
  }, 30_000);

  it('warns once on stderr without leaking tokens, keeps the rotated pair in memory, and never reuses the spent refresh token when saving fails', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    const warnings: string[] = [];
    const store: OAuthCredentialStore = {
      read: () => initial,
      write: () => {
        throw new Error(`EACCES writing ${initial.accessToken} and ${initial.refreshToken}`);
      },
      withLock: (work) => work(),
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: (message) => { warnings.push(message); },
    });
    const call = oauthFetch(live, fetch);

    const first = await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
    expect(first.status).toBe(200);
    const rotatedFirst = live.credentials();
    expect(rotatedFirst).not.toBeNull();
    expect(rotatedFirst?.accessToken).not.toBe(initial.accessToken);
    expect(rotatedFirst?.refreshToken).not.toBe(initial.refreshToken);
    expect(server.tokenRequests()).toHaveLength(1);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain('tkat_');
    expect(warnings[0]).not.toContain('tkrt_');

    const second = await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
    expect(second.status).toBe(200);
    expect(server.tokenRequests()).toHaveLength(1);

    if (rotatedFirst !== null) server.expireAccessToken(rotatedFirst.accessToken);
    const third = await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
    expect(third.status).toBe(200);
    const tokenForms = server.tokenRequests().map((r) => r.form.refresh_token);
    expect(tokenForms).toEqual([initial.refreshToken, rotatedFirst?.refreshToken]);
    expect(warnings).toHaveLength(1);
    expect(warnings.every((w) => !w.includes('tkat_') && !w.includes('tkrt_'))).toBe(true);
  });

  it('M1: uses the rotated in-memory pair after a 401 refresh even when both saving and lock removal fail', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 600_000).toISOString());
    server.expireAccessToken(initial.accessToken);
    const warnings: string[] = [];
    const store: OAuthCredentialStore = {
      read: () => initial,
      write: () => {
        throw new Error(`EACCES writing ${initial.accessToken}`);
      },
      withLock: async (work) => {
        await work();
        throw new Error('EACCES unlinking lock file');
      },
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: (message) => { warnings.push(message); },
    });
    const call = oauthFetch(live, fetch);

    const response = await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
    expect(response.status).toBe(200);
    expect(live.credentials()?.accessToken).not.toBe(initial.accessToken);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain('tkat_');
  });

  it('M2: retries an unsaved pair under lock on the next ensureFresh, warns once per failure streak, and recovers when writable', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    let stored: OAuthCredentials | null = initial;
    let writable = false;
    let lockCalls = 0;
    const warnings: string[] = [];
    const store: OAuthCredentialStore = {
      read: () => stored,
      write: (next) => {
        if (!writable) throw new Error('ENOSPC no space left on device');
        stored = next;
      },
      withLock: async (work) => {
        lockCalls += 1;
        return work();
      },
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: (message) => { warnings.push(message); },
    });

    expect(await live.ensureFresh()).toBe('refreshed');
    const rotated = live.credentials();
    expect(rotated).not.toBeNull();
    expect(stored?.refreshToken).toBe(initial.refreshToken);
    expect(warnings).toHaveLength(1);

    expect(await live.ensureFresh()).toBe('fresh');
    expect(await live.ensureFresh()).toBe('fresh');
    expect(warnings).toHaveLength(1);
    expect(lockCalls).toBe(3);

    writable = true;
    expect(await live.ensureFresh()).toBe('fresh');
    expect(stored?.refreshToken).toBe(rotated?.refreshToken);
    expect(stored?.accessToken).toBe(rotated?.accessToken);
    expect(lockCalls).toBe(4);

    expect(await live.ensureFresh()).toBe('fresh');
    expect(lockCalls).toBe(4);

    writable = false;
    if (rotated !== null) server.expireAccessToken(rotated.accessToken);
    const call = oauthFetch(live, fetch);
    expect((await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } })).status).toBe(200);
    expect(warnings).toHaveLength(2);
  });

  it('M2/M4: never overwrites a newer login or deliberate sign-out when retrying an unsaved pair, and adopts a newer login on refresh', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    let stored: OAuthCredentials | null = initial;
    let writable = false;
    let writes = 0;
    const store: OAuthCredentialStore = {
      read: () => stored,
      write: (next) => {
        writes += 1;
        if (!writable) throw new Error('EACCES');
        stored = next;
      },
      withLock: (work) => work(),
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: () => undefined,
    });
    expect(await live.ensureFresh()).toBe('refreshed');
    const rotated = live.credentials();
    expect(rotated).not.toBeNull();

    writable = true;
    const newerLogin: OAuthCredentials = {
      ...initial,
      accessToken: 'tkat_fresh_login_token',
      refreshToken: 'tkrt_fresh_login_token',
      expiresAt: new Date(NOW + 600_000).toISOString(),
    };
    stored = newerLogin;
    const writesBefore = writes;
    expect(await live.ensureFresh()).toBe('refreshed');
    expect(writes).toBe(writesBefore);
    expect(stored).toEqual(newerLogin);
    expect(live.credentials()).toEqual(newerLogin);

    const initial2 = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    let stored2: OAuthCredentials | null = initial2;
    let writable2 = false;
    let writes2 = 0;
    const store2: OAuthCredentialStore = {
      read: () => stored2,
      write: (next) => {
        writes2 += 1;
        if (!writable2) throw new Error('EACCES');
        stored2 = next;
      },
      withLock: (work) => work(),
    };
    const live2 = createOAuthSession({
      initial: initial2,
      store: store2,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: () => undefined,
    });
    expect(await live2.ensureFresh()).toBe('refreshed');
    writable2 = true;
    stored2 = null;
    const writes2Before = writes2;
    expect(await live2.ensureFresh()).toBe('signed_out');
    expect(writes2).toBe(writes2Before);
    expect(stored2).toBeNull();
    expect(live2.credentials()).toBeNull();

    const initial3 = credentialsFor(server, new Date(NOW + 600_000).toISOString());
    let stored3: OAuthCredentials | null = initial3;
    const store3: OAuthCredentialStore = {
      read: () => stored3,
      write: (next) => { stored3 = next; },
      withLock: (work) => work(),
    };
    const live3 = createOAuthSession({
      initial: initial3,
      store: store3,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: () => undefined,
    });
    const freshOnDisk: OAuthCredentials = {
      ...initial3,
      accessToken: 'tkat_other_process_login',
      refreshToken: 'tkrt_other_process_login',
      expiresAt: new Date(NOW + 600_000).toISOString(),
    };
    stored3 = freshOnDisk;
    const requestsBefore = server.tokenRequests().length;
    expect(await live3.refresh(initial3.accessToken)).toBe('refreshed');
    expect(server.tokenRequests().length).toBe(requestsBefore);
    expect(live3.credentials()).toEqual(freshOnDisk);
  });

  it.each([
    ['a granted refresh', false, 'login'],
    ['a refused refresh', true, 'login'],
    ['a granted refresh', false, 'sign-out'],
  ] as const)('%s keeps what replaced the credentials after the lock went stale', async (_outcome, refused, replacement) => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    const newer: OAuthCredentials | null = replacement === 'sign-out'
      ? null
      : { ...initial, accessToken: 'tkat_newer_login', refreshToken: 'tkrt_newer_login', expiresAt: new Date(NOW + 600_000).toISOString() };
    const { store, writes, current, replace } = memoryStore(initial);
    const live = createOAuthSession({
      initial, store, now: () => NOW,
      fetchImpl: async (input, init) => {
        const response = refused ? new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 }) : await fetch(input, init);
        replace(newer);
        return response;
      },
    });
    expect(await live.ensureFresh()).toBe(newer === null ? 'signed_out' : 'refreshed');
    expect(writes).toEqual([]);
    expect(current()).toEqual(newer);
    expect(live.credentials()).toEqual(newer);
  });

  it('keeps the rotated pair in memory when the config file cannot be read after the refresh', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    const { store } = memoryStore(initial);
    let readable = true;
    const warnings: string[] = [];
    const fail = (): never => {
      throw new Error('EACCES');
    };
    const live = createOAuthSession({
      initial, now: () => NOW, onPersistError: (message) => warnings.push(message),
      store: { ...store, read: () => readable ? store.read() : fail(), write: fail },
      fetchImpl: async (input, init) => {
        const response = await fetch(input, init);
        readable = false;
        return response;
      },
    });
    expect(await live.ensureFresh()).toBe('refreshed');
    expect(live.credentials()?.refreshToken).not.toBe(initial.refreshToken);
    expect(warnings).toHaveLength(1);
  });

  it.each([['a newer login', true], ['a sign-out', false]])('an unsaved pair never overwrites %s that landed during a failed refresh', async (_what, signsIn) => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    const newer: OAuthCredentials | null = signsIn ? { ...initial, accessToken: 'tkat_newer_login', refreshToken: 'tkrt_newer_login' } : null;
    const { store, writes, current, replace } = memoryStore(initial);
    let writable = false;
    let clock = NOW;
    let replaced = false;
    const live = createOAuthSession({
      initial, now: () => clock, onPersistError: () => undefined,
      store: { ...store, write: (next) => {
        if (!writable) throw new Error('EACCES');
        store.write(next);
      } },
      fetchImpl: (input, init) => {
        if (!replaced && clock === NOW) return fetch(input, init);
        replaced = true;
        replace(newer);
        return Promise.reject(new Error('offline'));
      },
    });
    expect(await live.ensureFresh()).toBe('refreshed');
    writable = true;
    clock = NOW + 3_600_000;
    expect(await live.ensureFresh()).toBe('failed');
    expect(writes).toEqual([]);
    expect(current()).toEqual(newer);
  });

  it('a refresh of an unsaved pair saves its result over the spent pair on disk', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    const { store, current, replace } = memoryStore(initial);
    let writable = false;
    let clock = NOW;
    let unsaved: OAuthCredentials | null = null;
    const live = createOAuthSession({
      initial, now: () => clock, onPersistError: () => undefined,
      store: { ...store, write: (next) => {
        if (!writable) throw new Error('EACCES');
        store.write(next);
      } },
      fetchImpl: async (input, init) => {
        const response = await fetch(input, init);
        if (unsaved !== null) replace(unsaved);
        return response;
      },
    });
    expect(await live.ensureFresh()).toBe('refreshed');
    unsaved = live.credentials();
    writable = true;
    clock = NOW + 3_600_000;
    expect(await live.ensureFresh()).toBe('refreshed');
    expect(live.credentials()?.refreshToken).not.toBe(unsaved?.refreshToken);
    expect(current()).toEqual(live.credentials());
  });

  it.each([['before', false], ['after', true]])('sign-out does not wipe a sign-in that landed %s it took the lock', async (_when, duringRevoke) => {
    const server = await start();
    const initial = credentialsFor(server);
    const newer: OAuthCredentials = { ...initial, accessToken: 'tkat_newer_login', refreshToken: 'tkrt_newer_login' };
    const { store, writes, replace } = memoryStore(initial);
    const live = createOAuthSession({
      initial, store, now: () => NOW,
      fetchImpl: (input, init) => {
        replace(newer);
        return fetch(input, init);
      },
    });
    if (!duringRevoke) replace(null);
    expect(await live.signOut()).toBe(duringRevoke);
    expect(writes).toEqual([]);
  });

  it('L1/M4: uses a dedicated clear-failure warning and uncleared signed-out message when invalid_grant cannot remove stored tokens', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    await fetch(`${server.origin}/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: initial.refreshToken, client_id: 'taskoid-cli' }) });
    const warnings: string[] = [];
    const store: OAuthCredentialStore = {
      read: () => initial,
      write: () => {
        throw new Error(`EACCES clearing ${initial.refreshToken}`);
      },
      withLock: (work) => work(),
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: (message) => { warnings.push(message); },
    });
    const call = oauthFetch(live, fetch);

    const response = await call(`${server.origin}/api/me`, { headers: { accept: 'application/json' } });
    const body = await response.text();
    expect(response.status).toBe(401);
    expect(live.credentials()).toBeNull();
    expect(body).not.toContain('were removed');
    expect(body).toContain('could not be removed');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain('keeping them in memory');
    expect(warnings[0]).not.toContain('refreshed');
    expect(warnings[0]).not.toContain('tkrt_');
    expect(warnings[0]).not.toContain('tkat_');
  });

  it('N1: aborting one caller waiting on flushPendingSave does not reject a second concurrent caller', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    let stored: OAuthCredentials | null = initial;
    let writable = false;
    let holdLock = false;
    let lockEntered: () => void = () => undefined;
    const onLockEntered = new Promise<void>((resolve) => { lockEntered = resolve; });
    const store: OAuthCredentialStore = {
      read: () => stored,
      write: (next) => {
        if (!writable) throw new Error('ENOSPC');
        stored = next;
      },
      withLock: async (work, options) => {
        if (!holdLock) return work();
        lockEntered();
        await new Promise<void>((_resolve, reject) => {
          const sig = options?.signal;
          if (sig?.aborted) { reject(sig.reason ?? new Error('aborted')); return; }
          sig?.addEventListener('abort', () => reject(sig.reason ?? new Error('aborted')), { once: true });
        });
        return work();
      },
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: () => undefined,
    });
    expect(await live.ensureFresh()).toBe('refreshed');
    const rotated = live.credentials();
    expect(rotated).not.toBeNull();

    writable = true;
    holdLock = true;
    const controller1 = new AbortController();
    const first = live.ensureFresh(controller1.signal);
    await onLockEntered;
    const second = live.ensureFresh();
    controller1.abort();

    await expect(first).rejects.toThrow();
    await expect(second).resolves.toBe('fresh');

    holdLock = false;
    expect(await live.ensureFresh()).toBe('fresh');
    expect(stored?.refreshToken).toBe(rotated?.refreshToken);
  });

  it('N5: persists a pending unsaved pair when a subsequent near-expiry refresh fails with a non-invalid_grant error', async () => {
    const server = await start();
    let nowMs = NOW;
    const initial = credentialsFor(server, new Date(nowMs + 30_000).toISOString());
    let stored: OAuthCredentials | null = initial;
    let writable = false;
    const store: OAuthCredentialStore = {
      read: () => stored,
      write: (next) => {
        if (!writable) throw new Error('ENOSPC');
        stored = next;
      },
      withLock: (work) => work(),
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => nowMs,
      onPersistError: () => undefined,
    });

    expect(await live.ensureFresh()).toBe('refreshed');
    const rotated = live.credentials();
    expect(rotated).not.toBeNull();
    expect(stored?.refreshToken).toBe(initial.refreshToken);

    writable = true;
    server.tokenStatusOverride = 500;
    nowMs = Date.parse(rotated?.expiresAt ?? new Date(NOW).toISOString()) - 10_000;
    expect(await live.ensureFresh()).toBe('failed');
    expect(stored?.refreshToken).toBe(rotated?.refreshToken);
    expect(stored?.accessToken).toBe(rotated?.accessToken);
  });

  it('N7: caps the lock wait during flushPendingSave so a held lock does not stall subsequent requests', async () => {
    const server = await start();
    const initial = credentialsFor(server, new Date(NOW + 30_000).toISOString());
    let stored: OAuthCredentials | null = initial;
    let writable = false;
    let holdLock = false;
    let lockSignalAborted = false;
    const store: OAuthCredentialStore = {
      read: () => stored,
      write: (next) => {
        if (!writable) throw new Error('ENOSPC');
        stored = next;
      },
      withLock: async (work, options) => {
        if (!holdLock) return work();
        await new Promise<void>((_resolve, reject) => {
          const sig = options?.signal;
          if (sig === undefined) return;
          if (sig.aborted) {
            lockSignalAborted = true;
            reject(sig.reason ?? new Error('aborted'));
            return;
          }
          sig.addEventListener('abort', () => {
            lockSignalAborted = true;
            reject(sig.reason ?? new Error('aborted'));
          }, { once: true });
        });
        return work();
      },
    };
    const live = createOAuthSession({
      initial,
      store,
      fetchImpl: fetch,
      now: () => NOW,
      onPersistError: () => undefined,
    });
    expect(await live.ensureFresh()).toBe('refreshed');

    writable = true;
    holdLock = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      live.ensureFresh(),
      new Promise<'timed_out'>((resolve) => { timer = setTimeout(() => resolve('timed_out'), 2_000); }),
    ]);
    clearTimeout(timer);
    expect(outcome).toBe('fresh');
    expect(lockSignalAborted).toBe(true);
  });

  it('real CLI status --json warns once on stderr without tokens, keeps one JSON envelope on stdout, and never reuses the spent refresh token when saving fails', async () => {
    const cliMain = resolve(dirname(fileURLToPath(import.meta.url)), 'main.ts');
    const tsxBin = resolve(dirname(fileURLToPath(import.meta.url)), '../../../node_modules/.bin/tsx');
    const home = mkdtempSync(join(tmpdir(), 'taskoid-cli-persist-fail-'));
    const configDir = join(home, '.config', 'taskoid');
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    const usedRefreshTokens = new Set<string>();
    let reusedCount = 0;
    let authedCallsWithRotated = 0;
    let currentAccess = 'tkat_persist_expired_0';
    let currentRefresh = 'tkrt_persist_initial_0';
    const projectId = z.string().parse(encodePublicId('prj', '019b0000-0000-7000-8000-000000000001'));

    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        if (path === '/oauth/token') {
          const params = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
          const rt = params.get('refresh_token') ?? '';
          if (usedRefreshTokens.has(rt) || rt !== currentRefresh) {
            reusedCount += 1;
            res.writeHead(400, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }
          usedRefreshTokens.add(rt);
          currentAccess = 'tkat_persist_rotated_1';
          currentRefresh = 'tkrt_persist_rotated_1';
          chmodSync(configDir, 0o500);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            access_token: currentAccess,
            token_type: 'Bearer',
            expires_in: 600,
            refresh_token: currentRefresh,
            scope: 'projects:read tasks:read',
          }));
          return;
        }
        if (path === '/api/health/live') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { status: 'ok', version: '0.1.0', sha: 'deadbeef' } }));
          return;
        }
        if (path === '/api/health/ready' || path === '/api/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, data: { status: 'ok', database: 'up', version: '0.1.0', sha: 'deadbeef' } }));
          return;
        }
        if (req.headers.authorization !== `Bearer ${currentAccess}`) {
          res.writeHead(401, { 'content-type': 'application/problem+json' });
          res.end(JSON.stringify({ type: 'about:blank', title: 'unauthorized', status: 401, detail: 'Unauthorized', instance: path, ok: false, code: 'unauthorized', requestId: 'r1', retryable: false }));
          return;
        }
        if (req.headers.authorization === 'Bearer tkat_persist_rotated_1') authedCallsWithRotated += 1;
        if (path === '/api/v1/me') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: {
              user: { id: 'u1' }, email: 'owner@example.test', name: 'Owner', emailVerified: true,
              actor: { id: z.string().parse(encodePublicId('act', '019b0000-0000-7000-8000-000000000002')), kind: 'human', displayName: 'Owner' },
              workspace: { id: z.string().parse(encodePublicId('wsp', '019b0000-0000-7000-8000-000000000003')), slug: 'acme', name: 'Acme', timezone: 'UTC', weekStart: 1, locale: 'en' },
              inboxProjectId: projectId, scopes: [],
            },
          }));
          return;
        }
        if (path === '/api/v1/overview') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            ok: true,
            data: {
              projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [],
              readable: { tasks: true, comments: true, epics: true, workLogs: true },
            },
          }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }));
      });
    });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    try {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') throw new Error('Expected TCP address');
      const origin = `http://127.0.0.1:${String(addr.port)}`;
      writeFileSync(join(configDir, 'config.json'), JSON.stringify({
        version: 2,
        currentOrigin: origin,
        profiles: {
          [origin]: {
            token: null,
            tenant: 'acme',
            oauth: {
              accessToken: currentAccess,
              refreshToken: currentRefresh,
              expiresAt: new Date(Date.now() - 60_000).toISOString(),
              clientId: 'taskoid-cli',
              issuer: origin,
              resource: origin,
              scopes: ['projects:read', 'tasks:read'],
              tokenEndpoint: `${origin}/oauth/token`,
              revocationEndpoint: null,
            },
          },
        },
      }), { mode: 0o600 });

      const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolveProc, rejectProc) => {
        const child = spawn(tsxBin, [cliMain, '--origin', origin, '--workspace', 'acme', '--json', 'status'], {
          cwd: home,
          env: {
            ...process.env,
            HOME: home,
            T3CODE_THREAD_ID: 't3-persist-test',
            T3CODE_ENVIRONMENT_ID: undefined,
            ANTIGRAVITY_CONVERSATION_ID: undefined,
            TASKOID_API_URL: undefined,
            TASKOID_ORIGIN: undefined,
            TASKOID_WORKSPACE: undefined,
            TASKOID_TENANT: undefined,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let stdout = '';
        let stderr = '';
        child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
        child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
        child.on('error', rejectProc);
        child.on('close', (code) => resolveProc({ code, stdout, stderr }));
      });

      expect(result.code, `stdout=${result.stdout} stderr=${result.stderr}`).toBe(0);
      expect(reusedCount).toBe(0);
      expect(authedCallsWithRotated).toBeGreaterThanOrEqual(1);
      const envelope = z.object({
        ok: z.literal(true),
        data: z.object({ serverReachable: z.literal(true), serverReady: z.literal(true) }).loose(),
      }).safeParse(JSON.parse(result.stdout.trim()));
      expect(envelope.success, `stdout=${result.stdout}`).toBe(true);
      const warningLines = result.stderr.trim().split('\n').filter((line) => line.length > 0);
      expect(warningLines).toHaveLength(1);
      expect(warningLines[0]?.toLowerCase()).toContain('could not be saved');
      expect(result.stderr).not.toContain('tkat_');
      expect(result.stderr).not.toContain('tkrt_');
    } finally {
      chmodSync(configDir, 0o700);
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
      rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);
});
