import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { parseApiToken } from '@taskoid/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ISSUED_TOKEN_WARNING } from './api-token-cli.js';
import { oauthCredentialsSchema } from './oauth-credentials.js';
import { followAuthorizeRedirect, startMockOAuthServer, type MockOAuthServer } from './oauth-mock-server.js';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsxLoader = pathToFileURL(createRequire(join(rootDir, 'package.json')).resolve('tsx')).href;
const RAW_OAUTH_TOKEN = /tk(at|rt|dc|ac)_/;
const DEVICE_PROMPT = 'enter the code BCDF-GHJK';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let home: string;
let server: MockOAuthServer;

const boot = async (options: Parameters<typeof startMockOAuthServer>[0] = {}): Promise<void> => {
  server = await startMockOAuthServer({ deviceInterval: 0, ...options });
  cleanups.push(() => server.close());
};

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-device-cli-')));
  cleanups.push(() => {
    rmSync(home, { recursive: true, force: true });
  });
});

const configDir = () => join(home, '.config', 'taskoid');
const configPath = () => join(configDir(), 'config.json');

const cli = (args: string[], onStderr: (text: string, child: ChildProcess) => void = () => undefined) =>
  new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', tsxLoader, join(rootDir, 'packages/cli/src/main.ts'), ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, TASKOID_ORIGIN: server.origin, TASKOID_API_URL: undefined, TASKOID_WORKSPACE: undefined, TASKOID_TENANT: undefined },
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
    child.on('close', (code, signal) => {
      resolve({ code, signal, stdout, stderr });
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

const storeSession = (): string => {
  mkdirSync(configDir(), { recursive: true });
  const config = JSON.stringify({ version: 2, currentOrigin: server.origin, profiles: { [server.origin]: { token: 'session-token-kept', tenant: 'acme' } } });
  writeFileSync(configPath(), config, { mode: 0o600 });
  return config;
};

const issuedSchema = z.object({
  ok: z.literal(true),
  data: z.object({
    token: z.object({ id: z.string(), name: z.string(), kind: z.literal('personal'), displayPrefix: z.string(), scopes: z.array(z.string()), projectAccess: z.unknown() }).loose(),
    secret: z.string(),
    saved: z.boolean().optional(),
    workspace: z.string().nullable().optional(),
  }),
});
const failureSchema = z.object({ ok: z.literal(false), code: z.string(), detail: z.string() }).loose();

const selfIssueBody = () => {
  const request = server.seen.find((seen) => seen.path === '/api/v1/tokens/self-issue');
  return request === undefined ? undefined : { authorization: request.authorization, body: z.unknown().parse(JSON.parse(request.body)) };
};
const revokedHints = () => server.seen.filter((seen) => seen.path === '/oauth/revoke').map((seen) => seen.form.token_type_hint);

describe('taskoid login --device', { timeout: 60_000 }, () => {
  it('prints the code, waits through pending and slow_down and stores the pair 0600 without printing a token', async () => {
    await boot();
    server.deviceSteps = ['authorization_pending', 'slow_down', 'approve'];
    const run = await cli(['--json', 'login', '--device', '--scope', 'tasks:read']);
    expect(run.code).toBe(0);
    expect(run.stderr).toContain(`open ${server.origin}/oauth/device and ${DEVICE_PROMPT}`);
    expect(run.stderr).toContain(`${server.origin}/oauth/device?user_code=BCDF-GHJK`);
    expect(z.unknown().parse(JSON.parse(run.stdout))).toEqual({
      ok: true,
      data: { signedIn: true, method: 'oauth', email: 'owner@example.test', workspace: 'acme', scopes: ['tasks:read'], expiresAt: expect.any(String) },
    });
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    expect(server.tokenRequests()).toHaveLength(3);
    const profile = storedProfile();
    expect(profile?.token).toBeNull();
    expect(profile?.oauth?.accessToken).toMatch(/^tkat_/);
    expect(profile?.oauth?.refreshToken).toMatch(/^tkrt_/);
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
  });

  it.each([
    ['a dormant server', { dormant: true }, 'approve', 5, 'does not offer OAuth sign-in'],
    ['a server without the device grant', { deviceGrant: false }, 'approve', 5, 'does not offer device sign-in'],
    ['an expired code', {}, 'expired_token', 3, 'expired'],
    ['a denied request', {}, 'access_denied', 4, 'denied'],
  ] as const)('exits cleanly on %s and stores nothing', async (_label, options, step, code, message) => {
    await boot(options);
    server.deviceSteps = ['authorization_pending', step];
    const run = await cli(['--json', 'login', '--device']);
    expect(run.code).toBe(code);
    const failure = failureSchema.parse(JSON.parse(run.stdout));
    expect(failure.detail).toContain(message);
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('exits 130 on SIGINT while waiting and stores nothing', async () => {
    await boot();
    server.deviceSteps = ['authorization_pending'];
    let interrupted = false;
    const run = await cli(['--json', 'login', '--device'], (stderr, child) => {
      if (interrupted || !stderr.includes(DEVICE_PROMPT)) return;
      interrupted = true;
      child.kill('SIGINT');
    });
    expect(run.code).toBe(130);
    expect(failureSchema.parse(JSON.parse(run.stdout)).detail).toContain('cancelled');
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('SIGINT while /api/me is in flight exits 130, revokes the grant and leaves the existing profile byte-identical', async () => {
    await boot();
    const before = storeSession();
    let release: () => void = () => undefined;
    server.meGate = new Promise((resolve) => {
      release = resolve;
    });
    cleanups.push(() => {
      release();
    });
    let interrupted = false;
    const run = await cli(['--json', 'login', '--device'], (stderr, child) => {
      if (interrupted || !stderr.includes(DEVICE_PROMPT)) return;
      interrupted = true;
      const interruptAtMe = setInterval(() => {
        if (!server.seen.some((request) => request.path === '/api/me')) return;
        clearInterval(interruptAtMe);
        child.kill('SIGINT');
      }, 10);
    });
    expect(run.code).toBe(130);
    expect(failureSchema.parse(JSON.parse(run.stdout)).detail).toContain('cancelled');
    expect(run.stdout + run.stderr).not.toContain('signed in');
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    expect(revokedHints()).toEqual(['refresh_token', 'access_token']);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
  });

  it('refuses an API origin that advertises another issuer before any device authorization', async () => {
    const legitimate = await startMockOAuthServer();
    cleanups.push(() => legitimate.close());
    await boot({ advertisedIssuer: legitimate.origin });
    const run = await cli(['--json', 'login', '--device']);
    expect(run.code).toBe(3);
    expect(failureSchema.parse(JSON.parse(run.stdout)).detail).toContain('not its own origin');
    expect(run.stderr).not.toContain(DEVICE_PROMPT);
    expect(legitimate.seen).toEqual([]);
    expect(server.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('refuses --device together with another credential', async () => {
    await boot();
    const run = await cli(['--json', 'login', '--device', '--email', 'owner@example.test', '--password', 'secret-password']);
    expect(run.code).toBe(2);
    expect(server.seen).toEqual([]);
  });
});

describe('taskoid token create --self-issue', { timeout: 60_000 }, () => {
  it('mints a PAT through the loopback sign-in and prints its secret once', async () => {
    await boot();
    const run = await cli(['token', 'create', '--self-issue', '--no-browser', '--name', 'laptop', '--scope', 'tasks:read,projects:read'], actAsBrowser());
    expect(run.code).toBe(0);
    const secret = run.stdout.trim();
    expect(parseApiToken(secret)).not.toBeNull();
    expect(server.issuedPats()).toEqual([secret]);
    expect(run.stderr).toContain(ISSUED_TOKEN_WARNING);
    expect(run.stderr).not.toContain(secret);
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    const authorize = server.seen.find((seen) => seen.path === '/oauth/authorize');
    expect(authorize?.query.scope).toBe('tasks:read projects:read pat:issue');
    expect(selfIssueBody()).toEqual({ authorization: expect.stringMatching(/^Bearer tkat_/), body: { name: 'laptop', scopes: ['tasks:read', 'projects:read'] } });
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('mints a PAT through the device sign-in with --json and the exact self-issue body', async () => {
    await boot();
    server.deviceSteps = ['authorization_pending', 'approve'];
    const run = await cli([
      '--json', 'token', 'create', '--self-issue', '--device', '--name', 'ci', '--scope', 'tasks:read', '--project', server.knownProjectId, '--expires-in-days', '30',
    ]);
    expect(run.code).toBe(0);
    const issued = issuedSchema.parse(JSON.parse(run.stdout));
    expect(issued.data.token).toMatchObject({ name: 'ci', scopes: ['tasks:read'], projectAccess: { mode: 'listed', projectIds: [server.knownProjectId] } });
    expect(server.issuedPats()).toEqual([issued.data.secret]);
    expect(run.stderr).toContain(DEVICE_PROMPT);
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    expect(server.seen.find((seen) => seen.path === '/oauth/device_authorization')?.form.scope).toBe('tasks:read pat:issue');
    expect(selfIssueBody()?.body).toEqual({ name: 'ci', scopes: ['tasks:read'], projectAccess: { mode: 'listed', projectIds: [server.knownProjectId] }, expiresInDays: 30 });
    expect(revokedHints()).toEqual([]);
  });

  it('--save stores the PAT as the profile credential and keeps no OAuth grant', async () => {
    await boot();
    storeSession();
    const run = await cli(['--json', 'token', 'create', '--self-issue', '--device', '--save', '--name', 'laptop', '--scope', 'tasks:read']);
    expect(run.code).toBe(0);
    const issued = issuedSchema.parse(JSON.parse(run.stdout));
    expect(issued.data).toMatchObject({ saved: true, workspace: 'acme' });
    const profile = storedProfile();
    expect(profile?.token).toBe(issued.data.secret);
    expect(profile?.tenant).toBe('acme');
    expect(profile?.oauth ?? null).toBeNull();
    expect(readFileSync(configPath(), 'utf8')).not.toMatch(RAW_OAUTH_TOKEN);
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
  });

  it('a refused self-issue revokes the sign-in grant and leaves the profile untouched', async () => {
    await boot();
    const before = storeSession();
    const run = await cli(['--json', 'token', 'create', '--self-issue', '--device', '--save', '--name', 'laptop', '--scope', 'tasks:read', '--project', server.unknownProjectId]);
    expect(run.code).toBe(5);
    expect(failureSchema.parse(JSON.parse(run.stdout)).code).toBe('not_found');
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    expect(server.issuedPats()).toEqual([]);
    expect(revokedHints()).toEqual(['access_token']);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
  });

  it.each([
    ['the browser sign-in', ['--no-browser']],
    ['the device sign-in', ['--device']],
  ])('refuses an API origin that advertises another issuer before %s sends any token', async (_label, mode) => {
    const legitimate = await startMockOAuthServer();
    cleanups.push(() => legitimate.close());
    await boot({ advertisedIssuer: legitimate.origin });
    const before = storeSession();
    const run = await cli(['--json', 'token', 'create', '--self-issue', ...mode, '--save', '--name', 'laptop', '--scope', 'tasks:read'], actAsBrowser());
    expect(run.code).toBe(3);
    expect(failureSchema.parse(JSON.parse(run.stdout)).detail).toContain('not its own origin');
    expect(run.stderr).not.toContain('/oauth/authorize');
    expect(run.stderr).not.toContain(DEVICE_PROMPT);
    expect(legitimate.seen).toEqual([]);
    expect(server.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
    expect(server.seen.every((request) => request.authorization === undefined)).toBe(true);
    expect([...server.issuedPats(), ...legitimate.issuedPats()]).toEqual([]);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
  });

  it('SIGINT while waiting for the browser exits 130 even if the URL is approved afterwards, and mints and saves nothing', async () => {
    await boot();
    const before = storeSession();
    let approval: Promise<unknown> = Promise.resolve();
    const run = await cli(['--json', 'token', 'create', '--self-issue', '--no-browser', '--save', '--name', 'laptop', '--scope', 'tasks:read'], (stderr, child) => {
      const url = /http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+/.exec(stderr)?.[0];
      if (url === undefined || child.killed) return;
      child.kill('SIGINT');
      approval = followAuthorizeRedirect(url).catch(() => undefined);
    });
    await approval;
    expect(run.code).toBe(130);
    expect(failureSchema.parse(JSON.parse(run.stdout)).detail).toContain('cancelled');
    expect(server.seen.filter((request) => request.path === '/api/v1/tokens/self-issue')).toEqual([]);
    expect(server.issuedPats()).toEqual([]);
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
  });

  it('SIGINT during the token exchange after browser approval exits 130 and mints and saves nothing', async () => {
    await boot();
    const before = storeSession();
    let release: () => void = () => undefined;
    server.tokenGate = new Promise((resolve) => {
      release = resolve;
    });
    cleanups.push(() => {
      release();
    });
    let approved = false;
    const run = await cli(['--json', 'token', 'create', '--self-issue', '--no-browser', '--save', '--name', 'laptop', '--scope', 'tasks:read'], (stderr, child) => {
      const url = /http:\/\/127\.0\.0\.1:\d+\/oauth\/authorize\S+/.exec(stderr)?.[0];
      if (url === undefined || approved) return;
      approved = true;
      void followAuthorizeRedirect(url).catch(() => undefined);
      const interruptAtExchange = setInterval(() => {
        if (server.tokenRequests().length === 0) return;
        clearInterval(interruptAtExchange);
        child.kill('SIGINT');
        setTimeout(release, 200);
      }, 10);
    });
    expect(run.code).toBe(130);
    expect(server.tokenRequests()).toHaveLength(1);
    expect(server.seen.filter((request) => request.path === '/api/v1/tokens/self-issue')).toEqual([]);
    expect(server.issuedPats()).toEqual([]);
    expect(run.stdout + run.stderr).not.toMatch(RAW_OAUTH_TOKEN);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
  });

  it.each([
    [['--self-issue', '--agent-kind', 'claude', '--agent-host', 'box']],
    [['--device']],
    [['--save']],
    [['--no-browser']],
    [['--timeout', '60']],
  ])('rejects the flag combination %j before any request', async (flags) => {
    await boot();
    const run = await cli(['--json', 'token', 'create', '--name', 'x', '--scope', 'tasks:read', ...flags]);
    expect(run.code).toBe(2);
    expect(server.seen).toEqual([]);
  });
});
