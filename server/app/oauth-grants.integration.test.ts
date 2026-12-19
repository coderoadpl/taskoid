import { createHash, randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiTokenIssuedSchema, envelopeSchema, oauthGrantRevokedSchema, oauthGrantsListSchema } from '@taskoid/contract';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

const database = `taskoid_oauth_grants_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('OAuth grants integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });
const APP = 'http://localhost:46317';
const REDIRECT = 'http://127.0.0.1:53682/callback';
const VERIFIER = `verifier-${'g'.repeat(40)}`;
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const OAUTH_SECRET = /^(?:tkat|tkrt)_([0-9a-f]{24})_([A-Za-z0-9_-]{43})$/;
const GRANTS = '/api/v1/oauth-grants';

type App = ReturnType<typeof buildApp>;
interface Account { session: string; slug: string }
interface Issued { access_token: string; refresh_token: string }

let app: App | undefined;
let dormantApp: App | undefined;
let alice: Account | undefined;
let bob: Account | undefined;
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const required = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} is not ready`);
  return value;
};

const call = (target: App | undefined, account: Account, path: string, init: { method?: string; bearer?: string } = {}) =>
  required(target, 'app').request(`${APP}${path}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${init.bearer ?? account.session}`, 'x-tenant': account.slug, origin: APP },
  });

const form = (path: string, fields: Record<string, string>) => required(app, 'app').request(`${APP}${path}`, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString(),
});

const signUp = async (name: string): Promise<Account> => {
  const response = await required(app, 'app').request(emailAuthRequest(APP, 'signUp', {
    email: `${randomUUID()}@example.test`, name, password: 'oauth-grants-test-password',
  }));
  const parsed = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await response.json());
  const workspace = z.object({ slug: z.string() }).parse(
    (await pool.query('SELECT slug FROM tenants WHERE id = $1', [`personal-${parsed.user.id}`])).rows[0],
  );
  return { session: parsed.token, slug: workspace.slug };
};

