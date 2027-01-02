import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { toProblem } from '@taskoid/contract';
import { apiTokenDisplayPrefix, encodePublicId, formatApiToken, notFound, parseApiToken } from '@taskoid/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { loginLockPreload } from './testing/login-lock-preload.js';
import { publicationPreload } from './testing/publication-preload.js';
import { ISSUED_TOKEN_WARNING } from './api-token-cli.js';
import { oauthCredentialsSchema } from './oauth-credentials.js';
import { followAuthorizeRedirect, startMockOAuthServer, type MockOAuthServer } from './oauth-mock-server.js';
import { selfIssueToken } from './pat-bootstrap.js';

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

const cli = (
  args: string[],
  onStderr: (text: string, child: ChildProcess) => void = () => undefined,
  options: { preload?: string } = {},
) => {
  const child = spawn(process.execPath, [
    '--import', tsxLoader,
    ...(options.preload === undefined ? [] : ['--import', pathToFileURL(options.preload).href]),
    join(rootDir, 'packages/cli/src/main.ts'), ...args,
  ], {
    cwd: home,
    env: { ...process.env, HOME: home, TASKOID_ORIGIN: server.origin, TASKOID_API_URL: undefined, TASKOID_WORKSPACE: undefined, TASKOID_TENANT: undefined, TASKOID_TRANSPORT: undefined },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
    onStderr(stderr, child);
  });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => { resolve({ code, signal, stdout, stderr }); });
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await done;
  });
  child.stdin.end('');
  return done;
};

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

  it('--save prints the PAT it could not store, so the only copy of the secret is not lost', async () => {
    await boot();
    const before = storeSession();
    chmodSync(configDir(), 0o500);
    cleanups.push(() => {
      chmodSync(configDir(), 0o700);
    });
    const run = await cli(['--json', 'token', 'create', '--self-issue', '--device', '--save', '--name', 'laptop', '--scope', 'tasks:read']);
    expect(run.code).toBe(10);
    const issued = issuedSchema.parse(JSON.parse(run.stdout));
    expect(issued.data).toMatchObject({ saved: false, workspace: null });
    expect(server.issuedPats()).toEqual([issued.data.secret]);
    expect(run.stderr).toContain('was not stored as the credential');
    expect(run.stderr).not.toContain(issued.data.secret);
    expect(readFileSync(configPath(), 'utf8')).toBe(before);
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

describe('selfIssueToken over the typed client', () => {
  const API_URL = 'http://127.0.0.1:46999';
  const ACCESS_TOKEN = `tkat_${'a'.repeat(24)}_${'b'.repeat(43)}`;
  const grant = (issuer = API_URL) => ({ issuer, resource: API_URL, tokens: { access_token: ACCESS_TOKEN, token_type: 'Bearer', expires_in: 600 } });
  const input = { name: 'laptop', scopes: ['tasks:read' as const] };
  const respond = (status: number, body: unknown, contentType = 'application/json') =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });
  const issuedBody = () => {
    const selector = 'c'.repeat(24);
    const now = new Date().toISOString();
    return {
      ok: true,
      data: {
        token: {
          id: encodePublicId('tok', crypto.randomUUID()), name: 'laptop', kind: 'personal', displayPrefix: apiTokenDisplayPrefix('live', selector), scopes: ['tasks:read'],
          projectAccess: { mode: 'all_including_future' }, agent: null, createdAt: now, expiresAt: now, lastUsedAt: null, revokedAt: null, rotatedFromId: null,
        },
        secret: formatApiToken({ env: 'live', selector, secret: 'd'.repeat(43) }),
      },
    };
  };
  const recordingFetch = (answer: (init: RequestInit | undefined) => Promise<Response>) => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchImpl: typeof fetch = async (url, init) => {
      calls.push({ url: String(url), init });
      return answer(init);
    };
    return { calls, fetchImpl };
  };
  const call = (fetchImpl: typeof fetch, signal?: AbortSignal, issuer?: string) =>
    selfIssueToken({ apiUrl: API_URL, grant: grant(issuer), input, headers: { 'Taskoid-Source': 'cli' } }, fetchImpl, signal);

  it('posts the contract body with the grant bearer, refuses redirects and returns the issued token', async () => {
    const body = issuedBody();
    const { calls, fetchImpl } = recordingFetch(async () => respond(200, body));
    const result = await call(fetchImpl, new AbortController().signal);
    expect(result).toEqual({ ok: true, value: body.data });
    expect(calls).toHaveLength(1);
    const [sent] = calls;
    expect(sent?.url).toBe(`${API_URL}/api/v1/tokens/self-issue`);
    expect(sent?.init).toMatchObject({ method: 'POST', redirect: 'error', body: JSON.stringify(input) });
    expect(sent?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(sent?.init?.headers).get('authorization')).toBe(`Bearer ${ACCESS_TOKEN}`);
    expect(new Headers(sent?.init?.headers).get('content-type')).toBe('application/json');
    expect(new Headers(sent?.init?.headers).get('taskoid-source')).toBe('cli');
  });

  it('never sends the access token to an API origin the grant was not issued for', async () => {
    const { calls, fetchImpl } = recordingFetch(async () => respond(200, issuedBody()));
    const result = await call(fetchImpl, undefined, 'http://127.0.0.1:46998');
    expect(result.ok ? null : result.error.code).toBe('unauthorized');
    expect(calls).toEqual([]);
  });

  it('forwards the server problem with its code and detail', async () => {
    const problem = toProblem(notFound('Project not found'), { instance: '/api/v1/tokens/self-issue', requestId: 'req-server' });
    const { fetchImpl } = recordingFetch(async () => respond(404, problem, 'application/problem+json'));
    const result = await call(fetchImpl);
    expect(result.ok ? null : { code: result.error.code, message: result.error.message }).toEqual({ code: 'not_found', message: 'Project not found' });
  });

  it.each([
    ['a body outside the contract', () => respond(200, { ok: true, data: { secret: 'nope' } })],
    ['a non-problem error', () => respond(502, { error: 'bad gateway' })],
    ['a non-JSON answer', () => new Response('<html>', { status: 200 })],
  ])('maps %s to unavailable', async (_label, answer) => {
    const { fetchImpl } = recordingFetch(async () => answer());
    const result = await call(fetchImpl);
    expect(result.ok ? null : result.error.code).toBe('unavailable');
    expect(result.ok ? '' : result.error.message).toContain('does not match the contract');
  });

  it('stops on cancellation and reports no answer instead of a token', async () => {
    const controller = new AbortController();
    const { calls, fetchImpl } = recordingFetch((init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('aborted', 'AbortError'));
      });
      controller.abort();
    }));
    const result = await call(fetchImpl, controller.signal);
    expect(calls).toHaveLength(1);
    expect(result.ok ? null : { code: result.error.code, message: result.error.message })
      .toEqual({ code: 'unavailable', message: `Could not get an answer from ${API_URL}/api/v1/tokens/self-issue` });
  });
});

