import { createAuthClient } from 'better-auth/client';
import { magicLinkClient, twoFactorClient } from 'better-auth/client/plugins';
import { passkeyClient } from '@better-auth/passkey/client';
import { z } from 'zod';

import type { AuthClientPort, PasskeyInfo } from '@taskoid/client';
import { appError, err, ok, type AppError, type Result } from '@taskoid/domain';

type SignInInput = Parameters<AuthClientPort['signIn']>[0];

const authErrorSchema = z.object({
  code: z.string().optional(),
  message: z.string().optional(),
});

const toResult = <T>(value: T, error: { message?: string | undefined; status: number } | null): Result<T, AppError> => {
  if (!error) return ok(value);
  const code =
    error.status === 401
      ? 'unauthorized'
      : error.status === 403
        ? 'forbidden'
        : error.status === 429
          ? 'rate_limited'
          : error.status === 400 || error.status === 422
            ? 'validation'
            : 'internal';
  return err(appError(code, error.message ?? 'Authentication failed'));
};

const readAuthError = async (response: Response): Promise<{ message?: string | undefined; status: number }> => {
  try {
    const payload: unknown = await response.json();
    const parsed = authErrorSchema.safeParse(payload);
    return {
      status: response.status,
      message: parsed.success ? (parsed.data.message ?? parsed.data.code) : response.statusText,
    };
  } catch {
    return { status: response.status, message: response.statusText };
  }
};

/**
 * One raw POST to a Better Auth route (CLI transport). Spelling a Better Auth
 * HTTP path is only sanctioned inside the auth adapters (`server/adapters/auth`,
 * `packages/auth-client`); the CLI has no browser
 * client, so it talks to the routes directly with the CSRF `Origin` header and
 * an optional bearer token for the authenticated (2FA) endpoints.
 */
const postCliAuth = async (
  baseUrl: string,
  path: string,
  body: unknown,
  bearer: string | null,
): Promise<Result<unknown, AppError>> => {
  let response: Response;
  try {
    response = await fetch(new URL(path, baseUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: baseUrl,
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify(body),
      credentials: 'include',
    });
  } catch (cause) {
    return err(appError('internal', `Network error calling ${path}: ${String(cause)}`));
  }
  if (!response.ok) return toResult(null, await readAuthError(response));
  try {
    return ok(await response.json());
  } catch {
    return ok(null);
  }
};

export interface SignInCookieProbe {
  ok: boolean;
  status: number;
  body: string;
  /** The raw `Set-Cookie` header values Better Auth emitted on the sign-in. */
  setCookie: string[];
}

/**
 * A raw sign-in used only by the smoke gate to assert the session cookie's
 * hardening (HttpOnly + SameSite=Lax + Secure-on-https). It lives here because
 * spelling a Better Auth HTTP route is only sanctioned inside the auth adapters
 * (`server/adapters/auth`, `packages/auth-client`); the port deliberately hides
 * cookies, so this returns the raw `Set-Cookie` strings the assertion parses
 * (see architecture §Security baseline).
 */
export const probeSignInCookies = async (
  baseUrl: string,
  input: SignInInput,
): Promise<SignInCookieProbe> => {
  const response = await fetch(new URL('/api/auth/sign-in/email', baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify(input),
  });
  return {
    ok: response.ok,
    status: response.status,
    body: response.ok ? '' : await response.text(),
    setCookie: response.headers.getSetCookie(),
  };
};

const PROBE_ADDRESS = 'verify-cutover@example.invalid';

/** Bodies that create nothing even on a server that wrongly leaves the route open: the sign-up password is too short. */
const AUTH_ROUTE_PROBES = {
  'sign-in': { path: '/api/auth/sign-in/email', body: { email: PROBE_ADDRESS, password: 'not-the-password-of-anyone' } },
  'sign-up': { path: '/api/auth/sign-up/email', body: { name: 'Verify', email: PROBE_ADDRESS, password: 'short' } },
  'magic-link': { path: '/api/auth/sign-in/magic-link', body: { email: PROBE_ADDRESS, callbackURL: '/app' } },
  'password-reset': { path: '/api/auth/request-password-reset', body: { email: PROBE_ADDRESS } },
} as const;

