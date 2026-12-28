import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { generateSync } from 'otplib';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { createAuth, isClosedRegistrationAuthPath, type Auth, type AuthSettings } from '#adapters/auth/create-auth.js';
import { authRequest, cookieHeader } from '#adapters/auth/testing.js';
import { createPasswordLinkStore } from '#adapters/db/password-link-store.js';
import * as schema from '#adapters/db/schema.js';
import { user } from '#adapters/db/schema.js';
import { createUuidV7Generator } from '#adapters/db/uuid-v7.js';

import { testDatabase } from '../../../scripts/test-database.js';

const itest = testDatabase('taskoid_closed_registration_itest');
const BASE_URL = 'http://localhost:46317';
const KNOWN = 'owner@taskoid.example';
const BARE = 'bare@taskoid.example';
const UNKNOWN = 'stranger@taskoid.example';
const PASSWORD = 'correct horse battery';

const pool = itest.guard(new pg.Pool({ connectionString: itest.url }));
const db = drizzle(pool, { schema });
const sent: { to: string; link: string | undefined }[] = [];

const authWith = (settings: Partial<AuthSettings> = {}): Auth =>
  createAuth(db, {
    secret: 'closed-registration-itest-secret-32-chars',
    baseUrl: BASE_URL,
    baseDomain: 'localhost',
    trustedOrigins: [BASE_URL],
    secureCookies: false,
    rateLimitEnabled: false,
    trustedProxies: [],
    signInPolicy: 'closed-registration',
    google: { clientId: 'google-client', clientSecret: 'google-secret' },
    email: { sendMail: async ({ to, link }) => { sent.push({ to, link }); } },
    ...settings,
  });

const post = (auth: Auth, path: string, body: unknown, headers?: Record<string, string>) =>
  auth.handler(authRequest(BASE_URL, path, body, headers));

const answer = async (response: Response) => ({ status: response.status, body: await response.text() });

const count = async (table: 'account' | 'session' | 'user'): Promise<number> => (await pool.query(`SELECT 1 FROM "${table}"`)).rows.length;

const issueLink = async (email: string, token: string, expiresAt = new Date(Date.now() + 60_000)) =>
  createPasswordLinkStore(db).replace({ email, token, id: createUuidV7Generator().nextId(), expiresAt });

const setPassword = (auth: Auth, token: string, newPassword: string) => post(auth, '/reset-password', { token, newPassword });

const signIn = (auth: Auth, email: string, password: string, headers?: Record<string, string>) =>
  post(auth, '/sign-in/email', { email, password }, headers);

const mailed = async (to: string): Promise<string> => {
  await vi.waitFor(() => expect(sent.some((mail) => mail.to === to)).toBe(true));
  return sent.find((mail) => mail.to === to)?.link ?? '';
};

beforeAll(async () => {
  await itest.create();
  await migrate(db, { migrationsFolder: 'server/drizzle' });
});

beforeEach(async () => {
  sent.length = 0;
  await pool.query('TRUNCATE "user", verification CASCADE');
  await db.insert(user).values([
    { id: 'user-known', email: KNOWN, name: 'Owner', emailVerified: true },
    { id: 'user-bare', email: BARE, name: 'Bare', emailVerified: true },
  ]);
  await issueLink(KNOWN, 'fixture-token');
  expect((await setPassword(authWith(), 'fixture-token', PASSWORD)).status).toBe(200);
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  try {
    await pool.end();
  } finally {
    await itest.drop();
  }
});

const mountedPaths = (auth: Auth): string[] =>
  Object.values(auth.api).flatMap((endpoint) => {
    const parsed = z.object({ path: z.string() }).safeParse(Object.assign({}, endpoint));
    return parsed.success ? [parsed.data.path] : [];
  });

