import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';
import { TOGETHER_CALLBACK_PATH, TOGETHER_SIGN_IN_PATH, togetherRedirectUri } from '#adapters/auth/together-plugin.js';
import * as schema from '#adapters/db/schema.js';
import { account, tenantAdmins, tenants, user } from '#adapters/db/schema.js';

import { startMockOidcIssuer } from '../../scripts/mock-oidc-issuer.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

const database = `taskoid_together_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('Together sign-in integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });

const APP = 'http://localhost:46317';
const CLIENT_ID = 'taskoid-owner-instance';
const CLIENT_SECRET = 'fixture-client-secret-value';
const OWNER_SUBJECT = 'mock-subject';
const OWNER_ID = 'owner-fixture';
const OWNER_EMAIL = 'owner@taskoid.example';
const WORKSPACE_ID = '019b0000-0000-7000-8000-000000000022';
const BINDER_COOKIE = 'taskoid.oidc';
const SESSION_COOKIE = 'better-auth.session_token';

const authUrl = (path: string): string => `${APP}${BETTER_AUTH_API_PATH_PATTERN.replace('/*', path)}`;

type App = ReturnType<typeof buildApp>;

let mock: Awaited<ReturnType<typeof startMockOidcIssuer>> | undefined;
let app: App | undefined;
let dormant: App | undefined;
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const issuerOf = () => {
  if (mock === undefined) throw new Error('The mock issuer is not running');
  return mock.issuer;
};

const appOf = (candidate: App | undefined): App => {
  if (candidate === undefined) throw new Error('The app is not built');
  return candidate;
};

const environment = (extra: NodeJS.ProcessEnv) => {
  const parsed = parseEnv({ DB_DRIVER: 'node-postgres', APP_BASE_URL: APP, AUTH_RATE_LIMIT: 'off', ...extra });
  if (!parsed.success) throw parsed.error;
  return { ...parsed.data, APP_BASE_URL: APP };
};

const countsSchema = z.object({
  users: z.number(),
  accounts: z.number(),
  workspaces: z.number(),
  grants: z.number(),
  sessions: z.number(),
  transactions: z.number(),
});

const counts = async () => {
  const result = await pool.query(`SELECT
    (SELECT count(*)::int FROM "user") AS users,
    (SELECT count(*)::int FROM account) AS accounts,
    (SELECT count(*)::int FROM tenants) AS workspaces,
    (SELECT count(*)::int FROM tenant_admins) AS grants,
    (SELECT count(*)::int FROM session) AS sessions,
    (SELECT count(*)::int FROM verification) AS transactions`);
  return countsSchema.parse(result.rows[0]);
};

const storedText = async (): Promise<string> => {
  const result = await pool.query(`SELECT
    coalesce((SELECT string_agg(row_to_json(a)::text, ' ') FROM account a), '') ||
    coalesce((SELECT string_agg(row_to_json(s)::text, ' ') FROM session s), '') ||
    coalesce((SELECT string_agg(row_to_json(v)::text, ' ') FROM verification v), '') AS stored`);
  return z.object({ stored: z.string() }).parse(result.rows[0]).stored;
};

const cookiePair = (response: Response, name: string): string => {
  const line = response.headers.getSetCookie().find((candidate) => candidate.startsWith(`${name}=`));
  return line === undefined ? '' : (line.split(';')[0] ?? '');
};

const start = (target: App) =>
  target.request(authUrl(TOGETHER_SIGN_IN_PATH), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP },
    body: JSON.stringify({ callbackURL: '/app' }),
  });

const signIn = async () => {
  const started = await start(appOf(app));
  const { url } = z.object({ url: z.string() }).parse(await started.json());
  const callbackUrl = await issuerOf().authorize(url);
  const response = await appOf(app).request(callbackUrl, { headers: { cookie: cookiePair(started, BINDER_COOKIE) } });
  return { started, response };
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  await db.insert(user).values({ id: OWNER_ID, email: OWNER_EMAIL, name: 'Owner', emailVerified: true });
  await db.insert(tenants).values({
    id: 'workspace-fixture',
    slug: 'workspace-fixture',
    name: 'Owner Workspace',
    publicId: WORKSPACE_ID,
    createdAt: new Date().toISOString(),
  });
  await db.insert(tenantAdmins).values({ id: 'grant-owner', tenantId: 'workspace-fixture', userId: OWNER_ID, role: 'owner' });
  await db.insert(account).values({
    id: 'link-owner',
    accountId: OWNER_SUBJECT,
    providerId: 'together',
    userId: OWNER_ID,
    updatedAt: new Date(),
  });

  mock = await startMockOidcIssuer({
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    redirectUri: togetherRedirectUri(APP),
  });
  app = buildApp(
    createDeps(
      environment({
        TOGETHER_OIDC_ISSUER: mock.issuer.issuer,
        TOGETHER_OIDC_CLIENT_ID: CLIENT_ID,
        TOGETHER_OIDC_CLIENT_SECRET: CLIENT_SECRET,
        TOGETHER_OIDC_OWNER_SUBJECT: OWNER_SUBJECT,
        TOGETHER_OIDC_OWNER_USER_ID: OWNER_ID,
        TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
      }),
      { db },
    ),
  );
  dormant = buildApp(createDeps(environment({}), { db }));
}, 30_000);

const logged: string[] = [];

beforeEach(() => {
  logged.length = 0;
  vi.spyOn(process.stderr, 'write').mockImplementation((line) => {
    logged.push(String(line));
    return true;
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  issuerOf().identity.sub = OWNER_SUBJECT;
  await pool.query('DELETE FROM session; DELETE FROM verification');
});

afterAll(async () => {
  try {
    closing = true;
    await mock?.close();
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

describe('together sign-in over Postgres and a listening issuer', () => {
  it('signs the pinned owner in through the composed app', async () => {
    const before = await counts();
    const { started, response } = await signIn();
    const session = await appOf(app).request(authUrl('/get-session'), {
      headers: { cookie: cookiePair(response, SESSION_COOKIE) },
    });

    expect(started.status).toBe(200);
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe(`${APP}/app`);
    expect(await session.json()).toMatchObject({ user: { id: OWNER_ID, email: OWNER_EMAIL } });
    expect(await counts()).toEqual({ ...before, sessions: 1 });
    expect(logged.join('')).toContain('"event":"auth.upstream.signed_in"');
  });

  it('stores no upstream token, code or secret (SEC-14)', async () => {
    await signIn();
    const stored = await storedText();
    const issuer = issuerOf();
    const secrets = [...issuer.issuedIdTokens, ...issuer.issuedAccessTokens, ...issuer.issuedCodes, CLIENT_SECRET];

    expect(issuer.issuedIdTokens.length).toBeGreaterThan(0);
    expect(stored).toContain(OWNER_SUBJECT);
    for (const secret of secrets) expect(stored).not.toContain(secret);
  });

  it('denies another subject and leaves every table as it was (SEC-11, SEC-13)', async () => {
    const before = await counts();
    issuerOf().identity.sub = 'someone-else';
    const { response } = await signIn();

    expect(response.headers.get('location')).toBe(`${APP}/login?error=sign_in_denied#subject=someone-else`);
    expect(cookiePair(response, SESSION_COOKIE)).toBe('');
    expect(await counts()).toEqual(before);
    expect(logged.join('')).toContain('"event":"auth.upstream.denied"');
    expect(logged.join('')).not.toContain('someone-else');
  });

  it('denies the pinned subject once its link points at another user (SEC-11)', async () => {
    await db.insert(user).values({ id: 'intruder', email: 'intruder@taskoid.example', name: 'Intruder', emailVerified: true });
    await pool.query(`UPDATE account SET user_id = 'intruder' WHERE id = 'link-owner'`);
    try {
      const before = await counts();
      const { response } = await signIn();

      expect(response.headers.get('location')).toBe(`${APP}/login?error=sign_in_denied#subject=${OWNER_SUBJECT}`);
      expect(await counts()).toEqual(before);
    } finally {
      await pool.query(`UPDATE account SET user_id = '${OWNER_ID}' WHERE id = 'link-owner'`);
      await pool.query(`DELETE FROM "user" WHERE id = 'intruder'`);
    }
  });

  it('accepts a callback once and refuses its replay (SEC-05)', async () => {
    const started = await start(appOf(app));
    const { url } = z.object({ url: z.string() }).parse(await started.json());
    const callbackUrl = await issuerOf().authorize(url);
    const cookie = cookiePair(started, BINDER_COOKIE);
    const first = await appOf(app).request(callbackUrl, { headers: { cookie } });
    const replay = await appOf(app).request(callbackUrl, { headers: { cookie } });

    expect(first.headers.get('location')).toBe(`${APP}/app`);
    expect(replay.headers.get('location')).toBe(`${APP}/login?error=sign_in_failed`);
    expect(await counts()).toMatchObject({ sessions: 1, transactions: 0 });
  });

  it('mounts neither endpoint on an instance without the block', async () => {
    const started = await start(appOf(dormant));
    const callback = await appOf(dormant).request(`${authUrl(TOGETHER_CALLBACK_PATH)}?code=any&state=any`);

    expect(started.status).toBe(404);
    expect(callback.status).toBe(404);
  });
});
