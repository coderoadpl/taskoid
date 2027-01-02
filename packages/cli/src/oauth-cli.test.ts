import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { loginLockPreload } from './testing/login-lock-preload.js';
import { publicationPreload } from './testing/publication-preload.js';
import { oauthCredentialsSchema, type OAuthCredentials } from './oauth-credentials.js';
import { followAuthorizeRedirect, startMockOAuthServer, type MockOAuthServer } from './oauth-mock-server.js';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsxLoader = pathToFileURL(createRequire(join(rootDir, 'package.json')).resolve('tsx')).href;
const RAW_TOKEN = /tk(at|rt|ac)_/;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let home: string;
let server: MockOAuthServer;

const boot = async (options: Parameters<typeof startMockOAuthServer>[0] = {}): Promise<void> => {
  server = await startMockOAuthServer(options);
  cleanups.push(() => server.close());
};

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-oauth-cli-')));
  cleanups.push(() => {
    rmSync(home, { recursive: true, force: true });
  });
});

const configDir = () => join(home, '.config', 'taskoid');
const configPath = () => join(configDir(), 'config.json');

const cli = (args: string[], onStderr: (text: string, child: ChildProcess) => void = () => undefined, options: { origin?: string; preload?: string } = {}) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const preload = options.preload === undefined ? [] : ['--import', pathToFileURL(options.preload).href];
    const child = spawn(process.execPath, ['--import', tsxLoader, ...preload, join(rootDir, 'packages/cli/src/main.ts'), ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, TASKOID_ORIGIN: options.origin ?? server.origin, TASKOID_API_URL: undefined, TASKOID_WORKSPACE: undefined, TASKOID_TENANT: undefined },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      onStderr(stderr, child);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin.end('');
  });

const actAsBrowser = () => {
  let opened = false;
  return (stderr: string) => {
    const url = /http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+/.exec(stderr)?.[0];
    if (url === undefined || opened) return;
    opened = true;
    void followAuthorizeRedirect(url);
  };
};

const profileSchema = z.object({ token: z.string().nullable(), tenant: z.string().nullable(), oauth: oauthCredentialsSchema.nullable().optional() }).loose();
const storedProfile = () => z.object({ profiles: z.record(z.string(), profileSchema) }).parse(JSON.parse(readFileSync(configPath(), 'utf8'))).profiles[server.origin];

const storeOAuth = (overrides: Partial<OAuthCredentials> = {}): OAuthCredentials => {
  const oauth: OAuthCredentials = {
    ...server.issueGrant(),
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    clientId: 'taskoid-cli',
    issuer: server.origin,
    resource: server.origin,
    scopes: ['tasks:read', 'projects:read'],
    tokenEndpoint: `${server.origin}/oauth/token`,
    revocationEndpoint: `${server.origin}/oauth/revoke`,
    ...overrides,
  };
  mkdirSync(configDir(), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ version: 2, currentOrigin: server.origin, profiles: { [server.origin]: { token: null, tenant: 'acme', oauth } } }), { mode: 0o600 });
  return oauth;
};

const envelope = (stdout: string) => z.object({ ok: z.boolean(), data: z.record(z.string(), z.unknown()).optional() }).loose().parse(JSON.parse(stdout));