describe('closed registration creates no account', () => {
  it.each([
    ['/sign-up/email', { email: UNKNOWN, name: 'Stranger', password: PASSWORD }],
    ['/sign-up/email', { email: KNOWN, name: 'Stranger', password: PASSWORD }],
    ['/sign-in/social', { provider: 'google', callbackURL: '/app' }],
    ['/sign-in/social', { provider: 'google', idToken: { token: 'forged' } }],
    ['/link-social', { provider: 'google', callbackURL: '/app' }],
    ['/sign-in/together', { callbackURL: '/app' }],
    ['/change-email', { newEmail: UNKNOWN }],
    ['/delete-user', {}],
    ['/unlink-account', { providerId: 'credential' }],
  ])('answers 404 on a direct call of %s', async (path, body) => {
    expect(await answer(await post(authWith(), path, body))).toEqual({ status: 404, body: '' });
    expect(await count('user')).toBe(2);
  });

  it('answers 404 on an upstream callback', async () => {
    const response = await authWith().handler(authRequest(BASE_URL, '/callback/google?code=forged&state=forged'));
    expect(response.status).toBe(404);
  });

  it('turns a magic link for an unknown address into no mail, no account and no session', async () => {
    const auth = authWith();
    expect((await post(auth, '/sign-in/magic-link', { email: UNKNOWN, callbackURL: '/app' })).status).toBe(200);
    expect((await post(auth, '/sign-in/magic-link', { email: KNOWN, callbackURL: '/app' })).status).toBe(200);
    await mailed(KNOWN);
    expect(sent.map((mail) => mail.to)).toEqual([KNOWN]);

    const { rows } = await pool.query('SELECT identifier FROM verification WHERE value LIKE $1', [`%${UNKNOWN}%`]);
    const token = z.object({ identifier: z.string() }).parse(rows[0]).identifier;
    const sessions = await count('session');
    const verified = await auth.handler(authRequest(BASE_URL, `/magic-link/verify?token=${token}&callbackURL=/app`));
    expect(verified.headers.getSetCookie().filter((entry) => /session_token=[^;]/.test(entry))).toEqual([]);
    expect([await count('user'), await count('session')]).toEqual([2, sessions]);
  });

  it('refuses the server-side calls that skip the route gate', async () => {
    const auth = authWith();
    await expect(auth.api.signUpEmail({ body: { email: UNKNOWN, name: 'Stranger', password: PASSWORD } })).rejects.toThrow();
    const { internalAdapter } = await auth.$context;
    await expect(internalAdapter.createUser({ email: UNKNOWN, name: 'Stranger', emailVerified: true })).rejects.toThrow('does not accept new accounts');
    await expect(internalAdapter.createOAuthUser(
      { email: UNKNOWN, name: 'Stranger', emailVerified: true }, { providerId: 'google', accountId: 'google-subject' },
    )).rejects.toThrow('does not accept new accounts');
    expect(await count('user')).toBe(2);
  });

  it('keeps every mounted endpoint outside the list behind a 404', async () => {
    const auth = authWith();
    const paths = [...new Set(mountedPaths(auth))];
    expect(paths.length).toBeGreaterThan(40);
    const reachable = paths.filter((path) => isClosedRegistrationAuthPath(path, { email: true, together: false })).sort();
    expect(reachable).toMatchInlineSnapshot(`
      [
        "/change-password",
        "/error",
        "/get-session",
        "/list-sessions",
        "/magic-link/verify",
        "/ok",
        "/passkey/delete-passkey",
        "/passkey/generate-authenticate-options",
        "/passkey/generate-register-options",
        "/passkey/list-user-passkeys",
        "/passkey/update-passkey",
        "/passkey/verify-authentication",
        "/passkey/verify-registration",
        "/request-password-reset",
        "/reset-password",
        "/reset-password/:token",
        "/revoke-other-sessions",
        "/revoke-session",
        "/revoke-sessions",
        "/send-verification-email",
        "/sign-in/email",
        "/sign-in/magic-link",
        "/sign-out",
        "/two-factor/disable",
        "/two-factor/enable",
        "/two-factor/generate-backup-codes",
        "/two-factor/get-totp-uri",
        "/two-factor/send-otp",
        "/two-factor/verify-backup-code",
        "/two-factor/verify-otp",
        "/two-factor/verify-totp",
        "/update-user",
        "/verify-email",
        "/verify-password",
      ]
    `);
    const refused = paths.filter((path) => !reachable.includes(path));
    for (const path of refused) {
      const url = path.replaceAll(/:[a-z]+/gi, 'google');
      for (const body of [undefined, {}]) {
        const response = await auth.handler(authRequest(BASE_URL, url, body));
        expect([url, response.status]).toEqual([url, 404]);
      }
    }
  });
});

