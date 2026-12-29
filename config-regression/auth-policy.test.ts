import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AUTH_POLICY, CLOSED_REGISTRATION_AUTH_PATHS, TOGETHER_ONLY_AUTH_PATHS, createAuth, isClosedRegistrationAuthPath } from '../server/adapters/auth/create-auth.js';
import { togetherRedirectUri } from '../server/adapters/auth/together-plugin.js';
import { createUpstreamOidc } from '../server/adapters/auth/upstream-oidc.js';
import { createDb } from '../server/adapters/db/client.js';
import { DEV_ONLY_SECRET, parseEnv } from '../server/app/env.js';
import { PASSWORD_MIN_LENGTH } from '@taskoid/domain';

/**
 * Behavioural config-regression probe for the auth policy the owner pinned on
 * 2026-08-02. It reads the values back off a REAL composed Better Auth instance
 * — not off the constants — so removing a knob from `createAuth`, or a provider
 * bump that moves a default the app relies on, fails `check` instead of shipping.
 * `createDb` opens no connection until a query runs, so this stays database-free.
 */
const probeDb = createDb('node-postgres', 'postgresql://probe:probe@localhost:1/probe');

const probeSettings = {
  secret: 'auth-policy-probe-secret-32-characters',
  baseUrl: 'http://localhost:46317',
  baseDomain: 'localhost',
  trustedOrigins: ['http://localhost:46317'],
  secureCookies: false,
  rateLimitEnabled: false,
  trustedProxies: [],
  email: { sendMail: async () => {} },
};

const auth = createAuth(probeDb, probeSettings);

const TOGETHER_ISSUER = 'https://id.together.example';

const together = {
  upstream: createUpstreamOidc({
    issuer: TOGETHER_ISSUER,
    clientId: 'auth-policy-probe',
    clientSecret: 'auth-policy-probe-client-secret',
    redirectUri: togetherRedirectUri(probeSettings.baseUrl),
    insecureIssuerAllowed: false,
  }),
  owner: { issuer: TOGETHER_ISSUER, subject: 'probe-subject', userId: 'probe-owner', requiredClaims: {} },
  report: () => {},
};

const withTogether = createAuth(probeDb, { ...probeSettings, together });
const togetherOnly = createAuth(probeDb, { ...probeSettings, together, signInPolicy: 'together-only' });

const closedRegistration = createAuth(probeDb, { ...probeSettings, signInPolicy: 'closed-registration', email: null });

const pluginIds = (composed: { options: { plugins: readonly { id: string }[] } }): string[] =>
  composed.options.plugins.map((plugin) => plugin.id);

const togetherBlock = {
  TOGETHER_OIDC_ISSUER: TOGETHER_ISSUER,
  TOGETHER_OIDC_CLIENT_ID: 'auth-policy-probe',
  TOGETHER_OIDC_CLIENT_SECRET: 'auth-policy-probe-client-secret',
  TOGETHER_OIDC_OWNER_SUBJECT: 'probe-subject',
  TOGETHER_OIDC_OWNER_USER_ID: 'probe-owner',
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
};

const hardenedEnv = {
  DB_DRIVER: 'node-postgres',
  BETTER_AUTH_SECRET: 'a-real-production-secret-value-of-48-characters',
  SECURE_COOKIES: 'true',
  APP_BASE_URL: 'https://taskoid.example',
  TENANT_CREATION: 'closed',
};

const refusedEnvKeys = (source: NodeJS.ProcessEnv): string[] => {
  const result = parseEnv(source);
  return result.success ? [] : Object.keys(result.error.flatten().fieldErrors).sort();
};

const twoFactorSchema = z.object({
  id: z.literal('two-factor'),
  options: z.object({
    totpOptions: z.object({ digits: z.number(), period: z.number() }),
    backupCodeOptions: z.object({ amount: z.number() }),
  }),
});

const twoFactorPlugin = auth.options.plugins.flatMap((plugin) => {
  const parsed = twoFactorSchema.safeParse(plugin);
  return parsed.success ? [parsed.data] : [];
})[0];