export type AuthRouteProbe = keyof typeof AUTH_ROUTE_PROBES;

/** One anonymous request to a sign-in route, for the checks a deploy runs from outside. */
export const probeAuthRoute = async (
  baseUrl: string,
  route: AuthRouteProbe,
  headers: Readonly<Record<string, string>> = {},
): Promise<{ status: number; body: string }> => {
  const { path, body } = AUTH_ROUTE_PROBES[route];
  const response = await fetch(new URL(path, baseUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: baseUrl, ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.text() };
};

/**
 * Follow a magic-link verification URL and return the session bearer token
 * (US-026, CLI/smoke path). A non-browser client has no cookie jar, so it reads
 * the `set-auth-token` the bearer plugin emits on the sign-in the verify route
 * performs. `redirect: 'manual'` keeps the 302→callbackURL from being chased so
 * the token header on the verify response itself is read. Spelling the verify
 * route is sanctioned here, inside the auth client adapter.
 */
export const followMagicLink = async (url: string): Promise<Result<{ token: string | null }, AppError>> => {
  let response: Response;
  try {
    response = await fetch(url, { method: 'GET', redirect: 'manual' });
  } catch (cause) {
    return err(appError('internal', `Network error following the magic link: ${String(cause)}`));
  }
  // A 4xx (expired/invalid token) is the only failure; a 2xx or 302 both mean
  // the session was minted.
  if (response.status >= 400) return toResult({ token: null }, await readAuthError(response));
  return ok({ token: response.headers.get('set-auth-token') });
};

const upstreamUrlSchema = z.object({
  url: z.url({ protocol: /^https?$/ }),
});

const upstreamUnavailable = () =>
  err(appError('sign_in_unavailable', 'Sign-in with Together is temporarily unavailable'));

const socialUrlSchema = z.object({ url: z.string().optional(), redirect: z.boolean().optional() });
const totpEnableSchema = z.object({ totpURI: z.string(), backupCodes: z.array(z.string()) });
const tokenSchema = z.object({ token: z.string().nullable() });
const authSessionSchema = z.object({
  token: z.string().nullable().optional(),
  twoFactorRedirect: z.boolean().optional(),
});

const readAuthSession = (data: unknown, token: string | null = null) => {
  const parsed = authSessionSchema.safeParse(data);
  return {
    token: token ?? (parsed.success ? (parsed.data.token ?? null) : null),
    twoFactorRedirect: parsed.success ? (parsed.data.twoFactorRedirect ?? false) : false,
  };
};

/** Better Auth implementation of the client-side auth port. */
export const createBetterAuthClientAdapter = (baseUrl: string): AuthClientPort => {
  const client = createAuthClient({
    baseURL: baseUrl === '' ? undefined : baseUrl,
    plugins: [magicLinkClient(), twoFactorClient(), passkeyClient()],
  });

  const verifyPasskeyPassword = async (password: string) => {
    const response = await client.$fetch('/verify-password', {
      method: 'POST',
      body: { password },
    });
    return toResult(undefined, response.error);
  };

  return {
    signUp: async ({ name, email, password }) => {
      const response = await client.signUp.email({ name, email, password });
      return toResult(readAuthSession(response.data), response.error);
    },
    signIn: async ({ email, password }) => {
      const response = await client.signIn.email({ email, password });
      return toResult(readAuthSession(response.data), response.error);
    },
    signOut: async () => toResult(undefined, (await client.signOut()).error),
    changePassword: async ({ currentPassword, newPassword, revokeOtherSessions }) =>
      toResult(
        undefined,
        (await client.changePassword({ currentPassword, newPassword, revokeOtherSessions })).error,
      ),
    requestMagicLink: async ({ email, callbackURL }) => {
      const response = await client.signIn.magicLink({ email, ...(callbackURL ? { callbackURL } : {}) });
      return toResult(undefined, response.error);
    },
    sendVerificationEmail: async ({ email, callbackURL }) => {
      const response = await client.sendVerificationEmail({
        email,
        ...(callbackURL ? { callbackURL } : {}),
      });
      return toResult(undefined, response.error);
    },
    requestPasswordReset: async ({ email, redirectTo }) => {
      const response = await client.requestPasswordReset({ email, redirectTo });
      return toResult(undefined, response.error);
    },
    resetPassword: async ({ token, newPassword }) => {
      const response = await client.resetPassword({ token, newPassword });
      return toResult(undefined, response.error);
    },
    signInSocial: async ({ provider, callbackURL }) => {
      const response = await client.signIn.social({ provider, ...(callbackURL ? { callbackURL } : {}) });
      if (response.error) return toResult({ url: null }, response.error);
      const parsed = socialUrlSchema.safeParse(response.data);
      return ok({ url: parsed.success ? (parsed.data.url ?? null) : null });
    },
    signInUpstream: async ({ callbackURL }) => {
      const response = await client.$fetch('/sign-in/together', {
        method: 'POST',
        body: { callbackURL },
      });
      if (response.error) {
        return response.error.status === 503 ? upstreamUnavailable() : toResult({ url: '' }, response.error);
      }
      const parsed = upstreamUrlSchema.safeParse(response.data);
      return parsed.success ? ok({ url: parsed.data.url }) : upstreamUnavailable();
    },
    enableTwoFactor: async ({ password }) => {
      const response = await client.twoFactor.enable({ password });
      if (response.error) return toResult({ totpURI: '', backupCodes: [] }, response.error);
      const parsed = totpEnableSchema.safeParse(response.data);
      if (!parsed.success) return err(appError('internal', 'Two-factor enable returned an unexpected shape'));
      return ok(parsed.data);
    },
    verifyTotp: async ({ code }) => {
      const response = await client.twoFactor.verifyTotp({ code });
      return toResult(readAuthSession(response.data), response.error);
    },
    verifyBackupCode: async ({ code }) => {
      const response = await client.twoFactor.verifyBackupCode({ code });
      return toResult(readAuthSession(response.data), response.error);
    },
    disableTwoFactor: async ({ password }) => toResult(undefined, (await client.twoFactor.disable({ password })).error),
    registerPasskey: async ({ name, password }) => {
      const verified = await verifyPasskeyPassword(password);
      if (!verified.ok) return verified;
      return toResult(undefined, (await client.passkey.addPasskey({ name })).error);
    },
    listPasskeys: async () => {
      const response = await client.passkey.listUserPasskeys();
      if (response.error) return toResult<PasskeyInfo[]>([], response.error);
      const list = (response.data ?? []).map((row) => ({
        id: row.id,
        name: row.name ?? '',
        createdAt: new Date(row.createdAt).toISOString(),
      }));
      return ok(list);
    },
    removePasskey: async ({ id, password }) => {
      const verified = await verifyPasskeyPassword(password);
      if (!verified.ok) return verified;
      return toResult(undefined, (await client.passkey.deletePasskey({ id })).error);
    },
    signInPasskey: async () => {
      const response = await client.signIn.passkey();
      return toResult(readAuthSession(response.data), response.error);
    },
  };
};

export const createCliAuthAdapter = (
  baseUrl: string,
  onToken: (token: string) => void,
  token: () => string | null = () => null,
): AuthClientPort => {
  const postWithSession = async (path: string, body: unknown, onSuccessToken = false): Promise<Result<unknown, AppError>> => {
    let response: Response;
    try {
      response = await fetch(new URL(path, baseUrl), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: baseUrl,
          ...(token() ? { authorization: `Bearer ${token()}` } : {}),
        },
        body: JSON.stringify(body),
        credentials: 'include',
      });
    } catch (cause) {
      return err(appError('internal', `Network error calling ${path}: ${String(cause)}`));
    }
    if (!response.ok) return toResult(null, await readAuthError(response));
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (onSuccessToken) {
      const emitted = response.headers.get('set-auth-token');
      if (emitted) onToken(emitted);
      return emitted ? ok({ token: emitted }) : ok(payload);
    }
    return ok(payload);
  };

  return {
    signUp: async (input) => {
      const result = await postWithSession('/api/auth/sign-up/email', input, true);
      if (!result.ok) return result;
      const emitted = tokenSchema.safeParse(result.value);
      return ok({ token: emitted.success ? emitted.data.token : null, twoFactorRedirect: false });
    },
    signIn: async (input) => {
      const result = await postWithSession('/api/auth/sign-in/email', input, true);
      if (!result.ok) return result;
      const emitted = tokenSchema.safeParse(result.value);
      return ok(readAuthSession(result.value, emitted.success ? emitted.data.token : null));
    },
    // Revoke the session server-side (bearer token), not just locally: the CLI
    // authenticates by token, so sign-out must reach Better Auth or the session
    // survives every logout. A no-token logout is a local-only no-op.
    signOut: async () => {
      const current = token();
      if (current === null) return ok(undefined);
      const result = await postCliAuth(baseUrl, '/api/auth/sign-out', {}, current);
      return result.ok ? ok(undefined) : result;
    },
    // `revokeOtherSessions` makes Better Auth delete EVERY session of the user —
    // the caller's included — and mint a replacement, emitted as `set-auth-token`.
    // Going through postWithSession persists that rotated token, so the CLI keeps
    // a live session instead of being silently signed out by its own request.
    changePassword: async (input) => {
      const result = await postWithSession('/api/auth/change-password', input, true);
      return result.ok ? ok(undefined) : result;
    },
    requestMagicLink: async ({ email, callbackURL }) => {
      const result = await postCliAuth(baseUrl, '/api/auth/sign-in/magic-link', { email, ...(callbackURL ? { callbackURL } : {}) }, null);
      return result.ok ? ok(undefined) : result;
    },
    sendVerificationEmail: async ({ email, callbackURL }) => {
      const result = await postCliAuth(
        baseUrl,
        '/api/auth/send-verification-email',
        { email, ...(callbackURL ? { callbackURL } : {}) },
        null,
      );
      return result.ok ? ok(undefined) : result;
    },
    requestPasswordReset: async ({ email, redirectTo }) => {
      const result = await postCliAuth(baseUrl, '/api/auth/request-password-reset', { email, redirectTo }, null);
      return result.ok ? ok(undefined) : result;
    },
    // The completion half consumes a token that only ever exists inside the
    // emailed link, and that link lands on the web app's reset form — so there is
    // nothing for a terminal to hold onto between the two halves.
    resetPassword: async () =>
      err(appError('validation', 'Finish the reset from the emailed link; it opens the web app.')),
    signInSocial: async ({ provider, callbackURL }) => {
      const result = await postCliAuth(baseUrl, '/api/auth/sign-in/social', { provider, ...(callbackURL ? { callbackURL } : {}) }, null);
      if (!result.ok) return result;
      const parsed = socialUrlSchema.safeParse(result.value);
      return ok({ url: parsed.success ? (parsed.data.url ?? null) : null });
    },
    signInUpstream: async () =>
      err(appError('validation', 'Sign in with Together from the web app.')),
    enableTwoFactor: async ({ password }) => {
      const result = await postCliAuth(baseUrl, '/api/auth/two-factor/enable', { password }, token());
      if (!result.ok) return result;
      const parsed = totpEnableSchema.safeParse(result.value);
      if (!parsed.success) return err(appError('internal', 'Two-factor enable returned an unexpected shape'));
      return ok(parsed.data);
    },
    verifyTotp: async ({ code }) => {
      const result = await postCliAuth(baseUrl, '/api/auth/two-factor/verify-totp', { code }, token());
      return result.ok ? ok(readAuthSession(result.value)) : result;
    },
    verifyBackupCode: async ({ code }) => {
      const result = await postCliAuth(baseUrl, '/api/auth/two-factor/verify-backup-code', { code }, token());
      return result.ok ? ok(readAuthSession(result.value)) : result;
    },
    disableTwoFactor: async ({ password }) => {
      const result = await postCliAuth(baseUrl, '/api/auth/two-factor/disable', { password }, token());
      return result.ok ? ok(undefined) : result;
    },
    // Passkeys drive a WebAuthn ceremony that only a browser can perform; the CLI
    // has no authenticator, so the passkey surface is unreachable here by design.
    registerPasskey: async () => err(appError('validation', 'Passkeys require a browser; manage them from the web app.')),
    listPasskeys: async () => err(appError('validation', 'Passkeys require a browser; manage them from the web app.')),
    removePasskey: async () => err(appError('validation', 'Passkeys require a browser; manage them from the web app.')),
    signInPasskey: async () => err(appError('validation', 'Passkeys require a browser; manage them from the web app.')),
  };
};