it.each([
  ['browser', ['--no-browser']],
  ['device', ['--device']],
] as const)('self-issue --save preserves its sole output when the %s save lock times out', async (_kind, mode) => {
  await boot();
  server.deviceSteps = ['approve'];
  const before = storeSession();
  const lock = join(configDir(), 'oauth-refresh.lock');
  const holder = 'fixture-other-owner';
  writeFileSync(lock, holder);
  const preload = loginLockPreload(join(home, 'expire-save-lock.mjs'), true);
  const result = await cli([
    '--json', 'token', 'create', '--self-issue', ...mode, '--save', '--name', 'fixture', '--scope', 'tasks:read',
  ], actAsBrowser(), { preload });
  expect(result.code).toBe(8);
  expect(result.signal).toBeNull();
  const issued = issuedSchema.parse(JSON.parse(result.stdout));
  expect(issued.data).toMatchObject({ saved: false, workspace: null });
  expect(result.stdout.split(issued.data.secret)).toHaveLength(2);
  expect(result.stderr).toContain('lock-wait');
  expect(result.stderr).toContain('was not stored as the credential');
  expect(result.stderr).not.toContain(issued.data.secret);
  expect(server.issuedPats()).toEqual([issued.data.secret]);
  expect(server.seen.filter((request) => request.path === '/api/v1/tokens/self-issue')).toHaveLength(1);
  expect(readFileSync(configPath(), 'utf8')).toBe(before);
  expect(readFileSync(lock, 'utf8')).toBe(holder);
  expect(storedProfile()?.oauth ?? null).toBeNull();
  expect(revokedHints()).toEqual([]);
  const spent = selfIssueBody()?.authorization;
  if (spent === undefined) throw new Error('Fixture issued no one-shot authorization');
  const checkSpent = await fetch(`${server.origin}/api/me`, { headers: { authorization: spent } });
  expect(checkSpent.status).toBe(401);
  await checkSpent.text();
  expect(result.stdout + result.stderr).not.toMatch(RAW_OAUTH_TOKEN);
}, 60_000);