describe('session policy', () => {
  it('pins the 7-day expiry and the 1-day activity refresh explicitly', () => {
    expect(AUTH_POLICY.sessionExpiresInSeconds).toBe(60 * 60 * 24 * 7);
    expect(AUTH_POLICY.sessionUpdateAgeSeconds).toBe(60 * 60 * 24);
    expect(auth.options.session?.expiresIn).toBe(AUTH_POLICY.sessionExpiresInSeconds);
    expect(auth.options.session?.updateAge).toBe(AUTH_POLICY.sessionUpdateAgeSeconds);
  });

  it('keeps the refresh window inside the expiry, so activity really extends a session', () => {
    expect(AUTH_POLICY.sessionUpdateAgeSeconds).toBeLessThan(AUTH_POLICY.sessionExpiresInSeconds);
  });
});

describe('two-factor policy', () => {
  it('mints ten backup codes', () => {
    expect(AUTH_POLICY.twoFactorBackupCodeCount).toBe(10);
    expect(twoFactorPlugin?.options.backupCodeOptions.amount).toBe(10);
  });

  it('uses 6-digit TOTP codes on a 30-second period', () => {
    expect(AUTH_POLICY.totpDigits).toBe(6);
    expect(AUTH_POLICY.totpPeriodSeconds).toBe(30);
    expect(twoFactorPlugin?.options.totpOptions.digits).toBe(6);
    expect(twoFactorPlugin?.options.totpOptions.period).toBe(30);
  });
});

describe('password and email-verification policy', () => {
  it('hands the provider the same twelve-character floor the forms enforce', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(12);
    expect(auth.options.emailAndPassword?.minPasswordLength).toBe(PASSWORD_MIN_LENGTH);
  });

  it('keeps verification SOFT: mail on sign-up, but never a sign-in wall', () => {
    expect(auth.options.emailAndPassword?.requireEmailVerification).toBe(false);
    expect(auth.options.emailVerification?.sendOnSignUp).toBe(true);
    expect(auth.options.emailVerification?.sendVerificationEmail).toBeTypeOf('function');
  });
});

describe('upstream sign-in policy', () => {
  it('stays dormant without the Together block', () => {
    expect(pluginIds(auth)).not.toContain('together-sign-in');
    expect(pluginIds(auth)).not.toContain('together-only-routes');
    expect(auth.options.databaseHooks.session).toBeUndefined();
    expect(parseEnv({ DB_DRIVER: 'node-postgres', BETTER_AUTH_SECRET: DEV_ONLY_SECRET }).success).toBe(true);
  });

  it('mounts the sign-in and a thirty-day absolute session limit with the block', () => {
    expect(AUTH_POLICY.upstreamSessionMaxAgeSeconds).toBe(60 * 60 * 24 * 30);
    expect(pluginIds(withTogether)).toContain('together-sign-in');
    expect(pluginIds(withTogether)).not.toContain('together-only-routes');
    expect(withTogether.options.databaseHooks.session?.update.before).toBeTypeOf('function');
  });

  it('serves nothing but the session, second factor and Together routes under together-only', () => {
    expect(pluginIds(togetherOnly)).toContain('together-only-routes');
    expect(TOGETHER_ONLY_AUTH_PATHS).toEqual([
      '/ok',
      '/error',
      '/get-session',
      '/sign-out',
      '/list-sessions',
      '/revoke-session',
      '/revoke-sessions',
      '/revoke-other-sessions',
      '/update-user',
      '/sign-in/together',
      '/together/callback',
    ]);
  });

  it('refuses to boot on a partial block', () => {
    expect(
      refusedEnvKeys({
        DB_DRIVER: 'node-postgres',
        BETTER_AUTH_SECRET: DEV_ONLY_SECRET,
        TOGETHER_OIDC_ISSUER: TOGETHER_ISSUER,
      }),
    ).toEqual([
      'TOGETHER_OIDC_CLIENT_ID',
      'TOGETHER_OIDC_CLIENT_SECRET',
      'TOGETHER_OIDC_OWNER_SUBJECT',
      'TOGETHER_OIDC_OWNER_USER_ID',
      'TOGETHER_OIDC_OWNER_WORKSPACE_ID',
    ]);
  });

  it('refuses to boot together-only without the block and boots with it', () => {
    expect(refusedEnvKeys({ ...hardenedEnv, SIGN_IN_POLICY: 'together-only' })).toContain('SIGN_IN_POLICY');
    expect(refusedEnvKeys({ ...hardenedEnv, ...togetherBlock, SIGN_IN_POLICY: 'together-only' })).toEqual([]);
  });
});

