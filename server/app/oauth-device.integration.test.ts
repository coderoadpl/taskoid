import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { encodePublicId, parseApiToken } from '@taskoid/domain';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import { purgeExpiredOAuth } from '#adapters/db/oauth-repository.js';
import { createRateLimiter } from '#adapters/db/rate-limiter.js';
import * as schema from '#adapters/db/schema.js';
import { oauthPurgeCutoff } from '#core/usecases/maintenance.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

const database = `taskoid_oauth_device_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('OAuth device integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });
const APP = 'http://localhost:46317';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
const OAUTH_SECRET = /^tk(?:at|rt|dc)_([0-9a-f]{24})_[A-Za-z0-9_-]{43}$/;

type App = ReturnType<typeof buildApp>;
interface Account { session: string; slug: string; userId: string }

let app: App | undefined;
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
    email: `${randomUUID()}@example.test`, name, password: 'oauth-device-test-password',
  }));
  const parsed = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await response.json());
  const workspace = z.object({ slug: z.string() }).parse(
    (await pool.query('SELECT slug FROM tenants WHERE id = $1', [`personal-${parsed.user.id}`])).rows[0],
  );
  return { session: parsed.token, slug: workspace.slug, userId: parsed.user.id };
};

const selectorOf = (secret: string): string => {
  const selector = OAUTH_SECRET.exec(secret)?.[1];
  if (selector === undefined) throw new Error('Not an OAuth secret');
  return selector;
};

const form = (path: string, fields: Record<string, string>) =>
  request(path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

const startedSchema = z.object({
  device_code: z.string().regex(OAUTH_SECRET), user_code: z.string().regex(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/),
  verification_uri: z.string(), verification_uri_complete: z.string(), expires_in: z.number(), interval: z.number(),
});
const tokenSchema = z.object({ access_token: z.string().regex(OAUTH_SECRET), refresh_token: z.string().optional(), token_type: z.literal('Bearer'), scope: z.string() });
const errorSchema = z.object({ error: z.string() });

const startDevice = async (scope: string) => {
  const response = await form('/oauth/device_authorization', { client_id: 'taskoid-cli', scope, resource: APP });
  expect(response.status).toBe(200);
  return startedSchema.parse(await response.json());
};

const poll = (deviceCode: string) => form('/oauth/token', { grant_type: DEVICE_GRANT, client_id: 'taskoid-cli', device_code: deviceCode });
const pollError = async (deviceCode: string) => errorSchema.parse(await (await poll(deviceCode)).json()).error;
const allowNextPoll = (deviceCode: string) =>
  pool.query('UPDATE oauth_device_codes SET last_polled_at = NULL WHERE selector = $1', [selectorOf(deviceCode)]);

const decide = (userCode: string, decision: 'approve' | 'deny') => {
  const account = required(alice, 'alice');
  return request('/oauth/device', {
    method: 'POST',
    headers: { authorization: `Bearer ${account.session}`, origin: APP, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ user_code: userCode, decision, workspace: account.slug }).toString(),
  });
};

const deviceTokens = async (scope: string) => {
  const started = await startDevice(scope);
  expect((await decide(started.user_code, 'approve')).status).toBe(200);
  const response = await poll(started.device_code);
  expect(response.status).toBe(200);
  return { started, tokens: tokenSchema.parse(await response.json()) };
};

const api = (method: string, path: string, bearer: string, body?: object) => request(path, {
  method,
  headers: { authorization: `Bearer ${bearer}`, 'x-tenant': required(alice, 'alice').slug, 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

const grantOf = async (accessToken: string) => {
  const result = await pool.query(
    `SELECT g.id, g.revoked_at, g.revoked_reason, a.id AS access_id FROM oauth_grants g
     JOIN oauth_access_tokens a ON a.grant_id = g.id WHERE a.selector = $1`, [selectorOf(accessToken)],
  );
  return z.object({ id: z.string(), revoked_at: z.date().nullable(), revoked_reason: z.string().nullable(), access_id: z.string() }).parse(result.rows[0]);
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const parsed = parseEnv({
    DATABASE_URL: base.href, DB_DRIVER: 'node-postgres', APP_BASE_URL: APP, APP_BASE_DOMAIN: 'localhost', AUTH_RATE_LIMIT: 'off',
    BETTER_AUTH_SECRET: 'oauth-device-integration-secret-at-least-32-characters',
    TOKEN_PEPPERS: '1:oauth-device-integration-pepper-at-least-32-chars',
    OAUTH_SERVER: 'on',
  });
  if (!parsed.success) throw parsed.error;
  app = buildApp(createDeps({ ...parsed.data, APP_BASE_URL: APP }, { db, email: { sendMail: async () => {} } }));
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

describe('migration 0035', () => {
  it('allows the device grant and pat:issue only for the CLI client', async () => {
    const result = await pool.query('SELECT client_id, device_grant, \'pat:issue\' = ANY(scopes) AS pat_issue FROM oauth_clients ORDER BY client_id');
    expect(result.rows).toEqual([
      { client_id: 'taskoid-apple', device_grant: false, pat_issue: false },
      { client_id: 'taskoid-cli', device_grant: true, pat_issue: true },
    ]);
    expect((await form('/oauth/device_authorization', { client_id: 'taskoid-apple', scope: 'tasks:read', resource: APP })).status).toBe(400);
  });

  it('stores only digests of the device and user codes', async () => {
    const started = await startDevice('projects:read');
    const rows = await pool.query('SELECT row_to_json(d)::text AS row FROM oauth_device_codes d');
    const dump = rows.rows.map((row: unknown) => z.object({ row: z.string() }).parse(row).row).join('\n');
    expect(dump).not.toContain(started.device_code.slice(30));
    expect(dump).not.toContain(started.user_code);
    expect(dump).not.toContain(started.user_code.replace('-', ''));
  });
});

describe('device authorization grant (SEC-45)', () => {
  it('walks pending, slow_down, approval, a working token and a failing replay', async () => {
    const started = await startDevice('projects:read');
    expect(started).toMatchObject({ verification_uri: `${APP}/oauth/device`, expires_in: 600, interval: 5 });
    expect(await pollError(started.device_code)).toBe('authorization_pending');
    expect(await pollError(started.device_code)).toBe('slow_down');
    const interval = await pool.query('SELECT interval_seconds FROM oauth_device_codes WHERE selector = $1', [selectorOf(started.device_code)]);
    expect(interval.rows[0]).toEqual({ interval_seconds: 10 });
    expect((await decide('BBBB-BBBB', 'approve')).status).toBe(400);
    expect((await decide(started.user_code, 'approve')).status).toBe(200);
    await allowNextPoll(started.device_code);
    const response = await poll(started.device_code);
    expect(response.status).toBe(200);
    const tokens = tokenSchema.parse(await response.json());
    expect(tokens.scope).toBe('projects:read');
    expect(tokens.refresh_token).toMatch(OAUTH_SECRET);
    expect((await api('GET', '/api/v1/projects', tokens.access_token)).status).toBe(200);
    expect(await pollError(started.device_code)).toBe('invalid_grant');
    expect(await grantOf(tokens.access_token)).toMatchObject({ revoked_reason: 'device_code_replay' });
    expect((await api('GET', '/api/v1/projects', tokens.access_token)).status).toBe(401);
  });

  it('revokes the grant when two exchanges race for one approved device code', async () => {
    const started = await startDevice('projects:read');
    expect((await decide(started.user_code, 'approve')).status).toBe(200);
    await allowNextPoll(started.device_code);
    const grantId = z.object({ grant_id: z.string() }).parse(
      (await pool.query('SELECT grant_id FROM oauth_device_codes WHERE selector = $1', [selectorOf(started.device_code)])).rows[0],
    ).grant_id;
    const holder = await pool.connect();
    let responses: Response[];
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM oauth_device_codes WHERE selector = $1 FOR UPDATE', [selectorOf(started.device_code)]);
      const racing = Promise.all([poll(started.device_code), poll(started.device_code)]);
      await expect.poll(async () => z.object({ waiting: z.number() }).parse((await pool.query(
        "SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND wait_event_type = 'Lock'",
      )).rows[0]).waiting, { timeout: 10_000 }).toBe(2);
      await holder.query('COMMIT');
      responses = await racing;
    } finally {
      holder.release();
    }
    const bodies = await Promise.all(responses.map(async (response) => ({ status: response.status, body: z.record(z.string(), z.unknown()).parse(await response.json()) })));
    expect(bodies.map(({ body }) => body.error)).toContain('invalid_grant');
    expect(bodies.map(({ body }) => body.error)).not.toContain('slow_down');
    const grant = await pool.query('SELECT revoked_reason FROM oauth_grants WHERE id = $1', [grantId]);
    expect(grant.rows).toEqual([{ revoked_reason: 'device_code_replay' }]);
    for (const { body } of bodies.filter((entry) => entry.status === 200)) {
      const tokens = tokenSchema.parse(body);
      expect((await api('GET', '/api/v1/projects', tokens.access_token)).status).toBe(401);
      const refreshed = await form('/oauth/token', { grant_type: 'refresh_token', client_id: 'taskoid-cli', refresh_token: tokens.refresh_token ?? '' });
      expect(errorSchema.parse(await refreshed.json()).error).toBe('invalid_grant');
    }
  }, 20_000);

  it('reports a denial and an expiry and refuses a decided code', async () => {
    const denied = await startDevice('projects:read');
    expect((await decide(denied.user_code, 'deny')).status).toBe(200);
    expect(await pollError(denied.device_code)).toBe('access_denied');
    expect((await decide(denied.user_code, 'approve')).status).toBe(400);
    const expired = await startDevice('projects:read');
    await pool.query("UPDATE oauth_device_codes SET created_at = now() - interval '20 minutes', expires_at = now() - interval '1 minute' WHERE selector = $1", [selectorOf(expired.device_code)]);
    expect(await pollError(expired.device_code)).toBe('expired_token');
    expect((await decide(expired.user_code, 'approve')).status).toBe(400);
  });
});

describe('pat:issue bootstrap (SEC-46)', () => {
  it('mints exactly one bounded, audited personal token and grants no token management', async () => {
    const { tokens } = await deviceTokens('projects:read tasks:read pat:issue');
    expect(tokens.refresh_token).toBeUndefined();
    const bearer = tokens.access_token;
    expect((await api('GET', '/api/v1/tokens', bearer)).status).toBe(403);
    expect((await api('POST', '/api/v1/tokens', bearer, { name: 'x', scopes: ['tasks:read'] })).status).toBe(403);
    expect((await api('POST', `/api/v1/tokens/tok_${randomUUID()}/rotate`, bearer, {})).status).toBe(403);
    expect((await api('POST', `/api/v1/tokens/tok_${randomUUID()}/revoke`, bearer, {})).status).toBe(403);
    expect((await api('GET', '/api/v1/projects', bearer)).status).toBe(403);
    expect((await api('POST', '/api/v1/tokens/self-issue', bearer, { name: 'wide', scopes: ['projects:read', 'tasks:create'] })).status).toBe(403);
    const unknownProject = { name: 'listed', projectAccess: { mode: 'listed', projectIds: [encodePublicId('prj', randomUUID())] } };
    expect((await api('POST', '/api/v1/tokens/self-issue', bearer, unknownProject)).status).toBe(404);
    expect(await grantOf(bearer)).toMatchObject({ revoked_at: null });

    const minted = await api('POST', '/api/v1/tokens/self-issue', bearer, { name: 'Laptop CLI', scopes: ['projects:read'], expiresInDays: 30 });
    expect(minted.status).toBe(200);
    const body = z.object({ data: z.object({ secret: z.string(), token: z.object({ id: z.string(), kind: z.string(), scopes: z.array(z.string()) }) }) })
      .parse(await minted.json()).data;
    expect(parseApiToken(body.secret)).not.toBeNull();
    expect(body.token).toMatchObject({ kind: 'personal', scopes: ['projects:read'] });
    expect((await api('GET', '/api/v1/projects', body.secret)).status).toBe(200);
    expect((await api('GET', '/api/v1/tasks', body.secret)).status).toBe(403);

    const grant = await grantOf(bearer);
    expect(grant).toMatchObject({ revoked_reason: 'pat_issued' });
    expect((await api('POST', '/api/v1/tokens/self-issue', bearer, { name: 'again' })).status).toBe(401);
    const stored = await pool.query(
      `SELECT t.kind, t.actor_id = g.actor_id AS same_actor FROM api_tokens t, oauth_grants g WHERE t.name = 'Laptop CLI' AND g.id = $1`, [grant.id],
    );
    expect(stored.rows).toEqual([{ kind: 'personal', same_actor: true }]);
    const audit = await pool.query(
      "SELECT entity_type, action, source, token_id::text AS token_id, changes::text AS changes FROM audit_events WHERE action = 'api_token.self_issue'",
    );
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ entity_type: 'api_token', source: 'api', token_id: grant.access_id });
    expect(z.object({ changes: z.string() }).parse(audit.rows[0]).changes).not.toContain(body.secret);
    const listed = await api('GET', '/api/v1/tokens', required(alice, 'alice').session);
    expect(JSON.stringify(await listed.json())).toContain('Laptop CLI');
  });
});

describe('OAuth hardening', () => {
  it('counts requests per key in a fixed window on the rate_limit table', async () => {
    const limiter = createRateLimiter(db);
    const rule = { windowSeconds: 60, max: 2 };
    const now = new Date('2026-12-19T10:00:00.000Z');
    const key = `oauth:test:${randomUUID()}`;
    expect(await limiter.hit(key, rule, now)).toMatchObject({ allowed: true });
    expect(await limiter.hit(key, rule, new Date(now.getTime() + 1_000))).toMatchObject({ allowed: true });
    expect(await limiter.hit(key, rule, new Date(now.getTime() + 2_000))).toEqual({ allowed: false, retryAfterSeconds: 58 });
    expect(await limiter.hit(`${key}:other`, rule, now)).toMatchObject({ allowed: true });
    expect(await limiter.hit(key, rule, new Date(now.getTime() + 61_000))).toMatchObject({ allowed: true });
  });

  it('purges expired secrets and old revoked grants while keeping live ones', async () => {
    const { tokens: live } = await deviceTokens('projects:read');
    const { tokens: old } = await deviceTokens('projects:read');
    const oldGrant = await grantOf(old.access_token);
    await pool.query("UPDATE oauth_grants SET revoked_at = now() - interval '30 days', revoked_reason = 'test' WHERE id = $1", [oldGrant.id]);
    const expiredDevice = await startDevice('projects:read');
    await pool.query("UPDATE oauth_device_codes SET created_at = now() - interval '31 days', expires_at = now() - interval '30 days' WHERE selector = $1", [selectorOf(expiredDevice.device_code)]);
    const purged = await purgeExpiredOAuth(db, oauthPurgeCutoff(new Date().toISOString()));
    expect(purged.grants).toBeGreaterThanOrEqual(1);
    expect(purged.secrets).toBeGreaterThanOrEqual(1);
    expect((await pool.query('SELECT 1 FROM oauth_grants WHERE id = $1', [oldGrant.id])).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM oauth_device_codes WHERE selector = $1', [selectorOf(expiredDevice.device_code)])).rowCount).toBe(0);
    expect((await api('GET', '/api/v1/projects', live.access_token)).status).toBe(200);
  });

  it('points a 401 on the API at the protected resource metadata', async () => {
    const response = await request('/api/v1/projects', { headers: { 'x-tenant': required(alice, 'alice').slug } });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(`Bearer realm="taskoid", resource_metadata="${APP}/.well-known/oauth-protected-resource"`);
  });
});
