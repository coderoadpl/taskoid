import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { formatApiToken } from '@taskoid/domain';
import { afterEach, expect, it } from 'vitest';
import { z } from 'zod';

const loginLockPreload = (file: string, expire: boolean, extra = ''): string => {
  writeFileSync(file, String.raw`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const write = fs.writeFileSync;
const stat = fs.statSync;
const wall = Date.now.bind(Date);
const monotonic = performance.now.bind(performance);
let offset = 0;
let marked = false;
Date.now = () => wall() + offset;
Object.defineProperty(performance, 'now', { configurable: true, value: () => monotonic() + offset });
fs.statSync = function (path, ...args) {
  const result = stat.call(fs, path, ...args);
  if (!String(path).endsWith('oauth-refresh.lock')) return result;
  return new Proxy(result, { get(target, key, receiver) {
    return key === 'mtimeMs' ? Date.now() : Reflect.get(target, key, receiver);
  } });
};
fs.writeFileSync = function (path, ...args) {
  try { return write.call(fs, path, ...args); }
  catch (error) {
    if (!marked && String(path).endsWith('oauth-refresh.lock') && error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      marked = true;
      process.stderr.write('lock-wait\n');
      if (${String(expire)}) offset = 20000;
    }
    throw error;
  }
};
syncBuiltinESMExports();
${extra}
`);
  return file;
};


const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsxLoader = pathToFileURL(createRequire(join(rootDir, 'package.json')).resolve('tsx')).href;
const ORIGIN = 'http://127.0.0.1:46317';
const PAT = formatApiToken({ env: 'test', selector: 'a'.repeat(24), secret: 'b'.repeat(43) });
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const authFixture = String.raw`
globalThis.fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === '/api/auth/sign-in/email') {
    return new Response(JSON.stringify({ token: 'fixture-new-session' }), {
      headers: { 'content-type': 'application/json', 'set-auth-token': 'fixture-new-session' },
    });
  }
  if (url.pathname === '/api/auth/magic-link/verify') {
    return new Response(null, { status: 302, headers: { 'set-auth-token': 'fixture-new-session' } });
  }
  if (url.pathname === '/api/me') {
    return new Response(JSON.stringify({ ok: true, data: {
      userId: 'fixture-user', email: 'owner@example.test', name: 'Owner', emailVerified: true,
      tenant: { id: 'fixture-tenant', slug: 'acme', name: 'Acme', staffRole: 'owner', memberId: 'fixture-member' },
    } }), { headers: { 'content-type': 'application/json' } });
  }
  throw new Error('Unexpected auth fixture route');
};
`;

it.each([
  ['password', 'timeout'], ['password', 'SIGINT'],
  ['PAT env', 'timeout'], ['PAT env', 'SIGINT'],
  ['PAT file', 'timeout'], ['PAT file', 'SIGINT'],
  ['PAT stdin', 'timeout'], ['PAT stdin', 'SIGINT'],
  ['magic link', 'timeout'], ['magic link', 'SIGINT'],
] as const)('%s login at a contested save lock handles %s safely', async (kind, outcome) => {
  const home = mkdtempSync(join(tmpdir(), 'taskoid-login-save-lock-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const configDir = join(home, '.config', 'taskoid');
  mkdirSync(configDir, { recursive: true });
  const configPath = join(configDir, 'config.json');
  const before = JSON.stringify({ version: 2, currentOrigin: ORIGIN, profiles: { [ORIGIN]: { token: 'fixture-kept-session', tenant: 'acme' } } });
  writeFileSync(configPath, before, { mode: 0o600 });
  const lock = join(configDir, 'oauth-refresh.lock');
  writeFileSync(lock, 'fixture-holder');
  const tokenFile = join(home, 'fixture-token');
  if (kind === 'PAT file') writeFileSync(tokenFile, `${PAT}\n`, { mode: 0o600 });
  const args = kind === 'password' ? ['login', '--email', 'owner@example.test', '--password', 'fixture-password']
    : kind === 'PAT env' ? ['login', '--token-env', 'FIXTURE_TASKOID_TOKEN']
      : kind === 'PAT file' ? ['login', '--token-file', tokenFile]
        : kind === 'PAT stdin' ? ['login', '--token', '-']
          : ['login-link', '--email', 'owner@example.test', '--link', `${ORIGIN}/api/auth/magic-link/verify?token=fixture`];
  const preload = loginLockPreload(join(home, 'auth-and-lock.mjs'), outcome === 'timeout', authFixture);
  const child = spawn(process.execPath, ['--import', tsxLoader, '--import', pathToFileURL(preload).href, join(rootDir, 'packages/cli/src/main.ts'), '--json', ...args], {
    cwd: home,
    env: {
      ...process.env, HOME: home, TASKOID_ORIGIN: ORIGIN, TASKOID_API_URL: undefined,
      TASKOID_WORKSPACE: undefined, TASKOID_TENANT: undefined, TASKOID_TRANSPORT: undefined,
      FIXTURE_TASKOID_TOKEN: kind === 'PAT env' ? PAT : undefined,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let sent = false;
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
    if (outcome === 'SIGINT' && !sent && stderr.includes('lock-wait')) {
      sent = true;
      child.kill('SIGINT');
    }
  });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => { resolve({ code, signal }); });
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await done;
  });
  child.stdin.end(kind === 'PAT stdin' ? `${PAT}\n` : '');
  const result = await done;
  expect(stderr).toContain('lock-wait');
  expect(readFileSync(configPath, 'utf8')).toBe(before);
  expect(readFileSync(lock, 'utf8')).toBe('fixture-holder');
  expect(stdout + stderr).not.toContain(PAT);
  expect(stdout + stderr).not.toContain('fixture-new-session');
  if (outcome === 'timeout') {
    expect(result.code).toBe(8);
    expect(result.signal).toBeNull();
    expect(z.object({ ok: z.literal(false), code: z.literal('unavailable') }).loose().parse(JSON.parse(stdout))).toMatchObject({ code: 'unavailable' });
  } else {
    expect(result.signal === 'SIGINT' || result.code === 130).toBe(true);
    expect(stdout).toBe('');
  }
}, 60_000);