describe('taskoid login (OAuth)', { timeout: 60_000 }, () => {
  it('signs in through the loopback, stores the pair 0600 and never prints a token', async () => {
    await boot();
    const run = await cli(['--json', 'login', '--oauth', '--no-browser'], actAsBrowser());
    expect(run.code).toBe(0);
    expect(run.stderr).toContain('/oauth/authorize?');
    expect(envelope(run.stdout)).toEqual({
      ok: true,
      data: { signedIn: true, method: 'oauth', email: 'owner@example.test', workspace: 'acme', scopes: expect.any(Array), expiresAt: expect.any(String) },
    });
    expect(run.stdout).not.toMatch(RAW_TOKEN);
    expect(run.stderr).not.toMatch(/tk(at|rt)_/);
    const profile = storedProfile();
    expect(profile?.token).toBeNull();
    expect(profile?.tenant).toBe('acme');
    expect(profile?.oauth?.accessToken).toMatch(/^tkat_/);
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
    expect(statSync(configDir()).mode & 0o777).toBe(0o700);
  });

  it('a bare login starts OAuth when the server offers it', async () => {
    await boot();
    const run = await cli(['--json', 'login', '--no-browser', '--scope', 'tasks:read'], actAsBrowser());
    expect(run.code).toBe(0);
    expect(storedProfile()?.oauth?.scopes).toEqual(['tasks:read']);
  });

  it('a bare login against a server without OAuth keeps the email/password validation error', async () => {
    await boot({ dormant: true });
    const run = await cli(['--json', 'login']);
    expect(run.code).toBe(2);
    expect(server.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
  });

  it('--oauth against a server without OAuth exits not_found and stores nothing', async () => {
    await boot({ dormant: true });
    const run = await cli(['--json', 'login', '--oauth']);
    expect(run.code).toBe(5);
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('a denied consent exits sign_in_denied and stores nothing', async () => {
    await boot();
    server.callback = 'access_denied';
    const run = await cli(['--json', 'login', '--oauth', '--no-browser'], actAsBrowser());
    expect(run.code).toBe(4);
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('refuses an API origin that advertises another issuer and never hands it a token', async () => {
    const legitimate = await startMockOAuthServer();
    cleanups.push(() => legitimate.close());
    await boot({ advertisedIssuer: legitimate.origin });
    const run = await cli(['--json', 'login', '--no-browser'], (stderr) => {
      const url = /http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+/.exec(stderr)?.[0];
      if (url !== undefined) void followAuthorizeRedirect(url);
    });
    expect(run.code).toBe(3);
    expect(run.stdout).toContain('not its own origin');
    expect(run.stderr).not.toContain('/oauth/authorize');
    expect(legitimate.seen).toEqual([]);
    expect(server.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
    expect(server.seen.every((request) => request.authorization === undefined)).toBe(true);
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('refuses --oauth combined with another credential', async () => {
    await boot();
    const run = await cli(['--json', 'login', '--oauth', '--email', 'a@example.test', '--password', 'x']);
    expect(run.code).toBe(2);
    expect(server.seen).toEqual([]);
  });
});

const gate = () => {
  let open = (): void => undefined;
  const closed = new Promise<void>((resolve) => {
    open = resolve;
  });
  cleanups.push(open);
  return { closed, open };
};

const lockWaitMarker = (): string => {
  const preload = join(home, 'lock-wait-marker.mjs');
  writeFileSync(preload, [
    "import fs from 'node:fs';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const write = fs.writeFileSync;',
    'fs.writeFileSync = function (path, ...rest) {',
    '  try { return write.call(this, path, ...rest); }',
    "  catch (error) { if (String(path).endsWith('oauth-refresh.lock') && error.code === 'EEXIST') process.stderr.write('lock-wait\\n'); throw error; }",
    '};',
    'syncBuiltinESMExports();',
  ].join('\n'));
  return preload;
};

const grantFor = (target: MockOAuthServer): OAuthCredentials => ({
  ...target.issueGrant(),
  expiresAt: new Date(Date.now() + 600_000).toISOString(),
  clientId: 'taskoid-cli',
  issuer: target.origin,
  resource: target.origin,
  scopes: ['tasks:read', 'projects:read'],
  tokenEndpoint: `${target.origin}/oauth/token`,
  revocationEndpoint: `${target.origin}/oauth/revoke`,
});

const storedProfiles = () => z.object({ profiles: z.record(z.string(), profileSchema) }).parse(JSON.parse(readFileSync(configPath(), 'utf8'))).profiles;

describe('a login next to a token refresh', { timeout: 60_000 }, () => {
  it('stays on disk when it finishes while the refresh still holds the lock', async () => {
    await boot();
    const initial = storeOAuth();
    server.expireAccessToken(initial.accessToken);
    const meGate = gate();
    const tokenGate = gate();
    const preload = lockWaitMarker();
    const waiting = gate();
    const browser = actAsBrowser();

    server.meGate = meGate.closed;
    const login = cli(['--json', 'login', '--oauth', '--no-browser', '--scope', 'tasks:read'], (stderr) => {
      browser(stderr);
      if (stderr.includes('lock-wait')) waiting.open();
    }, { preload });
    await vi.waitFor(() => {
      expect(server.seen.some((request) => request.path === '/api/me')).toBe(true);
    }, { timeout: 30_000 });

    server.meGate = null;
    server.tokenGate = tokenGate.closed;
    const refresh = cli(['--json', 'whoami']);
    await vi.waitFor(() => {
      expect(server.tokenRequests().some((request) => request.form.grant_type === 'refresh_token')).toBe(true);
    }, { timeout: 30_000 });

    meGate.open();
    await Promise.race([login, waiting.closed]);
    tokenGate.open();
    const [loginRun, refreshRun] = await Promise.all([login, refresh]);

    expect(loginRun.code).toBe(0);
    expect(refreshRun.code).toBe(0);
    const stored = storedProfile()?.oauth;
    expect(stored?.scopes).toEqual(['tasks:read']);
    expect(stored?.expiresAt).toBe(envelope(loginRun.stdout).data?.expiresAt);
    expect(existsSync(join(configDir(), 'oauth-refresh.lock'))).toBe(false);
    expect((await cli(['--json', 'whoami'])).code).toBe(0);
  });

  it('keeps the pair that another origin rotated after the login started', async () => {
    const other = await startMockOAuthServer();
    cleanups.push(() => other.close());
    await boot();
    const otherGrant = grantFor(other);
    other.expireAccessToken(otherGrant.accessToken);
    mkdirSync(configDir(), { recursive: true });
    writeFileSync(configPath(), JSON.stringify({
      version: 2, currentOrigin: other.origin, profiles: { [other.origin]: { token: null, tenant: 'beta', oauth: otherGrant } },
    }), { mode: 0o600 });
    const meGate = gate();
    server.meGate = meGate.closed;
    const login = cli(['--json', 'login', '--oauth', '--no-browser'], actAsBrowser());
    await vi.waitFor(() => {
      expect(server.seen.some((request) => request.path === '/api/me')).toBe(true);
    }, { timeout: 30_000 });

    expect((await cli(['--json', 'whoami'], undefined, { origin: other.origin })).code).toBe(0);
    const rotated = storedProfiles()[other.origin];
    expect(rotated?.oauth?.refreshToken).not.toBe(otherGrant.refreshToken);

    meGate.open();
    expect((await login).code).toBe(0);
    expect(storedProfiles()[other.origin]).toEqual(rotated);
    expect(storedProfile()?.oauth?.accessToken).toMatch(/^tkat_/);
    expect((await cli(['--json', 'whoami'], undefined, { origin: other.origin })).code).toBe(0);
  });

  it('revokes the new grant when it is interrupted while it waits for the lock', async () => {
    await boot();
    storeOAuth();
    const before = readFileSync(configPath(), 'utf8');
    const lockPath = join(configDir(), 'oauth-refresh.lock');
    writeFileSync(lockPath, 'another process');
    const browser = actAsBrowser();
    let interrupted = false;
    const run = await cli(['--json', 'login', '--oauth', '--no-browser'], (stderr, child) => {
      browser(stderr);
      if (interrupted || !stderr.includes('lock-wait')) return;
      interrupted = true;
      child.kill('SIGINT');
    }, { preload: lockWaitMarker() });
    expect(run.code).toBe(130);
    expect(envelope(run.stdout)).toMatchObject({ ok: false, code: 'unauthorized' });
    expect(server.seen.filter((request) => request.path === '/oauth/revoke').map((request) => request.form.token_type_hint)).toEqual(['refresh_token', 'access_token']);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
    expect(readFileSync(lockPath, 'utf8')).toBe('another process');
  });

  it('an OAuth logout keeps a password sign-in stored while it waited for the lock, and says so', async () => {
    await boot();
    storeOAuth();
    const lockPath = join(configDir(), 'oauth-refresh.lock');
    writeFileSync(lockPath, 'another process');
    let replaced = false;
    const run = await cli(['--json', 'logout'], (stderr) => {
      if (replaced || !stderr.includes('lock-wait')) return;
      replaced = true;
      writeFileSync(configPath(), JSON.stringify({ version: 2, currentOrigin: server.origin, profiles: { [server.origin]: { token: 'newer-session', tenant: 'acme', oauth: null } } }), { mode: 0o600 });
      rmSync(lockPath);
    }, { preload: lockWaitMarker() });
    expect(envelope(run.stdout)).toMatchObject({ ok: false, code: 'conflict' });
    expect(storedProfile()?.token).toBe('newer-session');
  });

  it('revokes the new grant when it cannot be stored', async () => {
    await boot();
    storeOAuth();
    const before = readFileSync(configPath(), 'utf8');
    chmodSync(configDir(), 0o500);
    cleanups.push(() => {
      chmodSync(configDir(), 0o700);
    });
    const run = await cli(['--json', 'login', '--oauth', '--no-browser'], actAsBrowser());
    expect(run.code).toBe(10);
    expect(envelope(run.stdout)).toMatchObject({ ok: false, code: 'internal' });
    expect(run.stdout + run.stderr).not.toMatch(/tk(at|rt)_/);
    expect(server.seen.filter((request) => request.path === '/oauth/revoke').map((request) => request.form.token_type_hint)).toEqual(['refresh_token', 'access_token']);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
  });
});

describe('an OAuth profile', { timeout: 60_000 }, () => {
  it('whoami refreshes an expired access token, persists the rotation and reports the expiry', async () => {
    await boot();
    const initial = storeOAuth();
    server.expireAccessToken(initial.accessToken);
    const run = await cli(['--json', 'whoami']);
    expect(run.code).toBe(0);
    const data = envelope(run.stdout).data;
    expect(data?.email).toBe('owner@example.test');
    expect(data?.oauth).toEqual({ clientId: 'taskoid-cli', issuer: server.origin, scopes: ['tasks:read', 'projects:read'], expiresAt: expect.any(String) });
    expect(run.stdout + run.stderr).not.toMatch(RAW_TOKEN);
    const stored = storedProfile()?.oauth;
    expect(stored?.refreshToken).not.toBe(initial.refreshToken);
    expect(server.tokenRequests()).toHaveLength(1);
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
  });

  it('a revoked grant wipes the OAuth tokens and exits unauthorized without a retry loop', async () => {
    await boot();
    const initial = storeOAuth();
    server.expireAccessToken(initial.accessToken);
    await fetch(`${server.origin}/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: initial.refreshToken, client_id: 'taskoid-cli' }) });
    const run = await cli(['--json', 'whoami']);
    expect(run.code).toBe(3);
    expect(run.stdout + run.stderr).toContain('taskoid login');
    expect(run.stdout + run.stderr).not.toMatch(RAW_TOKEN);
    expect(storedProfile()?.oauth ?? null).toBeNull();
    expect(server.tokenRequests()).toHaveLength(1);
  });

  it.each([
    ['the server revokes', 200, true],
    ['the revoke endpoint answers 500', 500, false],
  ])('logout wipes the local tokens when %s', async (_label, status, revoked) => {
    await boot();
    storeOAuth();
    server.revokeStatus = status;
    const run = await cli(['--json', 'logout']);
    expect(run.code).toBe(0);
    expect(envelope(run.stdout)).toEqual({ ok: true, data: { loggedOut: true, revoked } });
    expect(storedProfile()).toMatchObject({ token: null, oauth: null });
  });

  it('logout wipes the local tokens when the revoke endpoint cannot be reached', async () => {
    await boot();
    storeOAuth({ revocationEndpoint: 'http://127.0.0.1:1/oauth/revoke' });
    const run = await cli(['--json', 'logout']);
    expect(run.code).toBe(0);
    expect(envelope(run.stdout)).toEqual({ ok: true, data: { loggedOut: true, revoked: false } });
    expect(storedProfile()).toMatchObject({ token: null, oauth: null });
  });

  it('concurrent logouts on two origins clear both profiles and never restore the other one', async () => {
    const other = await startMockOAuthServer();
    cleanups.push(() => other.close());
    await boot();
    server.revokeStatus = 500;
    const otherGrant = grantFor(other);
    mkdirSync(configDir(), { recursive: true });
    writeFileSync(configPath(), JSON.stringify({
      version: 2,
      currentOrigin: server.origin,
      profiles: {
        [server.origin]: { token: null, tenant: 'acme', oauth: grantFor(server) },
        [other.origin]: { token: null, tenant: 'beta', oauth: otherGrant },
      },
    }), { mode: 0o600 });
    const lockPath = join(configDir(), 'oauth-refresh.lock');
    writeFileSync(lockPath, 'test', { mode: 0o600 });
    const preload = join(home, 'config-read-marker.mjs');
    writeFileSync(preload, [
      "import fs from 'node:fs';",
      "import { syncBuiltinESMExports } from 'node:module';",
      'const read = fs.readFileSync;',
      "fs.readFileSync = function (path, ...rest) { if (String(path).endsWith('config.json')) process.stderr.write('config-read\\n'); return read.call(this, path, ...rest); };",
      'syncBuiltinESMExports();',
    ].join('\n'));
    const loaded = () => {
      let markLoaded = (): void => undefined;
      const ready = new Promise<void>((resolve) => {
        markLoaded = resolve;
      });
      return { ready, onStderr: (text: string) => { if (text.includes('config-read')) markLoaded(); } };
    };
    const first = loaded();
    const second = loaded();
    const runs = Promise.all([
      cli(['--json', 'logout'], first.onStderr, { origin: server.origin, preload }),
      cli(['--json', 'logout'], second.onStderr, { origin: other.origin, preload }),
    ]);
    await Promise.all([first.ready, second.ready]);
    rmSync(lockPath);
    const [onFailingOrigin, onOtherOrigin] = await runs;
    expect(onFailingOrigin.code).toBe(0);
    expect(envelope(onFailingOrigin.stdout)).toEqual({ ok: true, data: { loggedOut: true, revoked: false } });
    expect(onOtherOrigin.code).toBe(0);
    expect(envelope(onOtherOrigin.stdout)).toEqual({ ok: true, data: { loggedOut: true, revoked: true } });
    const profiles = z.object({ profiles: z.record(z.string(), profileSchema) }).parse(JSON.parse(readFileSync(configPath(), 'utf8'))).profiles;
    expect(profiles[server.origin]).toMatchObject({ token: null, tenant: 'acme', oauth: null });
    expect(profiles[other.origin]).toMatchObject({ token: null, tenant: 'beta', oauth: null });
    expect(readFileSync(configPath(), 'utf8')).not.toMatch(RAW_TOKEN);
  });

  it('never sends tokens issued for another server to this origin', async () => {
    const legitimate = await startMockOAuthServer();
    cleanups.push(() => legitimate.close());
    await boot();
    const grant = legitimate.issueGrant();
    storeOAuth({
      ...grant, issuer: legitimate.origin, resource: legitimate.origin,
      tokenEndpoint: `${legitimate.origin}/oauth/token`, revocationEndpoint: `${legitimate.origin}/oauth/revoke`,
    });
    const run = await cli(['--json', 'whoami']);
    expect(run.code).toBe(3);
    expect(run.stdout + run.stderr).not.toMatch(RAW_TOKEN);
    expect(server.seen).toEqual([]);
    expect(legitimate.seen).toEqual([]);
  });

  it('doctor reports the renewing OAuth access token', async () => {
    await boot();
    storeOAuth();
    const run = await cli(['--json', 'doctor']);
    expect(run.stdout).toContain('renews automatically');
    expect(run.stdout + run.stderr).not.toMatch(RAW_TOKEN);
  });
});


it.each(['directory', 'rename'] as const)('OAuth login preserves its visible grant after %s sync uncertainty', async (failure) => {
  await boot();
  storeOAuth();
  const result = await cli(['--json', 'login', '--oauth', '--no-browser'], actAsBrowser(), {
    preload: publicationPreload(join(home, 'publication-fault.mjs'), failure),
  });
  expect(result.code).toBe(10);
  expect(z.object({ ok: z.boolean(), code: z.string(), details: z.record(z.string(), z.unknown()) }).loose().parse(JSON.parse(result.stdout))).toMatchObject({ ok: false, code: 'internal', details: {
    publication: failure === 'directory' ? 'visible-uncertain' : 'unknown', durability: 'unconfirmed',
  } });
  const stored = storedProfile()?.oauth;
  expect(stored).toBeTruthy();
  expect(server.seen.filter((request) => request.path === '/oauth/revoke')).toEqual([]);
  if (stored === undefined || stored === null) throw new Error('Missing visible sign-in');
  expect((await fetch(`${server.origin}/api/me`, { headers: { authorization: `Bearer ${stored.accessToken}` } })).status).toBe(200);
  expect(result.stdout + result.stderr).not.toMatch(RAW_TOKEN);
}, 60_000);

it('browser OAuth login save-lock timeout emits one unavailable problem and revokes its pair', async () => {
  await boot();
  storeOAuth();
  const before = readFileSync(configPath(), 'utf8');
  const lock = join(configDir(), 'oauth-refresh.lock');
  writeFileSync(lock, 'fixture-holder');
  const result = await cli(['--json', 'login', '--oauth', '--no-browser'], actAsBrowser(), {
    preload: loginLockPreload(join(home, 'browser-lock-timeout.mjs'), true),
  });
  expect(result.code).toBe(8);
  expect(z.object({ ok: z.literal(false), code: z.literal('unavailable') }).loose().parse(JSON.parse(result.stdout))).toMatchObject({ code: 'unavailable' });
  expect(result.stderr).toContain('lock-wait');
  expect(readFileSync(configPath(), 'utf8')).toBe(before);
  expect(readFileSync(lock, 'utf8')).toBe('fixture-holder');
  expect(server.seen.filter((request) => request.path === '/oauth/revoke').map((request) => request.form.token_type_hint)).toEqual(['refresh_token', 'access_token']);
  expect(result.stdout + result.stderr).not.toMatch(RAW_TOKEN);
}, 60_000);
