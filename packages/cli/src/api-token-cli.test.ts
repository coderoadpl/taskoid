import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { toProblem, type ApiTokenWire } from '@taskoid/contract';
import { appError, formatApiToken } from '@taskoid/domain';

import { readApiTokenSecret, tokenCreateInput, tokenListLines, tokenRotateInput, type TokenSecretSource } from './api-token-cli.js';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsxLoader = pathToFileURL(createRequire(join(rootDir, 'package.json')).resolve('tsx')).href;

const SECRET = formatApiToken({ env: 'test', selector: 'a1b2c3d4e5f6a1b2c3d4e5f6', secret: 'S'.repeat(43) });
const REVOKED = formatApiToken({ env: 'test', selector: 'ffffffffffffffffffffffff', secret: 'R'.repeat(43) });
const ISSUED = formatApiToken({ env: 'test', selector: '0123456789abcdef01234567', secret: 'N'.repeat(43) });
const SESSION = 'session-token-for-the-cli-test';
const API_TOKEN_IN_TEXT = /taskoid_(live|test|self)_v1_[0-9a-f]{24}_/;
const TOKEN_ID = 'tok_01j0000000e008000000000001';

const wire = (overrides: Partial<ApiTokenWire> = {}): ApiTokenWire => ({
  id: TOKEN_ID, name: 'Laptop', kind: 'personal', displayPrefix: 'taskoid_test_v1_a1b2c3…', scopes: ['tasks:read'],
  projectAccess: { mode: 'all_including_future' }, agent: null, createdAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-03-01T00:00:00.000Z',
  lastUsedAt: null, revokedAt: null, rotatedFromId: null, ...overrides,
});

interface Seen { method: string; path: string; authorization: string | undefined; body: unknown }

const readBody = (request: IncomingMessage) => new Promise<unknown>((resolve) => {
  let text = '';
  request.on('data', (chunk: Buffer) => { text += chunk.toString('utf8'); });
  request.on('end', () => resolve(text === '' ? undefined : JSON.parse(text)));
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

let seen: Seen[];
let port: number;
let home: string;

beforeEach(async () => {
  seen = [];
  home = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-token-cli-')));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const server: Server = createServer((request, response) => {
    void readBody(request).then((body) => {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      seen.push({ method: request.method ?? '', path, authorization: request.headers.authorization, body });
      const send = (status: number, payload: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(payload));
      };
      const problem = (code: 'unauthorized' | 'forbidden', status: number) =>
        send(status, toProblem(appError(code, code === 'unauthorized' ? 'Sign in first' : 'Tokens cannot manage tokens'), { instance: path, requestId: 'req-1' }));
      if (path === '/api/me') {
        if (request.headers.authorization === `Bearer ${REVOKED}`) return problem('unauthorized', 401);
        return send(200, { ok: true, data: { userId: 'u1', email: 'owner@example.test', name: 'Owner', emailVerified: true, tenant: { id: 't1', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'm1' } } });
      }
      if (path.startsWith('/api/v1/tokens') && request.headers.authorization !== `Bearer ${SESSION}`) return problem('forbidden', 403);
      if (path === '/api/v1/tokens' && request.method === 'GET') return send(200, { ok: true, data: { items: [wire(), wire({ id: 'tok_01j0000000e008000000000002', revokedAt: '2026-12-02T00:00:00.000Z' })] } });
      if (path === '/api/v1/tokens' || path.endsWith('/rotate')) return send(200, { ok: true, data: { token: wire(), secret: ISSUED } });
      if (path.endsWith('/revoke')) return send(200, { ok: true, data: { token: wire({ revokedAt: '2026-12-19T00:00:00.000Z' }) } });
      if (path === '/api/auth/sign-out') return send(200, { success: true });
      return send(404, toProblem(appError('not_found', 'no route'), { instance: path, requestId: 'req-1' }));
    });
  });
  port = await new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => {
    const address: AddressInfo | string | null = server.address();
    resolve(typeof address === 'object' && address !== null ? address.port : 0);
  }));
  cleanups.push(() => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }));
});

const origin = () => `http://127.0.0.1:${String(port)}`;
const configPath = () => join(home, '.config', 'taskoid', 'config.json');

const storeSession = (token: string) => {
  mkdirSync(join(home, '.config', 'taskoid'), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({ version: 2, currentOrigin: origin(), profiles: { [origin()]: { token, tenant: 'acme' } } }), { mode: 0o600 });
};