const authorizeCli = async (account: Account, scope: string): Promise<unknown> => {
  const params = new URLSearchParams({
    client_id: 'taskoid-cli', redirect_uri: REDIRECT, response_type: 'code', state: 'grants-1', code_challenge: CHALLENGE,
    code_challenge_method: 'S256', scope, resource: APP, decision: 'approve', workspace: account.slug,
  });
  const consent = await required(app, 'app').request(`${APP}/oauth/authorize`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${account.session}`, origin: APP, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded',
    },
    body: params.toString(),
  });
  expect(consent.status).toBe(302);
  const code = new URL(consent.headers.get('location') ?? '', APP).searchParams.get('code') ?? '';
  const exchanged = await form('/oauth/token', {
    grant_type: 'authorization_code', client_id: 'taskoid-cli', code, code_verifier: VERIFIER, redirect_uri: REDIRECT,
  });
  expect(exchanged.status).toBe(200);
  return exchanged.json();
};

const connectCli = async (account: Account): Promise<Issued> =>
  z.object({ access_token: z.string(), refresh_token: z.string() }).parse(await authorizeCli(account, 'projects:read tasks:read'));

const secretParts = (raw: string): [string, string] => {
  const match = OAUTH_SECRET.exec(raw);
  if (match?.[1] === undefined || match[2] === undefined) throw new Error('Unexpected OAuth token shape');
  return [match[1], match[2]];
};

const listGrants = async (account: Account) => {
  const response = await call(app, account, GRANTS);
  expect(response.status).toBe(200);
  const parsed = envelopeSchema(oauthGrantsListSchema).parse(await response.json());
  if (!parsed.ok) throw new Error('Grants were not listed');
  return parsed.data.items;
};

const projectsWith = (account: Account, accessToken: string) => call(app, account, '/api/v1/projects', { bearer: accessToken });

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const env = {
    DATABASE_URL: base.href, DB_DRIVER: 'node-postgres', APP_BASE_URL: APP, APP_BASE_DOMAIN: 'localhost', AUTH_RATE_LIMIT: 'off',
    BETTER_AUTH_SECRET: 'oauth-grants-integration-secret-at-least-32-characters',
    TOKEN_PEPPERS: '1:oauth-grants-integration-pepper-at-least-32-chars',
  };
  const on = parseEnv({ ...env, OAUTH_SERVER: 'on' });
  const off = parseEnv({ ...env, OAUTH_SERVER: 'off' });
  if (!on.success) throw on.error;
  if (!off.success) throw off.error;
  const email = { sendMail: async () => {} };
  app = buildApp(createDeps({ ...on.data, APP_BASE_URL: APP }, { db, email }));
  dormantApp = buildApp(createDeps({ ...off.data, APP_BASE_URL: APP }, { db, email }));
  alice = await signUp('Alice');
  bob = await signUp('Bob');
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

describe('OAuth grants API', () => {
  it('answers 404 on both routes while OAUTH_SERVER=off', async () => {
    const account = required(alice, 'alice');
    expect((await call(dormantApp, account, GRANTS)).status).toBe(404);
    expect((await call(dormantApp, account, `${GRANTS}/${randomUUID()}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('requires a signed-in human session', async () => {
    const anonymous = await required(app, 'app').request(`${APP}${GRANTS}`);
    expect(anonymous.status).toBe(401);
  });

  it('lists the owner’s grants without any token secret, selector or digest', async () => {
    const account = required(alice, 'alice');
    const issued = await connectCli(account);
    const response = await call(app, account, GRANTS);
    const body = await response.text();
    const items = envelopeSchema(oauthGrantsListSchema).parse(JSON.parse(body));
    expect(items.ok && items.data.items).toEqual([expect.objectContaining({
      clientId: 'taskoid-cli', clientName: expect.any(String), scopes: ['projects:read', 'tasks:read'], resource: 'api', status: 'active',
      revokedAt: null, lastUsedAt: expect.any(String),
    })]);
    const digests = await pool.query(
      'SELECT secret_digest FROM oauth_access_tokens UNION ALL SELECT secret_digest FROM oauth_refresh_tokens UNION ALL SELECT secret_digest FROM oauth_authorization_codes',
    );
    expect(digests.rows.length).toBeGreaterThan(0);
    for (const row of digests.rows) expect(body).not.toContain(z.object({ secret_digest: z.string() }).parse(row).secret_digest);
    for (const raw of [issued.access_token, issued.refresh_token]) {
      for (const part of secretParts(raw)) expect(body).not.toContain(part);
    }
    expect(body).not.toMatch(/digest|selector|secret/i);
    expect(await listGrants(required(bob, 'bob'))).toEqual([]);
  });

  it('lists a sign-in grant that carries the one-shot pat:issue scope', async () => {
    const carol = await signUp('Carol');
    const issued = z.object({ access_token: z.string() }).loose().parse(await authorizeCli(carol, 'tasks:read pat:issue'));
    expect(issued.access_token).toMatch(OAUTH_SECRET);
    expect(issued).not.toHaveProperty('refresh_token');
    expect(await listGrants(carol)).toEqual([expect.objectContaining({ clientId: 'taskoid-cli', scopes: ['tasks:read', 'pat:issue'], status: 'active' })]);
  });

  it('refuses personal access tokens and OAuth access tokens with 403', async () => {
    const account = required(alice, 'alice');
    const minted = await required(app, 'app').request(`${APP}/api/v1/tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${account.session}`, 'x-tenant': account.slug, origin: APP, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Grant probe', scopes: ['tasks:read'], projectAccess: { mode: 'all_including_future' } }),
    });
    const pat = envelopeSchema(apiTokenIssuedSchema).parse(await minted.json());
    if (!pat.ok) throw new Error('The PAT was not issued');
    const { access_token: accessToken } = await connectCli(account);
    const [grant] = await listGrants(account);
    for (const bearer of [pat.data.secret, accessToken]) {
      expect((await call(app, account, GRANTS, { bearer })).status).toBe(403);
      expect((await call(app, account, `${GRANTS}/${grant?.id ?? ''}`, { method: 'DELETE', bearer })).status).toBe(403);
    }
    expect((await listGrants(account)).every((item) => item.status === 'active')).toBe(true);
  });

  it('revokes a grant so its access and refresh tokens stop working at once', async () => {
    const account = required(alice, 'alice');
    const issued = await connectCli(account);
    expect((await projectsWith(account, issued.access_token)).status).toBe(200);
    const [selector] = secretParts(issued.access_token);
    const grantId = z.object({ grant_id: z.string() }).parse(
      (await pool.query('SELECT grant_id FROM oauth_access_tokens WHERE selector = $1', [selector])).rows[0],
    ).grant_id;
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const revoked = await call(app, account, `${GRANTS}/${grantId}`, { method: 'DELETE' });
    const again = await call(app, account, `${GRANTS}/${grantId}`, { method: 'DELETE' });
    const events = stderr.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('oauth.grant.revoked'));
    stderr.mockRestore();

    expect(revoked.status).toBe(200);
    const first = envelopeSchema(oauthGrantRevokedSchema).parse(await revoked.json());
    expect(first.ok && first.data.grant).toEqual(expect.objectContaining({ id: grantId, status: 'revoked', revokedAt: expect.any(String) }));
    expect(again.status).toBe(200);
    const second = envelopeSchema(oauthGrantRevokedSchema).parse(await again.json());
    expect(second.ok && second.data.grant.revokedAt).toBe(first.ok && first.data.grant.revokedAt);
    expect(events).toHaveLength(1);
    expect(JSON.parse(events[0] ?? '{}')).toEqual(expect.objectContaining({ event: 'oauth.grant.revoked', grantId, clientId: 'taskoid-cli' }));

    expect((await projectsWith(account, issued.access_token)).status).toBe(401);
    const refreshed = await form('/oauth/token', { grant_type: 'refresh_token', client_id: 'taskoid-cli', refresh_token: issued.refresh_token });
    expect(refreshed.status).toBe(400);
    expect(z.object({ error: z.string() }).parse(await refreshed.json()).error).toBe('invalid_grant');
    const stored = await pool.query(
      'SELECT g.revoked_reason, bool_and(a.revoked_at IS NOT NULL) AS all_access_revoked FROM oauth_grants g JOIN oauth_access_tokens a ON a.grant_id = g.id WHERE g.id = $1 GROUP BY g.revoked_reason',
      [grantId],
    );
    expect(stored.rows).toEqual([{ revoked_reason: 'owner_revoked', all_access_revoked: true }]);
    expect((await listGrants(account)).find((item) => item.id === grantId)?.status).toBe('revoked');
  });

  it('answers 404 for an unknown grant, a malformed id and someone else’s grant', async () => {
    const account = required(alice, 'alice');
    const [grant] = (await listGrants(account)).filter((item) => item.status === 'active');
    const other = required(bob, 'bob');
    for (const id of [randomUUID(), 'not-a-grant']) {
      expect((await call(app, account, `${GRANTS}/${id}`, { method: 'DELETE' })).status).toBe(404);
    }
    expect((await call(app, other, `${GRANTS}/${grant?.id ?? ''}`, { method: 'DELETE' })).status).toBe(404);
    expect((await listGrants(account)).find((item) => item.id === grant?.id)?.status).toBe('active');
  });
});
