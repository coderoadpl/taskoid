import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuth } from '#adapters/auth/create-auth.js';
import { createFirstAccountStore } from '#adapters/db/first-account-store.js';
import * as schema from '#adapters/db/schema.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';
import { createFirstAccount } from '#core/index.js';

import { testDatabase } from '../../../scripts/test-database.js';

const itest = testDatabase('taskoid_first_account_sign_in_itest');
const BASE_URL = 'http://localhost:46317';
const EMAIL = 'owner@taskoid.example';
let pool: pg.Pool;

const connect = () => drizzle(pool, { schema });

const authWith = (signInPolicy: 'open' | 'together-only') =>
  createAuth(connect(), {
    secret: 'first-account-itest-secret-32-characters',
    baseUrl: BASE_URL,
    baseDomain: 'localhost',
    trustedOrigins: [BASE_URL],
    secureCookies: false,
    rateLimitEnabled: false,
    trustedProxies: [],
    signInPolicy,
    email: { sendMail: async () => undefined },
  });

const statusOf = async (signInPolicy: 'open' | 'together-only', path: string): Promise<number> => {
  const response = await authWith(signInPolicy).handler(
    new Request(new URL(path, BASE_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: BASE_URL },
      body: JSON.stringify({ email: EMAIL, name: 'Owner', password: 'fixture-password-1234' }),
    }),
  );
  return response.status;
};

const rowsOf = async (table: 'account' | 'session' | 'user'): Promise<number> =>
  (await pool.query(`SELECT 1 FROM "${table}"`)).rows.length;

beforeAll(async () => {
  await itest.create();
  pool = itest.guard(new pg.Pool({ connectionString: itest.url }));
  await migrate(connect(), { migrationsFolder: 'server/drizzle' });
  const created = await createFirstAccount(
    { email: EMAIL, name: 'Owner' },
    { store: createFirstAccountStore(connect()), ids: createUuidV7Generator(), clock: { nowIso: () => new Date().toISOString() } },
  );
  if (!created.ok) throw new Error('The first account was not created');
});

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await itest.drop();
  }
});

describe('signing in to the account made by db:first-account', () => {
  it.each([
    ['open', '/api/auth/sign-in/email', 401],
    ['open', '/api/auth/sign-up/email', 422],
    ['together-only', '/api/auth/sign-in/email', 404],
    ['together-only', '/api/auth/sign-up/email', 404],
    ['together-only', '/api/auth/sign-in/magic-link', 404],
    ['together-only', '/api/auth/request-password-reset', 404],
  ] as const)('is refused with the %s policy on %s', async (signInPolicy, path, status) => {
    expect(await statusOf(signInPolicy, path)).toBe(status);
    expect([await rowsOf('user'), await rowsOf('account'), await rowsOf('session')]).toEqual([1, 0, 0]);
  });
});