describe('closed registration does not say which address has an account', () => {
  it('answers a wrong password, an account without a password and an unknown address alike', async () => {
    const auth = authWith();
    const [wrong, bare, unknown] = await Promise.all([KNOWN, BARE, UNKNOWN].map(async (email) => answer(await signIn(auth, email, 'not the password'))));
    expect(wrong?.status).toBe(401);
    expect(bare).toEqual(wrong);
    expect(unknown).toEqual(wrong);
  });

  it.each([
    ['/sign-in/magic-link', { callbackURL: '/app' }],
    ['/request-password-reset', { redirectTo: `${BASE_URL}/reset-password` }],
  ])('answers %s for a known and an unknown address alike', async (path, body) => {
    const auth = authWith();
    const known = await answer(await post(auth, path, { ...body, email: KNOWN }));
    const unknown = await answer(await post(auth, path, { ...body, email: UNKNOWN }));
    expect(known.status).toBe(200);
    expect(unknown).toEqual(known);
    await mailed(KNOWN);
    expect(sent.map((mail) => mail.to)).toEqual([KNOWN]);
  });

  it('answers a magic link before a slow or failing relay is done', async () => {
    const failing = authWith({ email: { sendMail: () => new Promise((_resolve, reject) => { setTimeout(() => reject(new Error('relay down')), 50); }) } });
    const known = await answer(await post(failing, '/sign-in/magic-link', { email: KNOWN, callbackURL: '/app' }));
    const unknown = await answer(await post(failing, '/sign-in/magic-link', { email: UNKNOWN, callbackURL: '/app' }));
    expect(known).toEqual(unknown);
    expect(known.status).toBe(200);
  });
});

describe('closed registration without a mail transport', () => {
  it.each([
    ['/sign-in/magic-link', { email: KNOWN, callbackURL: '/app' }],
    ['/request-password-reset', { email: KNOWN, redirectTo: `${BASE_URL}/reset-password` }],
    ['/send-verification-email', { email: KNOWN }],
  ])('answers 404 on %s and writes no link anywhere', async (path, body) => {
    const written: string[] = [];
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => { written.push(String(chunk)); return true; });
    }
    const verifications = await pool.query('SELECT 1 FROM verification');
    const response = await answer(await post(authWith({ email: null }), path, body));
    vi.restoreAllMocks();
    expect(response).toEqual({ status: 404, body: '' });
    expect(written.join('')).not.toMatch(/token|reset-password|magic-link/);
    expect((await pool.query('SELECT 1 FROM verification')).rows).toHaveLength(verifications.rows.length);
  });

  it('still signs an existing account in', async () => {
    expect((await signIn(authWith({ email: null }), KNOWN, PASSWORD)).status).toBe(200);
  });
});