const cli = (args: string[], { stdin, env = {} }: { stdin?: string; env?: Record<string, string> } = {}) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', tsxLoader, join(rootDir, 'packages/cli/src/main.ts'), ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, TASKOID_ORIGIN: origin(), TASKOID_API_URL: undefined, TASKOID_WORKSPACE: undefined, TASKOID_TENANT: undefined, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(stdin ?? '');
  });

const storedProfile = () => z.object({ profiles: z.record(z.string(), z.object({ token: z.string().nullable(), tenant: z.string().nullable() })) })
  .parse(JSON.parse(readFileSync(configPath(), 'utf8'))).profiles[origin()];

describe('taskoid login --token', { timeout: 60_000 }, () => {
  it('SEC-36: reads the token from stdin, sends it as a bearer and never prints it', async () => {
    const run = await cli(['--json', 'login', '--token'], { stdin: `${SECRET}\n` });
    expect(run.code).toBe(0);
    expect(seen.map((request) => [request.path, request.authorization])).toEqual([['/api/me', `Bearer ${SECRET}`]]);
    expect(JSON.parse(run.stdout)).toEqual({ ok: true, data: { signedIn: true, email: 'owner@example.test', workspace: 'acme', tokenPrefix: 'taskoid_test_v1_a1b2c3…' } });
    expect(run.stdout + run.stderr).not.toContain(SECRET);
    expect(storedProfile()).toEqual({ token: SECRET, tenant: 'acme' });
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
  });

  it('reads the token from a named environment variable or a file', async () => {
    const fromEnv = await cli(['login', '--token-env', 'MY_TASKOID_TOKEN'], { env: { MY_TASKOID_TOKEN: SECRET } });
    expect(fromEnv.code).toBe(0);
    expect(fromEnv.stdout).toContain('signed in as owner@example.test with API token taskoid_test_v1_a1b2c3…');
    const file = join(home, 'token.txt');
    writeFileSync(file, SECRET, { mode: 0o600 });
    expect((await cli(['--json', 'login', '--token-file', file])).code).toBe(0);
    expect(seen.map((request) => request.authorization)).toEqual([`Bearer ${SECRET}`, `Bearer ${SECRET}`]);
  });

  it('SEC-36: refuses a token passed as an argument without echoing or sending it', async () => {
    const run = await cli(['--json', 'login', '--token', SECRET]);
    expect(run.code).toBe(2);
    expect(z.object({ code: z.string() }).parse(JSON.parse(run.stdout)).code).toBe('validation');
    expect(run.stdout + run.stderr).not.toContain(SECRET);
    expect(seen).toEqual([]);
  });

  it('rejects a malformed value without echoing it', async () => {
    const run = await cli(['login', '--token'], { stdin: 'taskoid_test_v1_not-a-real-token' });
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('not a Taskoid API token');
    expect(run.stdout + run.stderr).not.toContain('not-a-real-token');
    expect(seen).toEqual([]);
  });

  it('SEC-37: a revoked token is refused and nothing is stored', async () => {
    const run = await cli(['--json', 'login', '--token'], { stdin: REVOKED });
    expect(run.code).toBe(3);
    expect(run.stdout + run.stderr).not.toContain(REVOKED);
    expect(() => readFileSync(configPath(), 'utf8')).toThrow();
  });

  it('logout drops a stored API token without a session sign-out call', async () => {
    storeSession(SECRET);
    const run = await cli(['--json', 'logout']);
    expect(JSON.parse(run.stdout)).toEqual({ ok: true, data: { loggedOut: true } });
    expect(seen).toEqual([]);
    expect(storedProfile()?.token).toBeNull();
  });
});

