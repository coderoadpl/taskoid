import { createHash, randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';
import { OAUTH_REFRESH_RETRY_GRACE_SECONDS } from '#core/usecases/oauth-server.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { MCP_PATH } from './mcp-path.js';

const database = `taskoid_oauth_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('OAuth integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });
const APP = 'http://localhost:46317';
const REDIRECT = 'http://127.0.0.1:53682/callback';
const VERIFIER = `verifier-${'x'.repeat(40)}`;
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

type App = ReturnType<typeof buildApp>;
interface Account { session: string; slug: string; userId: string }

let app: App | undefined;
let graceOffApp: App | undefined;
let alice: Account | undefined;
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const required = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} is not ready`);
  return value;
};

const request = (path: string, init: RequestInit = {}) => required(app, 'app').request(`${APP}${path}`, init);

const signUp = async (name: string): Promise<Account> => {
  const response = await required(app, 'app').request(emailAuthRequest(APP, 'signUp', {
    email: `${randomUUID()}@example.test`, name, password: 'oauth-test-password',
  }));
  const parsed = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await response.json());
  const workspace = z.object({ slug: z.string() }).parse(
    (await pool.query('SELECT slug FROM tenants WHERE id = $1', [`personal-${parsed.user.id}`])).rows[0],
  );
  return { session: parsed.token, slug: workspace.slug, userId: parsed.user.id };
};

const authorizeParams = (overrides: Record<string, string | null> = {}) => {
  const params = new URLSearchParams();
  const fields: Record<string, string | null> = {
    client_id: 'taskoid-cli', redirect_uri: REDIRECT, response_type: 'code', state: 'state-1', code_challenge: CHALLENGE,
    code_challenge_method: 'S256', scope: 'projects:read tasks:read', resource: APP, ...overrides,
  };
  for (const [name, value] of Object.entries(fields)) if (value !== null) params.set(name, value);
  return params;
};

