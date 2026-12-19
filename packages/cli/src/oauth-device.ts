import { appError, err, notFound, ok, unauthorized, unavailable, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { OAUTH_CLIENT_ID } from './oauth-credentials.js';
import { discoverAuthorizationServer, requestedScopes, scopeParameter, tokenGrantError, trustedEndpoint, type OAuthGrant } from './oauth-login.js';
import { postForm, requestAccessToken } from './oauth-session.js';

const DEVICE_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
const DEFAULT_INTERVAL_SECONDS = 5;
const SLOW_DOWN_STEP_MS = 5_000;

const deviceAuthorizationSchema = z.object({
  device_code: z.string().min(1),
  user_code: z.string().min(1).max(64),
  verification_uri: z.url(),
  verification_uri_complete: z.url().optional(),
  expires_in: z.number().int().positive(),
  interval: z.number().int().nonnegative().optional(),
});

const oauthErrorSchema = z.object({ error: z.string().regex(/^[a-z_]{1,64}$/), error_description: z.string().max(500).optional() });

export interface DeviceLoginOptions {
  apiUrl: string;
  scopes?: readonly string[] | undefined;
  patIssue?: boolean;
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export interface DeviceLoginDeps {
  fetchImpl: typeof fetch;
  notify: (line: string) => void;
  now: () => number;
  sleep: (ms: number, signal?: AbortSignal) => Promise<boolean>;
}

const aborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

export const sleep = (ms: number, signal?: AbortSignal): Promise<boolean> => new Promise((resolve) => {
  if (aborted(signal)) {
    resolve(false);
    return;
  }
  const onAbort = (): void => {
    clearTimeout(timer);
    resolve(false);
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    resolve(true);
  }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

const cancelled = (): AppError => unauthorized('The device sign-in was cancelled; nothing was stored');

const deviceAuthorizationError = (status: number, body: unknown): AppError => {
  const failure = oauthErrorSchema.safeParse(body);
  const code = failure.success ? failure.data.error : `HTTP ${String(status)}`;
  const description = failure.success && failure.data.error_description !== undefined ? `: ${failure.data.error_description}` : '';
  if (status === 429) return appError('rate_limited', `The device authorization endpoint asked to slow down (${code}${description})`);
  return status >= 500 ? unavailable(`The device authorization endpoint failed (${code}${description})`) : unauthorized(`The device authorization endpoint refused the request (${code}${description})`);
};

export const authorizeOnDevice = async (options: DeviceLoginOptions, deps: DeviceLoginDeps): Promise<Result<OAuthGrant, AppError>> => {
  const discovered = await discoverAuthorizationServer(options.apiUrl, deps.fetchImpl, options.signal);
  if (aborted(options.signal)) return err(cancelled());
  if (!discovered.ok) return discovered;
  const metadata = discovered.value;
  if (metadata === null) return err(notFound(`${options.apiUrl} does not offer OAuth sign-in; use --email/--password or --token`));
  const deviceEndpoint = metadata.device_authorization_endpoint;
  if (deviceEndpoint === undefined) {
    return err(notFound(`${options.apiUrl} does not offer device sign-in; run \`taskoid login\` on a machine with a browser, or use --token`));
  }
  const scopes = requestedScopes(options.scopes, metadata);
  if (!scopes.ok) return scopes;
  const scope = scopeParameter(scopes.value, metadata, options.patIssue === true);
  if (!scope.ok) return scope;
  const resource = metadata.issuer;
  const started = await postForm(deviceEndpoint, { client_id: OAUTH_CLIENT_ID, scope: scope.value, resource }, deps.fetchImpl, options.signal);
  if (aborted(options.signal)) return err(cancelled());
  if (!started.ok) return err(unavailable(`Could not reach the device authorization endpoint ${deviceEndpoint}`));
  if (started.value.status !== 200) return err(deviceAuthorizationError(started.value.status, started.value.body));
  const parsed = deviceAuthorizationSchema.safeParse(started.value.body);
  if (!parsed.success) return err(unavailable('The device authorization endpoint returned an invalid response'));
  const device = parsed.data;
  const issuer = new URL(metadata.issuer);
  const pages = [device.verification_uri, device.verification_uri_complete].filter((page) => page !== undefined);
  if (!pages.every((page) => trustedEndpoint(page, issuer))) {
    return err(unavailable('The device authorization endpoint named a verification page outside the issuer origin'));
  }
  deps.notify(`To sign in to Taskoid, open ${device.verification_uri} and enter the code ${device.user_code}`);
  if (device.verification_uri_complete !== undefined) deps.notify(`Or open this URL, which carries the code: ${device.verification_uri_complete}`);

  const limitMs = Math.min(device.expires_in * 1000, options.timeoutMs ?? Number.POSITIVE_INFINITY);
  const deadline = deps.now() + limitMs;
  let intervalMs = (device.interval ?? DEFAULT_INTERVAL_SECONDS) * 1000;
  for (;;) {
    if (deps.now() + intervalMs > deadline) {
      return err(unauthorized(`No sign-in completed within ${String(Math.round(limitMs / 1000))} seconds; nothing was stored`));
    }
    if (!(await deps.sleep(intervalMs, options.signal))) return err(cancelled());
    const polled = await requestAccessToken(metadata.token_endpoint, {
      grant_type: DEVICE_GRANT_TYPE, device_code: device.device_code, client_id: OAUTH_CLIENT_ID, resource,
    }, deps.fetchImpl, options.signal);
    if (polled.ok) {
      return ok({
        issuer: metadata.issuer, resource, scopes: scopes.value, tokenEndpoint: metadata.token_endpoint,
        revocationEndpoint: metadata.revocation_endpoint ?? null, tokens: polled.value,
      });
    }
    if (aborted(options.signal)) return err(cancelled());
    const code = polled.error.error;
    if (code === 'slow_down') intervalMs += SLOW_DOWN_STEP_MS;
    else if (code === 'access_denied') return err(appError('sign_in_denied', 'The device sign-in was denied in the browser; nothing was stored'));
    else if (code === 'expired_token') return err(appError('auth_required', 'The device code expired before the sign-in was approved; nothing was stored, run the command again'));
    else if (code !== 'authorization_pending') return err(tokenGrantError(polled.error));
  }
};