describe('taskoid token', { timeout: 60_000 }, () => {
  it('lists tokens with status and never a secret', async () => {
    storeSession(SESSION);
    const run = await cli(['token', 'list']);
    expect(run.code).toBe(0);
    const lines = run.stdout.trim().split('\n');
    expect(lines[0]).toContain(`${TOKEN_ID}\ttaskoid_test_v1_a1b2c3…\tLaptop\tactive\ttasks:read\tall projects`);
    expect(lines[1]).toContain('\trevoked\t');
    expect(run.stdout).not.toMatch(API_TOKEN_IN_TEXT);
  });

  it('SEC-30: create prints the secret once on stdout and the warning on stderr', async () => {
    storeSession(SESSION);
    const run = await cli(['--quiet', 'token', 'create', '--name', 'Agent', '--scope', 'tasks:read,tasks:create', '--expires-in-days', '30']);
    expect(run.code).toBe(0);
    expect(run.stdout.trim()).toBe(ISSUED);
    expect(run.stderr).toContain('only time Taskoid shows this token');
    expect(run.stderr).not.toContain(ISSUED);
    expect(seen.at(-1)).toMatchObject({ method: 'POST', path: '/api/v1/tokens', authorization: `Bearer ${SESSION}`, body: {
      name: 'Agent', scopes: ['tasks:read', 'tasks:create'], projectAccess: { mode: 'all_including_future' }, expiresInDays: 30,
    } });
  });

  it('a token cannot manage tokens, and the error carries no secret', async () => {
    storeSession(SECRET);
    const run = await cli(['--json', 'token', 'create', '--name', 'Escalate', '--scope', 'tasks:read']);
    expect(run.code).toBe(4);
    expect(z.object({ code: z.string() }).parse(JSON.parse(run.stdout)).code).toBe('forbidden');
    expect(run.stdout + run.stderr).not.toContain(SECRET);
  });

  it('SEC-33: rotate --compromised revokes at once and revoke sends the reason', async () => {
    storeSession(SESSION);
    const rotated = await cli(['--json', 'token', 'rotate', TOKEN_ID, '--compromised']);
    expect(z.object({ data: z.object({ secret: z.string() }) }).parse(JSON.parse(rotated.stdout)).data.secret).toBe(ISSUED);
    expect(seen.at(-1)).toMatchObject({ path: `/api/v1/tokens/${TOKEN_ID}/rotate`, body: { compromised: true } });
    const revoked = await cli(['token', 'revoke', TOKEN_ID, '--reason', 'lost laptop']);
    expect(revoked.stdout).toContain(`revoked ${TOKEN_ID}`);
    expect(seen.at(-1)).toMatchObject({ path: `/api/v1/tokens/${TOKEN_ID}/revoke`, body: { reason: 'lost laptop' } });
    const invalid = await cli(['--json', 'token', 'revoke', 'not-a-token-id']);
    expect(invalid.code).toBe(2);
  });
});

describe('API token CLI input', () => {
  const source = (overrides: Partial<TokenSecretSource>): TokenSecretSource => ({
    token: undefined, tokenFile: undefined, tokenEnv: undefined, env: {}, stdin: { isTTY: false, read: () => '' }, ...overrides,
  });

  it('refuses a terminal stdin, two sources and an empty source', () => {
    expect(readApiTokenSecret(source({ token: true, stdin: { isTTY: true, read: () => SECRET } }))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(readApiTokenSecret(source({ token: true, tokenEnv: 'X' }))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(readApiTokenSecret(source({ tokenEnv: 'MISSING' }))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(readApiTokenSecret(source({ tokenFile: join(tmpdir(), 'taskoid-no-such-token-file') }))).toMatchObject({ ok: false, error: { message: 'Could not read the API token' } });
    expect(readApiTokenSecret(source({ token: '-', stdin: { isTTY: false, read: () => ` ${SECRET} ` } }))).toEqual({ ok: true, value: { secret: SECRET, prefix: 'taskoid_test_v1_a1b2c3…' } });
  });

  it('builds listed access, agent and rotate inputs through the contract', () => {
    expect(tokenCreateInput({ name: 'A', scope: ['tasks:read'], agentKind: 'codex', agentHost: 'mac-mini' }, ['prj_01j0000000e008000000000001'])).toEqual({ ok: true, value: {
      name: 'A', scopes: ['tasks:read'], projectAccess: { mode: 'listed', projectIds: ['prj_01j0000000e008000000000001'] }, agent: { kind: 'codex', host: 'mac-mini' },
    } });
    expect(tokenCreateInput({ name: 'A', scope: ['tasks:everything'] }, [])).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(tokenRotateInput({ overlapSeconds: '60', scope: ['tasks:read'] })).toEqual({ ok: true, value: { scopes: ['tasks:read'], overlapSeconds: 60 } });
    expect(tokenListLines([], new Date())).toBe('no API tokens');
    expect(tokenListLines([wire({ expiresAt: '2026-01-01T00:00:00.000Z' })], new Date('2026-12-19T00:00:00.000Z'))).toContain('\texpired\t');
  });
});
