import { toProblem } from '@taskoid/contract';
import { apiTokenScopeSchema, err, ok, unauthorized, unavailable, type ApiTokenScope, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { FileLockTimeoutError, grantFingerprint, sameOrigin, type OAuthCredentialStore, type OAuthCredentials } from './oauth-credentials.js';

const accessTokenResponseSchema = z.object({
  access_token: z.string().startsWith('tkat_'),
  token_type: z.string().refine((value) => value.toLowerCase() === 'bearer'),
  expires_in: z.number().int().positive(),
  refresh_token: z.string().startsWith('tkrt_').optional(),
  scope: z.string().optional(),
});

export type AccessTokenResponse = z.output<typeof accessTokenResponseSchema>;
type TokenResponse = AccessTokenResponse & { refresh_token: string };

export const tokenPairOf = (response: AccessTokenResponse): TokenResponse | null =>
  response.refresh_token === undefined ? null : { ...response, refresh_token: response.refresh_token };

const oauthErrorSchema = z.object({ error: z.string().regex(/^[\x20-\x7e]{1,64}$/), error_description: z.string().max(500).optional() });

export interface TokenGrantFailure {
  kind: 'invalid_grant' | 'rejected' | 'network';
  error: string | null;
  message: string;
}

const ENDPOINT_TIMEOUT_MS = 10_000;
const PENDING_SAVE_LOCK_TIMEOUT_MS = 100;

export const postForm = async (
  endpoint: string,
  fields: Record<string, string>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Result<{ status: number; body: unknown }, null>> => {
  const timeout = AbortSignal.timeout(ENDPOINT_TIMEOUT_MS);
  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(fields).toString(),
      redirect: 'error',
      signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
    });
    const text = await response.text();
    let body: unknown = null;
    try {
      body = text === '' ? null : JSON.parse(text);
    } catch {
      body = null;
    }
    return ok({ status: response.status, body });
  } catch {
    return err(null);
  }
};