describe('the password link', () => {
  const NEXT = 'a second good password';

  it('sets the first password of an account that has none, once', async () => {
    const auth = authWith({ email: null });
    expect((await signIn(auth, BARE, NEXT)).status).toBe(401);
    expect(await issueLink(BARE, 'first')).toBe(true);
    expect((await setPassword(auth, 'first', NEXT)).status).toBe(200);
    expect((await signIn(auth, BARE, NEXT)).status).toBe(200);
    expect((await setPassword(auth, 'first', 'yet another password')).status).toBe(400);
    expect((await signIn(auth, BARE, NEXT)).status).toBe(200);
  });

  it('ends every session of the account and keeps those of others', async () => {
    const auth = authWith({ email: null });
    await issueLink(BARE, 'other');
    await setPassword(auth, 'other', NEXT);
    await signIn(auth, BARE, NEXT);
    const cookie = cookieHeader(await signIn(auth, KNOWN, PASSWORD));
    const session = async () => z.object({ user: z.object({ email: z.string() }) }).nullable()
      .parse(await (await auth.handler(authRequest(BASE_URL, '/get-session', undefined, { cookie }))).json());
    expect((await session())?.user.email).toBe(KNOWN);
    await issueLink(KNOWN, 'recovery');
    expect((await setPassword(auth, 'recovery', NEXT)).status).toBe(200);
    expect(await session()).toBeNull();
    expect((await signIn(auth, KNOWN, PASSWORD)).status).toBe(401);
    expect((await pool.query("SELECT 1 FROM session WHERE user_id = 'user-bare'")).rows).toHaveLength(1);
  });

  it('refuses an expired link', async () => {
    await issueLink(KNOWN, 'expired', new Date(Date.now() - 1_000));
    expect((await setPassword(authWith({ email: null }), 'expired', NEXT)).status).toBe(400);
  });

  it('replaces an earlier link and an earlier reset mail of the same account only', async () => {
    const auth = authWith();
    await post(auth, '/request-password-reset', { email: KNOWN, redirectTo: `${BASE_URL}/reset-password` });
    const mailToken = new URL(await mailed(KNOWN)).pathname.split('/').at(-1) ?? '';
    expect(mailToken).not.toBe('');
    await issueLink(BARE, 'of-another-account');
    await issueLink(KNOWN, 'earlier');
    await issueLink(KNOWN, 'latest');
    expect((await setPassword(auth, mailToken, NEXT)).status).toBe(400);
    expect((await setPassword(auth, 'earlier', NEXT)).status).toBe(400);
    expect((await setPassword(auth, 'latest', NEXT)).status).toBe(200);
    expect((await setPassword(auth, 'of-another-account', NEXT)).status).toBe(200);
  });

  it('is not issued for an unknown address', async () => {
    expect(await issueLink(UNKNOWN, 'nobody')).toBe(false);
    expect((await setPassword(authWith({ email: null }), 'nobody', NEXT)).status).toBe(400);
  });
});

describe('stronger sign-in after the first password', () => {
  it('enrols a second factor that the next sign-in asks for', async () => {
    const auth = authWith({ email: null });
    const cookie = cookieHeader(await signIn(auth, KNOWN, PASSWORD));
    const enabled = await post(auth, '/two-factor/enable', { password: PASSWORD }, { cookie });
    const { totpURI } = z.object({ totpURI: z.string() }).parse(await enabled.json());
    const code = generateSync({ secret: new URL(totpURI).searchParams.get('secret') ?? '' });
    expect((await post(auth, '/two-factor/verify-totp', { code }, { cookie })).status).toBe(200);
    expect(await (await signIn(auth, KNOWN, PASSWORD)).json()).toMatchObject({ twoFactorRedirect: true });
  });

  it('starts a passkey registration after the password is confirmed', async () => {
    const auth = authWith({ email: null });
    const cookie = cookieHeader(await signIn(auth, KNOWN, PASSWORD));
    const register = (sent: string) => auth.handler(authRequest(BASE_URL, '/passkey/generate-register-options', undefined, { cookie: sent }));
    expect((await register(cookie)).status).not.toBe(200);
    const confirmed = await post(auth, '/verify-password', { password: PASSWORD }, { cookie });
    const options = await register(`${cookie}; ${cookieHeader(confirmed)}`);
    expect(options.status).toBe(200);
    expect(await options.json()).toMatchObject({ rp: { id: 'localhost' } });
  });
});

describe('the other policies', () => {
  it('still register an account under open', async () => {
    const response = await post(authWith({ signInPolicy: 'open' }), '/sign-up/email', { email: UNKNOWN, name: 'Stranger', password: PASSWORD });
    expect(response.status).toBe(200);
    expect(await count('user')).toBe(3);
  });
});
