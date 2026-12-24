import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';

import { serve } from '@hono/node-server';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';
import { TOGETHER_SIGN_IN_PATH } from '#adapters/auth/together-plugin.js';
import * as schema from '#adapters/db/schema.js';

import { testDatabase } from '../../scripts/test-database.js';
import { buildApp } from './app.js';
import { trustedProxyMatcher } from './auth-network.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { nativePublicFetch } from './native-ingress.js';

const APP = 'https://taskoid.example';
const UNREACHABLE_ISSUER = 'https://127.0.0.1:1';
const SIGN_IN = BETTER_AUTH_API_PATH_PATTERN.replace('/*', TOGETHER_SIGN_IN_PATH);

const database = testDatabase('taskoid_ingress_itest');
const pool = database.guard(new pg.Pool({ connectionString: database.url }));
const db = drizzle(pool, { schema });
const closers: (() => Promise<void>)[] = [];

const listen = async (trustedProxies: string): Promise<string> => {
  const env = parseEnv({
    DB_DRIVER: 'node-postgres',
    APP_BASE_URL: APP,
    SECURE_COOKIES: 'true',
    BETTER_AUTH_SECRET: 'fixture-secret-of-at-least-thirty-two-characters',
    AUTH_RATE_LIMIT: 'on',
    AUTH_TRUSTED_PROXIES: trustedProxies,
    SIGN_IN_POLICY: 'together-only',
    TENANT_CREATION: 'closed',
    TOGETHER_OIDC_ISSUER: UNREACHABLE_ISSUER,
    TOGETHER_OIDC_CLIENT_ID: 'taskoid-owner-instance',
    TOGETHER_OIDC_CLIENT_SECRET: 'fixture-client-secret-value',
    TOGETHER_OIDC_OWNER_SUBJECT: 'mock-subject',
    TOGETHER_OIDC_OWNER_USER_ID: 'owner-fixture',
    TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
  });
  if (!env.success) throw env.error;
  const app = buildApp(createDeps({ ...env.data, APP_BASE_URL: APP }, { db }));
  const server = serve({ fetch: nativePublicFetch(app.fetch, false, trustedProxyMatcher(env.data.AUTH_TRUSTED_PROXIES)), port: 0, hostname: '127.0.0.1' });
  if (!server.listening) await once(server, 'listening');
  closers.push(async () => {
    server.close();
    await once(server, 'close');
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The listener has no port');
  return `http://127.0.0.1:${address.port}`;
};

const startSignIn = async (origin: string, forwardedFor: string): Promise<void> => {
  const response = await fetch(`${origin}${SIGN_IN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', connection: 'close', origin: APP, 'x-forwarded-for': forwardedFor },
    body: JSON.stringify({ callbackURL: '/app' }),
  });
  await response.text();
  expect(response.status).not.toBe(404);
};

const signInBuckets = async (): Promise<string[]> => {
  const { rows } = await pool.query('SELECT key FROM rate_limit ORDER BY key');
  const suffix = `|${TOGETHER_SIGN_IN_PATH}`;
  return z.array(z.object({ key: z.string() })).parse(rows).flatMap(({ key }) => (key.endsWith(suffix) ? [key.slice(0, -suffix.length)] : []));
};

beforeAll(async () => {
  await database.create();
  await migrate(db, { migrationsFolder: 'server/drizzle' });
});

beforeEach(async () => {
  await pool.query('DELETE FROM rate_limit');
});

afterEach(async () => {
  await Promise.all(closers.splice(0).map(async (close) => close()));
});

afterAll(async () => {
  await pool.end();
  await database.drop();
});

describe('sign-in rate limiting behind a trusted ingress subnet', () => {
  it('counts each client the ingress reports, ignoring the prefix the client wrote', async () => {
    const origin = await listen('127.0.0.0/8');
    await startSignIn(origin, '203.0.113.5');
    await startSignIn(origin, '198.51.100.1, 203.0.113.5');
    await startSignIn(origin, '203.0.113.6, 127.0.0.9');
    expect(await signInBuckets()).toEqual(['203.0.113.5', '203.0.113.6']);
  });

  it('counts an untrusted peer as itself however it rotates X-Forwarded-For', async () => {
    const origin = await listen('10.42.0.0/16');
    for (const spoofed of ['203.0.113.5', '203.0.113.6', '10.42.0.7']) await startSignIn(origin, spoofed);
    expect(await signInBuckets()).toEqual(['127.0.0.1']);
  });
});

describe('pnpm run smoke:remote in attest mode', () => {
  it('attests a running together-only server without signing in', async () => {
    const origin = await listen('10.42.0.0/16');
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', 'scripts/smoke-remote.ts'], {
      env: { ...process.env, BASE_URL: origin, SMOKE_MODE: 'attest', EXPECTED_SHA: '', EXPECTED_VERSION: '' },
    });
    expect(stdout).toContain('smoke:remote attest: PASS (9 checks)');
    expect(await signInBuckets()).toEqual([]);
  }, 60_000);
});