export const requestAccessToken = async (
  endpoint: string,
  fields: Record<string, string>,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Result<AccessTokenResponse, TokenGrantFailure>> => {
  const posted = await postForm(endpoint, fields, fetchImpl, signal);
  if (!posted.ok) return err({ kind: 'network', error: null, message: `Could not reach the token endpoint ${endpoint}` });
  const { status, body } = posted.value;
  if (status === 200) {
    const parsed = accessTokenResponseSchema.safeParse(body);
    return parsed.success ? ok(parsed.data) : err({ kind: 'rejected', error: null, message: 'The token endpoint returned a response that is not an OAuth access token' });
  }
  const failure = oauthErrorSchema.safeParse(body);
  const code = failure.success ? failure.data.error : `HTTP ${String(status)}`;
  const description = failure.success && failure.data.error_description !== undefined ? `: ${failure.data.error_description}` : '';
  return err({
    kind: code === 'invalid_grant' ? 'invalid_grant' : 'rejected',
    error: failure.success ? failure.data.error : null,
    message: `The token endpoint refused the request (${code}${description})`,
  });
};

const requestTokens = async (
  endpoint: string,
  fields: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<Result<TokenResponse, TokenGrantFailure>> => {
  const granted = await requestAccessToken(endpoint, fields, fetchImpl);
  if (!granted.ok) return granted;
  const pair = tokenPairOf(granted.value);
  return pair === null ? err({ kind: 'rejected', error: null, message: 'The token endpoint returned a response that is not an OAuth token pair' }) : ok(pair);
};

const grantedScopes = (scope: string | undefined, fallback: readonly ApiTokenScope[]): ApiTokenScope[] => {
  const parsed = (scope ?? '').split(' ').flatMap((value) => {
    const result = apiTokenScopeSchema.safeParse(value);
    return result.success ? [result.data] : [];
  });
  return parsed.length > 0 ? parsed : [...fallback];
};

export type OAuthGrantContext = Omit<OAuthCredentials, 'accessToken' | 'refreshToken' | 'expiresAt'>;

export const credentialsFrom = (response: TokenResponse, context: OAuthGrantContext, nowMs: number): OAuthCredentials => ({
  accessToken: response.access_token,
  refreshToken: response.refresh_token,
  expiresAt: new Date(nowMs + response.expires_in * 1000).toISOString(),
  clientId: context.clientId,
  issuer: context.issuer,
  resource: context.resource,
  scopes: grantedScopes(response.scope, context.scopes),
  tokenEndpoint: context.tokenEndpoint,
  revocationEndpoint: context.revocationEndpoint,
});

export const revokeOAuthToken = async (
  endpoint: string | null,
  token: { value: string; hint: 'access_token' | 'refresh_token'; clientId: string; issuer: string },
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<boolean> => {
  if (endpoint === null || !sameOrigin(endpoint, token.issuer)) return false;
  const posted = await postForm(endpoint, { token: token.value, token_type_hint: token.hint, client_id: token.clientId }, fetchImpl, signal);
  return posted.ok && posted.value.status === 200;
};

export const revokeOAuthCredentials = async (credentials: OAuthCredentials, fetchImpl: typeof fetch): Promise<boolean> => {
  const { revocationEndpoint: endpoint, clientId, issuer } = credentials;
  const deadline = AbortSignal.timeout(ENDPOINT_TIMEOUT_MS);
  const refreshRevoked = await revokeOAuthToken(endpoint, { value: credentials.refreshToken, hint: 'refresh_token', clientId, issuer }, fetchImpl, deadline);
  const accessRevoked = await revokeOAuthToken(endpoint, { value: credentials.accessToken, hint: 'access_token', clientId, issuer }, fetchImpl, deadline);
  return refreshRevoked && accessRevoked;
};

type RefreshOutcome = 'busy' | 'refreshed' | 'signed_out' | 'failed';

const abortError = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted', 'AbortError');

const raceWithSignal = <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (signal === undefined) return work;
  if (signal.aborted) return Promise.reject(abortError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(abortError(signal));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
};

export interface OAuthSession {
  credentials: () => OAuthCredentials | null;
  signedOutClearFailed: () => boolean;
  ensureFresh: (signal?: AbortSignal) => Promise<RefreshOutcome | 'fresh'>;
  flushPendingSave: (signal?: AbortSignal) => Promise<RefreshOutcome | 'fresh'>;
  refresh: (staleAccessToken: string, signal?: AbortSignal) => Promise<RefreshOutcome>;
  signOut: () => Promise<boolean>;
}

interface OAuthSessionInput {
  initial: OAuthCredentials;
  store: OAuthCredentialStore;
  fetchImpl: typeof fetch;
  now?: () => number;
  refreshSkewMs?: number;
  onPersistError?: (message: string) => void;
  onInflight?: (done: Promise<void>) => void;
}

const redactTokens = (text: string): string => text.replace(/tk[a-z]{2}_[^\s'"`]+/g, '[redacted]');

const defaultPersistError = (message: string): void => {
  process.stderr.write(`${message}\n`);
};

export const createOAuthSession = ({
  initial,
  store,
  fetchImpl,
  now = Date.now,
  refreshSkewMs = 60_000,
  onPersistError = defaultPersistError,
  onInflight,
}: OAuthSessionInput): OAuthSession => {
  let current: OAuthCredentials | null = initial;
  let inflight: Promise<RefreshOutcome> | null = null;
  let pendingFlush: Promise<RefreshOutcome | 'fresh'> | null = null;
  let pendingSave = false;
  let saveWarningPrinted = false;
  let clearFailed = false;
  const spentRefreshTokens = new Set<string>();
  const nearExpiry = (credentials: OAuthCredentials): boolean => Date.parse(credentials.expiresAt) - now() <= refreshSkewMs;

  const warnSaveFailure = (error: unknown): void => {
    if (saveWarningPrinted) return;
    saveWarningPrinted = true;
    const detail = redactTokens(error instanceof Error ? error.message : String(error));
    onPersistError(
      `taskoid: warning: refreshed OAuth credentials could not be saved (${detail}); keeping them in memory for this command — the next command may require \`taskoid login\`.`,
    );
  };

  const warnClearFailure = (error: unknown): void => {
    const detail = redactTokens(error instanceof Error ? error.message : String(error));
    onPersistError(
      `taskoid: warning: expired or revoked OAuth credentials could not be removed from disk (${detail}); run \`taskoid logout\` or \`taskoid login\` once the config file is writable.`,
    );
  };

  const persistPendingUnderLock = (candidate: OAuthCredentials): void => {
    if (!pendingSave || current !== candidate) return;
    try {
      const latest = store.read();
      if (latest === null || !spentRefreshTokens.has(latest.refreshToken)) return;
      store.write(candidate);
      pendingSave = false;
      saveWarningPrinted = false;
    } catch (error) {
      warnSaveFailure(error);
    }
  };

  const adoptIfReplaced = (before: OAuthCredentials): RefreshOutcome | null => {
    let latest: OAuthCredentials | null;
    try {
      latest = store.read();
    } catch {
      return null;
    }
    if (latest !== null && (latest.refreshToken === before.refreshToken || spentRefreshTokens.has(latest.refreshToken))) return null;
    current = latest;
    pendingSave = false;
    saveWarningPrinted = false;
    clearFailed = false;
    return latest === null ? 'signed_out' : 'refreshed';
  };

  const rotate = (stale: string, signal?: AbortSignal): Promise<RefreshOutcome> => store.withLock(async () => {
    const stored = store.read();
    if (stored === null) {
      current = null;
      pendingSave = false;
      saveWarningPrinted = false;
      clearFailed = false;
      return 'signed_out';
    }
    const source = spentRefreshTokens.has(stored.refreshToken)
      ? (current !== null && !spentRefreshTokens.has(current.refreshToken) ? current : null)
      : stored;
    if (source === null) return 'failed';
    if (source.accessToken !== stale && !nearExpiry(source)) {
      current = source;
      pendingSave = false;
      saveWarningPrinted = false;
      clearFailed = false;
      return 'refreshed';
    }
    if (signal?.aborted) {
      persistPendingUnderLock(source);
      return 'failed';
    }
    if (!sameOrigin(source.tokenEndpoint, source.issuer)) {
      persistPendingUnderLock(source);
      return 'failed';
    }
    const granted = await requestTokens(source.tokenEndpoint, {
      grant_type: 'refresh_token', refresh_token: source.refreshToken, client_id: source.clientId, resource: source.resource,
    }, fetchImpl);
    if (!granted.ok) {
      if (granted.error.kind !== 'invalid_grant') {
        persistPendingUnderLock(source);
        return 'failed';
      }
      spentRefreshTokens.add(source.refreshToken);
      const replaced = adoptIfReplaced(stored);
      if (replaced !== null) return replaced;
      current = null;
      pendingSave = false;
      saveWarningPrinted = false;
      try {
        store.write(null);
        clearFailed = false;
      } catch (error) {
        clearFailed = true;
        warnClearFailure(error);
      }
      return 'signed_out';
    }
    spentRefreshTokens.add(source.refreshToken);
    const replaced = adoptIfReplaced(stored);
    if (replaced !== null) return replaced;
    const rotated = { ...credentialsFrom(granted.value, source, now()), grantFingerprint: grantFingerprint(source) };
    current = rotated;
    clearFailed = false;
    try {
      store.write(rotated);
      pendingSave = false;
      saveWarningPrinted = false;
    } catch (error) {
      pendingSave = true;
      warnSaveFailure(error);
    }
    return 'refreshed';
  }, signal === undefined ? undefined : { signal });

  const flushPendingSave = (signal?: AbortSignal): Promise<RefreshOutcome | 'fresh'> => {
    if (current === null) return Promise.resolve('signed_out');
    if (!pendingSave) return Promise.resolve('fresh');
    if (inflight !== null) return raceWithSignal(inflight, signal);
    if (pendingFlush !== null) return raceWithSignal(pendingFlush, signal);
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const candidate = current;
    const lockTimeout = AbortSignal.timeout(PENDING_SAVE_LOCK_TIMEOUT_MS);
    const lockSignal = signal === undefined ? lockTimeout : AbortSignal.any([signal, lockTimeout]);
    const started = store.withLock(async (): Promise<RefreshOutcome | 'fresh'> => {
      if (!pendingSave || current !== candidate) return current === null ? 'signed_out' : 'fresh';
      const stored = store.read();
      if (stored === null) {
        current = null;
        pendingSave = false;
        saveWarningPrinted = false;
        clearFailed = false;
        return 'signed_out';
      }
      if (stored.refreshToken === candidate.refreshToken) {
        pendingSave = false;
        saveWarningPrinted = false;
        return 'fresh';
      }
      if (!spentRefreshTokens.has(stored.refreshToken)) {
        current = stored;
        pendingSave = false;
        saveWarningPrinted = false;
        return 'refreshed';
      }
      store.write(candidate);
      pendingSave = false;
      saveWarningPrinted = false;
      return 'fresh';
    }, { signal: lockSignal }).catch((error: unknown): RefreshOutcome | 'fresh' => {
      if (pendingSave && !lockTimeout.aborted && !signal?.aborted) warnSaveFailure(error);
      return 'fresh';
    }).finally(() => {
      pendingFlush = null;
    });
    pendingFlush = started;
    return raceWithSignal(started, signal);
  };

  const refresh = (stale: string, signal?: AbortSignal): Promise<RefreshOutcome> => {
    if (current === null) return Promise.resolve('signed_out');
    if (inflight !== null) return raceWithSignal(inflight, signal);
    if (current.accessToken !== stale) return Promise.resolve('refreshed');
    if (signal?.aborted) return Promise.reject(abortError(signal));
    const started = rotate(stale, signal).catch((error: unknown): RefreshOutcome => error instanceof FileLockTimeoutError ? 'busy' : 'failed').finally(() => {
      inflight = null;
    });
    inflight = started;
    onInflight?.(started.then(() => undefined));
    return raceWithSignal(started, signal);
  };

  return {
    credentials: () => current,
    signedOutClearFailed: () => clearFailed,
    ensureFresh: async (signal?: AbortSignal) => {
      if (current === null) return 'signed_out';
      if (nearExpiry(current)) return refresh(current.accessToken, signal);
      return pendingSave ? flushPendingSave(signal) : 'fresh';
    },
    flushPendingSave,
    refresh,
    signOut: () => store.withLock(async () => {
      const stored = store.read();
      current = null;
      pendingSave = false;
      saveWarningPrinted = false;
      clearFailed = false;
      if (stored === null) return false;
      try {
        return await revokeOAuthCredentials(stored, fetchImpl);
      } finally {
        if (store.read()?.refreshToken === stored.refreshToken) store.write(null);
      }
    }),
  };
};

export const OAUTH_SIGNED_OUT_MESSAGE =
  'Your Taskoid OAuth sign-in expired or was revoked, so the stored OAuth tokens were removed. Run `taskoid login` to sign in again.';

const OAUTH_SIGNED_OUT_UNCLEARED_MESSAGE =
  'Your Taskoid OAuth sign-in expired or was revoked, and the stored OAuth tokens could not be removed from disk. Run `taskoid login` to sign in again.';

export const OAUTH_FOREIGN_ORIGIN_MESSAGE =
  'The stored OAuth sign-in was issued for a different server than this one, so its tokens were not sent. Run `taskoid login` to sign in here.';

const requestUrl = (input: RequestInfo | URL): string => typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const requestPath = (input: RequestInfo | URL): string => {
  const raw = requestUrl(input);
  return URL.canParse(raw) ? new URL(raw).pathname : raw;
};

const localUnauthorized = (input: RequestInfo | URL, message: string): Response => new Response(
  JSON.stringify(toProblem(unauthorized(message), {
    instance: requestPath(input), requestId: `local-${Date.now().toString(36)}`,
  })),
  { status: 401, headers: { 'content-type': 'application/problem+json' } },
);

const busyResponse = (input: RequestInfo | URL): Response => new Response(
  JSON.stringify(toProblem(unavailable(new FileLockTimeoutError().message), {
    instance: requestPath(input), requestId: `local-${Date.now().toString(36)}`,
  })),
  { status: 503, headers: { 'content-type': 'application/problem+json' } },
);

const signedOutResponse = (input: RequestInfo | URL, clearFailed: boolean): Response =>
  localUnauthorized(input, clearFailed ? OAUTH_SIGNED_OUT_UNCLEARED_MESSAGE : OAUTH_SIGNED_OUT_MESSAGE);

const servesRequest = (credentials: OAuthCredentials, input: RequestInfo | URL): boolean =>
  sameOrigin(requestUrl(input), credentials.issuer) && sameOrigin(requestUrl(input), credentials.resource);

const withBearer = (init: RequestInit | undefined, accessToken: string): RequestInit => {
  const headers = new Headers(init?.headers);
  headers.set('authorization', `Bearer ${accessToken}`);
  return { ...init, headers };
};

export const bearerFetch = (credentials: OAuthCredentials, inner: typeof fetch): typeof fetch => (input, init) =>
  servesRequest(credentials, input)
    ? inner(input, withBearer(init, credentials.accessToken))
    : Promise.resolve(localUnauthorized(input, OAUTH_FOREIGN_ORIGIN_MESSAGE));

export const oauthFetch = (session: OAuthSession, inner: typeof fetch): typeof fetch => async (input, init) => {
  const signal = init?.signal ?? undefined;
  const initial = session.credentials();
  if (initial !== null && !servesRequest(initial, input)) return localUnauthorized(input, OAUTH_FOREIGN_ORIGIN_MESSAGE);
  if (signal?.aborted) throw abortError(signal);
  if (await session.ensureFresh(signal) === 'busy') return busyResponse(input);
  if (signal?.aborted) throw abortError(signal);
  const before = session.credentials();
  if (before === null) return signedOutResponse(input, session.signedOutClearFailed());
  const first = await bearerFetch(before, inner)(input, init);
  if (first.status !== 401) return first;
  const outcome = await session.refresh(before.accessToken, signal);
  if (signal?.aborted) throw abortError(signal);
  if (outcome === 'busy') return busyResponse(input);
  if (outcome === 'signed_out') return signedOutResponse(input, session.signedOutClearFailed());
  const after = session.credentials();
  if (after === null || after.accessToken === before.accessToken) return first;
  return bearerFetch(after, inner)(input, init);
};