describe('closed registration policy (ADR-0023)', () => {
  it('refuses new users in three independent places and links no upstream account by address', () => {
    expect(pluginIds(closedRegistration)).toContain('closed-registration-routes');
    expect(closedRegistration.options.emailAndPassword?.disableSignUp).toBe(true);
    expect(closedRegistration.options.databaseHooks.user.create.before).toBeTypeOf('function');
    expect(closedRegistration.options.account?.accountLinking.disableImplicitLinking).toBe(true);
    expect(closedRegistration.options.emailAndPassword?.revokeSessionsOnPasswordReset).toBe(true);
  });

  it('leaves the open policy without any of them', () => {
    expect(pluginIds(auth)).not.toContain('closed-registration-routes');
    expect(auth.options.emailAndPassword?.disableSignUp).toBe(false);
    expect(auth.options.databaseHooks.user.create.before).toBeUndefined();
    expect(auth.options.account).toBeUndefined();
  });

  it('wires no mailed link without a transport', () => {
    expect(pluginIds(closedRegistration)).not.toContain('magic-link');
    expect(closedRegistration.options.emailAndPassword?.sendResetPassword).toBeUndefined();
    expect(closedRegistration.options.emailVerification?.sendVerificationEmail).toBeUndefined();
    expect(closedRegistration.options.emailVerification?.sendOnSignUp).toBe(false);
  });

  it('serves only what an existing account needs', () => {
    expect(CLOSED_REGISTRATION_AUTH_PATHS).toEqual([
      '/ok',
      '/error',
      '/get-session',
      '/sign-in/email',
      '/sign-out',
      '/list-sessions',
      '/revoke-session',
      '/revoke-sessions',
      '/revoke-other-sessions',
      '/update-user',
      '/verify-password',
      '/change-password',
      '/reset-password',
    ]);
    const offline = { email: false, together: false };
    for (const path of ['/sign-in/magic-link', '/magic-link/verify', '/request-password-reset', '/reset-password/token', '/verify-email']) {
      expect([path, isClosedRegistrationAuthPath(path, offline)]).toEqual([path, false]);
      expect([path, isClosedRegistrationAuthPath(path, { ...offline, email: true })]).toEqual([path, true]);
    }
    for (const path of ['/sign-in/together', '/together/callback']) {
      expect([path, isClosedRegistrationAuthPath(path, offline)]).toEqual([path, false]);
      expect([path, isClosedRegistrationAuthPath(path, { ...offline, together: true })]).toEqual([path, true]);
    }
    for (const path of ['/sign-up/email', '/sign-in/social', '/callback/google', '/link-social', '/sign-in/email/', '/SIGN-UP/email']) {
      expect([path, isClosedRegistrationAuthPath(path, { email: true, together: true })]).toEqual([path, false]);
    }
  });

  it('boots only hardened, or as local play outside production', () => {
    const closed = { ...hardenedEnv, SIGN_IN_POLICY: 'closed-registration', EMAIL_TRANSPORT: 'none' };
    expect(refusedEnvKeys(closed)).toEqual([]);
    expect(refusedEnvKeys({ ...closed, TENANT_CREATION: 'open' })).toEqual(['TENANT_CREATION']);
    expect(refusedEnvKeys({ ...closed, AUTH_RATE_LIMIT: 'off' })).toEqual(['AUTH_RATE_LIMIT']);
  });
});