const consent = (account: Account, params: URLSearchParams, headers: Record<string, string> = {}) =>
  request('/oauth/authorize', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${account.session}`, origin: APP, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded', ...headers,
    },
    body: params.toString(),
  });

const location = (response: Response): URL => new URL(response.headers.get('location') ?? '', APP);

const authorize = async (overrides: Record<string, string | null> = {}): Promise<string> => {
  const account = required(alice, 'alice');
  const params = authorizeParams(overrides);
  params.set('decision', 'approve');
  params.set('workspace', account.slug);
  const response = await consent(account, params);
  expect(response.status).toBe(302);
  const target = location(response);
  expect(target.searchParams.get('state')).toBe(params.get('state'));
  expect(target.searchParams.get('iss')).toBe(APP);
  return target.searchParams.get('code') ?? '';
};

const form = (path: string, fields: Record<string, string>) =>
  request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

const tokenSchema = z.object({ access_token: z.string(), refresh_token: z.string(), token_type: z.literal('Bearer'), expires_in: z.number(), scope: z.string() });
const errorSchema = z.object({ error: z.string() });

const exchange = (code: string, overrides: Record<string, string> = {}) =>
  form('/oauth/token', { grant_type: 'authorization_code', client_id: 'taskoid-cli', code, code_verifier: VERIFIER, redirect_uri: REDIRECT, ...overrides });

const refresh = (refreshToken: string, overrides: Record<string, string> = {}) =>
  form('/oauth/token', { grant_type: 'refresh_token', client_id: 'taskoid-cli', refresh_token: refreshToken, ...overrides });

const tokens = async (overrides: Record<string, string | null> = {}) => {
  const response = await exchange(await authorize(overrides));
  expect(response.status).toBe(200);
  return tokenSchema.parse(await response.json());
};

const oauthError = async (response: Response) => errorSchema.parse(await response.json()).error;

const rotate = async (refreshToken: string, overrides: Record<string, string> = {}) => {
  const response = await refresh(refreshToken, overrides);
  expect(response.status).toBe(200);
  return tokenSchema.parse(await response.json());
};

const selectorOf = (raw: string): string => required(raw.split('_')[1], 'selector');

const withGraceOff = async <T>(action: () => T): Promise<Awaited<T>> => {
  const graceOnApp = app;
  app = graceOffApp;
  try {
    return await action();
  } finally {
    app = graceOnApp;
  }
};

const successorLinks = async (pair: { access_token: string; refresh_token: string }) => {
  const result = await pool.query(`SELECT a.rotated_from_id AS access, r.rotated_from_id AS refresh, a.first_used_at
    FROM oauth_access_tokens a, oauth_refresh_tokens r WHERE a.selector = $1 AND r.selector = $2`,
  [selectorOf(pair.access_token), selectorOf(pair.refresh_token)]);
  return z.object({ access: z.string().nullable(), refresh: z.string().nullable(), first_used_at: z.date().nullable() }).parse(result.rows[0]);
};

const liveSuccessors = async (refreshToken: string) => {
  const result = await pool.query(`SELECT
      (SELECT count(*)::int FROM oauth_access_tokens a WHERE a.rotated_from_id = p.id AND a.revoked_at IS NULL) AS access,
      (SELECT count(*)::int FROM oauth_refresh_tokens r WHERE r.rotated_from_id = p.id AND r.used_at IS NULL) AS refresh
    FROM oauth_refresh_tokens p WHERE p.selector = $1`, [selectorOf(refreshToken)]);
  return z.object({ access: z.number(), refresh: z.number() }).parse(result.rows[0]);
};

const whileLocked = async <T>(statement: string, selector: string, contender: () => T | Promise<T>, waiters = 1): Promise<T> => {
  const holder = await pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query(statement, [selector]);
    const pending = Promise.resolve(contender());
    await vi.waitFor(async () => {
      const waiting = await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'", [database]);
      expect(waiting.rowCount).toBe(waiters);
    }, { timeout: 5_000, interval: 20 });
    await holder.query('COMMIT');
    return await pending;
  } catch (error) {
    await holder.query('ROLLBACK');
    throw error;
  } finally {
    holder.release();
  }
};

const projects = (accessToken: string) =>
  request('/api/v1/projects', { headers: { authorization: `Bearer ${accessToken}`, 'x-tenant': required(alice, 'alice').slug } });

const mcp = (accessToken: string | null) => request(MCP_PATH, {
  method: 'POST',
  headers: {
    'content-type': 'application/json', accept: 'application/json', 'x-tenant': required(alice, 'alice').slug,
    ...(accessToken === null ? {} : { authorization: `Bearer ${accessToken}` }),
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } }),
});

const grantOf = async (accessToken: string) => {
  const selector = accessToken.split('_')[1];
  const result = await pool.query(
    'SELECT g.id, g.revoked_at, g.revoked_reason FROM oauth_grants g JOIN oauth_access_tokens a ON a.grant_id = g.id WHERE a.selector = $1', [selector],
  );
  return z.object({ id: z.string(), revoked_at: z.date().nullable(), revoked_reason: z.string().nullable() }).parse(result.rows[0]);
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const parsed = parseEnv({
    DATABASE_URL: base.href, DB_DRIVER: 'node-postgres', APP_BASE_URL: APP, APP_BASE_DOMAIN: 'localhost', AUTH_RATE_LIMIT: 'off',
    BETTER_AUTH_SECRET: 'oauth-integration-secret-at-least-32-characters',
    TOKEN_PEPPERS: '1:oauth-integration-pepper-at-least-32-chars',
    OAUTH_SERVER: 'on',
  });
  if (!parsed.success) throw parsed.error;
  const appWith = (grace: 'off' | 'on') => buildApp(createDeps(
    { ...parsed.data, APP_BASE_URL: APP, OAUTH_REFRESH_RETRY_GRACE: grace }, { db, email: { sendMail: async () => {} } },
  ));
  app = appWith('on');
  graceOffApp = appWith('off');
  alice = await signUp('Alice');
}, 60_000);

afterAll(async () => {
  try {
    closing = true;
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

describe('migration 0034', () => {
  it('seeds the first-party public clients with pinned redirects', async () => {
    const result = await pool.query('SELECT client_id, redirect_uris, resources FROM oauth_clients ORDER BY client_id');
    expect(result.rows).toEqual([
      { client_id: 'taskoid-apple', redirect_uris: ['taskoid://oauth/callback'], resources: ['api', 'mcp'] },
      { client_id: 'taskoid-cli', redirect_uris: ['http://127.0.0.1/callback', 'http://[::1]/callback'], resources: ['api', 'mcp'] },
    ]);
  });

  it('stores only digests of codes, access and refresh tokens', async () => {
    const code = await authorize();
    const issued = tokenSchema.parse(await (await exchange(code)).json());
    for (const table of ['oauth_authorization_codes', 'oauth_access_tokens', 'oauth_refresh_tokens']) {
      const columns = await pool.query('SELECT column_name FROM information_schema.columns WHERE table_name = $1', [table]);
      const names = columns.rows.map((row: unknown) => z.object({ column_name: z.string() }).parse(row).column_name);
      expect(names.filter((name) => name.includes('secret') || name.includes('token') || name === 'code')).toEqual(['secret_digest']);
    }
    const rows = await Promise.all(['oauth_authorization_codes', 'oauth_access_tokens', 'oauth_refresh_tokens', 'oauth_grants']
      .map(async (table) => (await pool.query(`SELECT row_to_json(t) AS row FROM ${table} t`)).rows));
    const dump = JSON.stringify(rows);
    for (const raw of [code, issued.access_token, issued.refresh_token]) expect(dump).not.toContain(raw.slice('tkac_'.length + 25));
  });

  it('rejects malformed digests, challenges, resources and empty scopes', async () => {
    const grant = await grantOf((await tokens()).access_token);
    await expect(pool.query("UPDATE oauth_access_tokens SET secret_digest = 'raw' WHERE grant_id = $1", [grant.id])).rejects.toThrow();
    await expect(pool.query("UPDATE oauth_authorization_codes SET code_challenge = 'plain' WHERE grant_id = $1", [grant.id])).rejects.toThrow();
    await expect(pool.query("UPDATE oauth_grants SET resource = 'https://evil.example' WHERE id = $1", [grant.id])).rejects.toThrow();
    await expect(pool.query("UPDATE oauth_refresh_tokens SET scopes = '{}' WHERE grant_id = $1", [grant.id])).rejects.toThrow();
    await expect(pool.query("UPDATE oauth_access_tokens SET expires_at = created_at WHERE grant_id = $1", [grant.id])).rejects.toThrow();
  });
});

describe('OAuth authorization endpoint', () => {
  it('publishes discovery metadata and points /mcp at it (SEC-47)', async () => {
    const metadata = z.object({ issuer: z.string(), code_challenge_methods_supported: z.array(z.string()) })
      .parse(await (await request('/.well-known/oauth-authorization-server')).json());
    expect(metadata).toEqual(expect.objectContaining({ issuer: APP, code_challenge_methods_supported: ['S256'] }));
    const challenge = await mcp(null);
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get('www-authenticate')).toContain(`resource_metadata="${APP}/.well-known/oauth-protected-resource/mcp"`);
    expect((await request('/oauth/register', { method: 'POST' })).status).toBe(404);
  });

  it('sends a visitor without a session to the login page (SEC-49)', async () => {
    const response = await request(`/oauth/authorize?${authorizeParams().toString()}`);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toMatch(/^\/login\?returnTo=/);
  });

  it('shows an unframeable consent page to a signed-in owner (SEC-48)', async () => {
    const response = await request(`/oauth/authorize?${authorizeParams().toString()}`, { headers: { authorization: `Bearer ${required(alice, 'alice').session}` } });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(await response.text()).toContain(`<option value="${required(alice, 'alice').slug}">`);
  });

  it('refuses a cross-site consent submission (SEC-48)', async () => {
    const params = authorizeParams();
    params.set('decision', 'approve');
    params.set('workspace', required(alice, 'alice').slug);
    const before = await pool.query('SELECT count(*)::int AS n FROM oauth_grants');
    expect((await consent(required(alice, 'alice'), params, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await consent(required(alice, 'alice'), params, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await pool.query('SELECT count(*)::int AS n FROM oauth_grants')).rows).toEqual(before.rows);
  });

  it.each([
    ['https://evil.example/callback'], ['http://127.0.0.1:53682/other'], ['http://localhost:53682/callback'], ['taskoid://oauth/callback'],
  ])('never redirects to the unregistered %s (SEC-44)', async (redirectUri) => {
    const response = await request(`/oauth/authorize?${authorizeParams({ redirect_uri: redirectUri }).toString()}`, {
      headers: { authorization: `Bearer ${required(alice, 'alice').session}` },
    });
    expect(response.status).toBe(400);
    expect(response.headers.get('location')).toBeNull();
  });

  it.each([
    [{ code_challenge_method: null }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: null }, 'invalid_request'],
    [{ resource: null }, 'invalid_target'],
    [{ scope: 'projects:read not-a-scope' }, 'invalid_scope'],
  ])('rejects %o through the registered redirect (SEC-40, SEC-42)', async (overrides, error) => {
    const response = await request(`/oauth/authorize?${authorizeParams(overrides).toString()}`, {
      headers: { authorization: `Bearer ${required(alice, 'alice').session}` },
    });
    expect(response.status).toBe(302);
    expect(location(response).searchParams.get('error')).toBe(error);
  });
});

describe('OAuth token endpoint', () => {
  it('exchanges a code for tokens that reach the API with their scopes', async () => {
    const issued = await tokens();
    expect(issued.scope).toBe('projects:read tasks:read');
    expect((await projects(issued.access_token)).status).toBe(200);
    const write = await request('/api/v1/projects', {
      method: 'POST',
      headers: { authorization: `Bearer ${issued.access_token}`, 'x-tenant': required(alice, 'alice').slug, 'content-type': 'application/json', origin: APP },
      body: JSON.stringify({ key: 'OAW', name: 'Write' }),
    });
    expect(write.status).toBe(403);
    expect((await request('/api/v1/tokens', { headers: { authorization: `Bearer ${issued.access_token}`, 'x-tenant': required(alice, 'alice').slug } })).status).toBe(403);
  });

  it('refuses a wrong PKCE verifier and burns the code (SEC-40)', async () => {
    const code = await authorize();
    const wrong = await exchange(code, { code_verifier: `other-${'y'.repeat(40)}` });
    expect(wrong.status).toBe(400);
    expect(await oauthError(wrong)).toBe('invalid_grant');
    expect(await oauthError(await exchange(code))).toBe('invalid_grant');
  });

  it('revokes the grant when a code is replayed (SEC-41)', async () => {
    const code = await authorize();
    const first = tokenSchema.parse(await (await exchange(code)).json());
    expect((await projects(first.access_token)).status).toBe(200);
    expect(await oauthError(await exchange(code))).toBe('invalid_grant');
    expect(await grantOf(first.access_token)).toMatchObject({ revoked_reason: 'code_replay' });
    expect((await projects(first.access_token)).status).toBe(401);
    expect(await oauthError(await refresh(first.refresh_token))).toBe('invalid_grant');
  });

  it('refuses a mismatched redirect, client or resource and confidential credentials', async () => {
    expect(await oauthError(await exchange(await authorize(), { redirect_uri: 'http://127.0.0.1:1/callback' }))).toBe('invalid_grant');
    expect(await oauthError(await exchange(await authorize(), { resource: `${APP}/mcp` }))).toBe('invalid_target');
    expect(await oauthError(await exchange(await authorize(), { client_id: 'taskoid-apple' }))).toBe('invalid_grant');
    const secret = await exchange(await authorize(), { client_secret: 'guess' });
    expect(secret.status).toBe(401);
    expect(await oauthError(secret)).toBe('invalid_client');
  });

  it('refuses an expired code', async () => {
    const code = await authorize();
    await pool.query("UPDATE oauth_authorization_codes SET created_at = now() - interval '2 minutes', expires_at = now() - interval '1 minute' WHERE consumed_at IS NULL");
    expect(await oauthError(await exchange(code))).toBe('invalid_grant');
  });

  it('rotates refresh tokens and revokes the family on reuse (SEC-43)', async () => {
    const issued = await tokens();
    const next = await rotate(issued.refresh_token);
    expect(next.refresh_token).not.toBe(issued.refresh_token);
    const latest = await rotate(next.refresh_token);
    expect(await oauthError(await refresh(issued.refresh_token))).toBe('invalid_grant');
    expect(await grantOf(issued.access_token)).toMatchObject({ revoked_reason: 'refresh_reuse' });
    expect((await projects(latest.access_token)).status).toBe(401);
    expect(await oauthError(await refresh(latest.refresh_token))).toBe('invalid_grant');
  });

  it('gives a client whose reply was lost a working pair and drops the lost one (SEC-43)', async () => {
    const issued = await tokens();
    const lost = await rotate(issued.refresh_token);
    const retried = await rotate(issued.refresh_token);
    expect(await liveSuccessors(issued.refresh_token)).toEqual({ access: 1, refresh: 1 });
    expect((await projects(lost.access_token)).status).toBe(401);
    expect((await projects(retried.access_token)).status).toBe(200);
    expect((await projects((await rotate(retried.refresh_token)).access_token)).status).toBe(200);
    expect((await grantOf(issued.access_token)).revoked_at).toBeNull();
  });

  it('revokes the family when a retry follows the first use of the successor access token (SEC-43)', async () => {
    const issued = await tokens();
    const next = await rotate(issued.refresh_token);
    expect((await projects(next.access_token)).status).toBe(200);
    expect(await oauthError(await refresh(issued.refresh_token))).toBe('invalid_grant');
    expect(await grantOf(issued.access_token)).toMatchObject({ revoked_reason: 'refresh_reuse' });
    expect((await projects(next.access_token)).status).toBe(401);
  });

  it('revokes the family when a replaced successor comes back (SEC-43)', async () => {
    const issued = await tokens();
    const replaced = await rotate(issued.refresh_token);
    const retried = await rotate(issued.refresh_token);
    expect(await oauthError(await refresh(replaced.refresh_token))).toBe('invalid_grant');
    expect((await projects(retried.access_token)).status).toBe(401);
  });

  it('revokes the family when the retry comes after the grace (SEC-43)', async () => {
    const issued = await tokens();
    const next = await rotate(issued.refresh_token);
    await pool.query('UPDATE oauth_refresh_tokens SET used_at = used_at - make_interval(secs => $2) WHERE selector = $1',
      [selectorOf(issued.refresh_token), OAUTH_REFRESH_RETRY_GRACE_SECONDS]);
    expect(await oauthError(await refresh(issued.refresh_token))).toBe('invalid_grant');
    expect(await grantOf(issued.access_token)).toMatchObject({ revoked_reason: 'refresh_reuse' });
    expect((await projects(next.access_token)).status).toBe(401);
  });

  it('revokes on the second use and links no pair while the grace is off, but records the first use', async () => {
    const issued = await tokens();
    const next = await withGraceOff(() => rotate(issued.refresh_token));
    expect(await successorLinks(next)).toEqual({ access: null, refresh: null, first_used_at: null });
    expect((await withGraceOff(() => projects(next.access_token))).status).toBe(200);
    expect(await successorLinks(next)).toEqual({ access: null, refresh: null, first_used_at: expect.any(Date) });
    expect(await oauthError(await withGraceOff(() => refresh(issued.refresh_token)))).toBe('invalid_grant');
    expect(await grantOf(issued.access_token)).toMatchObject({ revoked_reason: 'refresh_reuse' });
  });

  it('keeps a pair issued while the grace was off outside it after the switch to on', async () => {
    const issued = await tokens();
    const next = await withGraceOff(() => rotate(issued.refresh_token));
    expect(await oauthError(await refresh(issued.refresh_token))).toBe('invalid_grant');
    expect((await projects(next.access_token)).status).toBe(401);
  });

  it('revokes a linked pair on the second use after the switch to off', async () => {
    const issued = await tokens();
    await rotate(issued.refresh_token);
    expect(await oauthError(await withGraceOff(() => refresh(issued.refresh_token)))).toBe('invalid_grant');
    expect(await grantOf(issued.access_token)).toMatchObject({ revoked_reason: 'refresh_reuse' });
  });

  it.each([
    ['takes a pair used on a version that records no first use for an unused one while the grace is on', 'on', 200],
    ['revokes that replay while the grace is off, as a mixed rollout needs', 'off', 400],
  ] as const)('%s', async (_what, grace, status) => {
    const run = grace === 'on' ? <T>(action: () => T) => action() : withGraceOff;
    const issued = await tokens();
    const next = await run(() => rotate(issued.refresh_token));
    expect((await projects(next.access_token)).status).toBe(200);
    await pool.query('UPDATE oauth_access_tokens SET first_used_at = NULL WHERE selector = $1', [selectorOf(next.access_token)]);
    expect((await run(() => refresh(issued.refresh_token))).status).toBe(status);
  });

  it('gives no grace to a pair that the previous server version rotated', async () => {
    const issued = await tokens();
    const next = await rotate(issued.refresh_token);
    for (const [table, value] of [['oauth_access_tokens', next.access_token], ['oauth_refresh_tokens', next.refresh_token]] as const) {
      await pool.query(`UPDATE ${table} SET rotated_from_id = NULL WHERE selector = $1`, [selectorOf(value)]);
    }
    expect(await oauthError(await refresh(issued.refresh_token))).toBe('invalid_grant');
    expect((await grantOf(issued.access_token)).revoked_at).not.toBeNull();
  });

  it('revokes the grant after two waiting parallel refreshes while the grace is off (SEC-43)', async () => {
    const issued = await tokens();
    const responses = await withGraceOff(() => whileLocked(
      'SELECT id FROM oauth_refresh_tokens WHERE selector = $1 FOR UPDATE',
      selectorOf(issued.refresh_token),
      () => Promise.all([refresh(issued.refresh_token), refresh(issued.refresh_token)]),
      2,
    ));
    expect(responses.map((response) => response.status).sort()).toEqual([200, 400]);
    const winner = required(responses.find((response) => response.status === 200), 'winner');
    const loser = required(responses.find((response) => response.status === 400), 'loser');
    expect(await oauthError(loser)).toBe('invalid_grant');
    const next = tokenSchema.parse(await winner.json());
    expect(await grantOf(issued.access_token)).toMatchObject({ revoked_reason: 'refresh_reuse' });
    expect((await withGraceOff(() => projects(next.access_token))).status).toBe(401);
    expect(await oauthError(await withGraceOff(() => refresh(next.refresh_token)))).toBe('invalid_grant');
  });

  it('leaves one valid successor after parallel refreshes and parallel retries (SEC-43)', async () => {
    const issued = await tokens();
    for (const parallel of [2, 2, 4]) {
      const responses = await Promise.all(Array.from({ length: parallel }, () => refresh(issued.refresh_token)));
      expect(responses.map((response) => response.status)).toEqual(Array.from({ length: parallel }, () => 200));
      expect(await liveSuccessors(issued.refresh_token)).toEqual({ access: 1, refresh: 1 });
    }
    const pairs = await Promise.all([rotate(issued.refresh_token), rotate(issued.refresh_token)]);
    const statuses = await Promise.all(pairs.map(async (pair) => (await projects(pair.access_token)).status));
    expect(statuses.sort()).toEqual([200, 401]);
    expect((await grantOf(issued.access_token)).revoked_at).toBeNull();
  });

  it.each([
    ['access token', 'UPDATE oauth_access_tokens SET first_used_at = now() WHERE selector = $1', 'access_token'],
    ['refresh token', 'UPDATE oauth_refresh_tokens SET used_at = now() WHERE selector = $1', 'refresh_token'],
  ] as const)('lets a first use of the successor %s win over a waiting retry (SEC-43)', async (_what, use, kind) => {
    const issued = await tokens();
    const next = await rotate(issued.refresh_token);
    const retry = await whileLocked(use, selectorOf(next[kind]), () => refresh(issued.refresh_token));
    expect(await oauthError(retry)).toBe('invalid_grant');
    expect(await grantOf(issued.access_token)).toMatchObject({ revoked_reason: 'refresh_reuse' });
  });

  it('refuses a successor access token whose first use waited for a retry (SEC-43)', async () => {
    const issued = await tokens();
    const next = await rotate(issued.refresh_token);
    const used = await whileLocked('UPDATE oauth_access_tokens SET revoked_at = now() WHERE selector = $1', selectorOf(next.access_token),
      () => projects(next.access_token));
    expect(used.status).toBe(401);
  });

  it('refuses a second live successor in the database', async () => {
    const issued = await tokens();
    const replaced = await rotate(issued.refresh_token);
    await rotate(issued.refresh_token);
    await expect(pool.query('UPDATE oauth_refresh_tokens SET used_at = NULL WHERE selector = $1', [selectorOf(replaced.refresh_token)]))
      .rejects.toMatchObject({ constraint: 'oauth_refresh_tokens_live_successor_uidx' });
    await expect(pool.query('UPDATE oauth_access_tokens SET revoked_at = NULL WHERE selector = $1', [selectorOf(replaced.access_token)]))
      .rejects.toMatchObject({ constraint: 'oauth_access_tokens_live_successor_uidx' });
  });

  it('keeps a retry within the scope of the lost successor', async () => {
    const issued = await tokens();
    await rotate(issued.refresh_token, { scope: 'tasks:read' });
    const retried = await rotate(issued.refresh_token);
    expect(retried.scope).toBe('tasks:read');
    expect(await oauthError(await refresh(issued.refresh_token, { scope: 'tasks:read projects:read' }))).toBe('invalid_grant');
    expect((await projects(retried.access_token)).status).toBe(401);
  });

  it('narrows the scope on refresh and refuses escalation', async () => {
    const issued = await tokens();
    const narrowed = tokenSchema.parse(await (await refresh(issued.refresh_token, { scope: 'tasks:read' })).json());
    expect(narrowed.scope).toBe('tasks:read');
    expect((await projects(narrowed.access_token)).status).toBe(403);
    expect(await oauthError(await refresh(narrowed.refresh_token, { scope: 'tasks:read projects:read' }))).toBe('invalid_scope');
    const other = await tokens();
    expect(await oauthError(await refresh(other.refresh_token, { scope: 'projects:write' }))).toBe('invalid_scope');
  });

  it('rejects expired and revoked access tokens', async () => {
    const expired = await tokens();
    await pool.query(
      "UPDATE oauth_access_tokens SET created_at = now() - interval '20 minutes', expires_at = now() - interval '10 minutes' WHERE selector = $1",
      [expired.access_token.split('_')[1]],
    );
    expect((await projects(expired.access_token)).status).toBe(401);
    const revoked = await tokens();
    expect((await form('/oauth/revoke', { client_id: 'taskoid-cli', token: revoked.access_token })).status).toBe(200);
    expect((await projects(revoked.access_token)).status).toBe(401);
    const family = await tokens();
    expect((await form('/oauth/revoke', { client_id: 'taskoid-cli', token: family.refresh_token })).status).toBe(200);
    expect((await projects(family.access_token)).status).toBe(401);
    expect(await oauthError(await refresh(family.refresh_token))).toBe('invalid_grant');
  });
});

describe('OAuth audience', () => {
  it('keeps API tokens off /mcp and MCP tokens off the REST API (SEC-42)', async () => {
    const apiToken = await tokens();
    const mcpToken = await tokens({ resource: `${APP}/mcp` });
    expect((await mcp(apiToken.access_token)).status).toBe(401);
    expect((await projects(mcpToken.access_token)).status).toBe(401);
    expect((await mcp(mcpToken.access_token)).status).toBe(200);
    expect((await projects(apiToken.access_token)).status).toBe(200);
  });
});