it.each(['directory', 'rename'] as const)('self-issue preserves its sole PAT output after %s sync uncertainty', async (failure) => {
  await boot();
  storeSession();
  const result = await cli(['--json', 'token', 'create', '--self-issue', '--no-browser', '--save', '--name', 'fixture', '--scope', 'tasks:read'], actAsBrowser(), {
    preload: publicationPreload(join(home, 'pat-publication-fault.mjs'), failure),
  });
  expect(result.code).toBe(10);
  const issued = z.object({ ok: z.literal(true), data: z.object({ secret: z.string(), saved: z.boolean().nullable(), publication: z.string(), durability: z.literal('unconfirmed') }).loose() }).parse(JSON.parse(result.stdout));
  expect(issued.data.saved).toBe(failure === 'directory' ? true : null);
  expect(issued.data.publication).toBe(failure === 'directory' ? 'visible-uncertain' : 'unknown');
  expect(storedProfile()?.token).toBe(issued.data.secret);
  expect(result.stdout.split(issued.data.secret)).toHaveLength(2);
  expect(result.stderr).not.toContain(issued.data.secret);
  expect(server.issuedPats()).toEqual([issued.data.secret]);
  expect(revokedHints()).toEqual([]);
}, 60_000);

it.each(['SIGINT', 'timeout'] as const)('device OAuth login at its save lock handles %s without changing the holder', async (outcome) => {
  await boot();
  server.deviceSteps = ['approve'];
  const before = storeSession();
  const lock = join(configDir(), 'oauth-refresh.lock');
  writeFileSync(lock, 'fixture-holder');
  let signalled = false;
  const result = await cli(['--json', 'login', '--device'], (text, child) => {
    if (outcome !== 'SIGINT' || signalled || !text.includes('lock-wait')) return;
    signalled = true;
    child.kill('SIGINT');
  }, { preload: loginLockPreload(join(home, 'device-save-lock.mjs'), outcome === 'timeout') });
  expect(result.code).toBe(outcome === 'SIGINT' ? 130 : 8);
  expect(result.signal).toBeNull();
  const problem = failureSchema.parse(JSON.parse(result.stdout));
  expect(problem.code).toBe(outcome === 'SIGINT' ? 'unauthorized' : 'unavailable');
  expect(result.stderr).toContain('lock-wait');
  expect(readFileSync(configPath(), 'utf8')).toBe(before);
  expect(readFileSync(lock, 'utf8')).toBe('fixture-holder');
  expect(revokedHints()).toEqual(['refresh_token', 'access_token']);
  expect(result.stdout + result.stderr).not.toMatch(RAW_OAUTH_TOKEN);
}, 60_000);
