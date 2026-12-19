import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

import { API_TOKEN_SCOPES, apiTokenScopeSchema, appError, err, notFound, ok, unauthorized, unavailable, validation, type ApiTokenScope, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { OAUTH_CLIENT_ID, sameOrigin, type OAuthCredentials } from './oauth-credentials.js';
import { credentialsFrom, requestAccessToken, tokenPairOf, type AccessTokenResponse } from './oauth-session.js';

const DISCOVERY_PATH = '/.well-known/oauth-authorization-server';
const LOOPBACK_HOST = '127.0.0.1';
const CALLBACK_PATH = '/callback';
const DISCOVERY_TIMEOUT_MS = 10_000;
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

const metadataSchema = z.object({
  issuer: z.url(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  revocation_endpoint: z.url().optional(),
  device_authorization_endpoint: z.url().optional(),
  code_challenge_methods_supported: z.array(z.string()).optional(),
  scopes_supported: z.array(z.string()).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});

type AuthorizationServerMetadata = z.output<typeof metadataSchema>;

export const trustedEndpoint = (value: string, issuer: URL): boolean => {
  const url = new URL(value);
  const transportOk = url.protocol === 'https:' || (url.protocol === 'http:' && (LOOPBACK_HOSTNAMES.has(url.hostname) || url.hostname.endsWith('.localhost')));
  return transportOk && url.origin === issuer.origin && url.username === '' && url.password === '';
};

const metadataProblem = (metadata: AuthorizationServerMetadata): string | null => {
  const issuer = new URL(metadata.issuer);
  const endpoints = [metadata.issuer, metadata.authorization_endpoint, metadata.token_endpoint, metadata.revocation_endpoint, metadata.device_authorization_endpoint]
    .filter((endpoint) => endpoint !== undefined);
  return endpoints.every((endpoint) => trustedEndpoint(endpoint, issuer)) ? null : 'its endpoints must be HTTPS (or loopback HTTP) on the issuer origin';
};

export const discoverAuthorizationServer = async (
  apiUrl: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Result<AuthorizationServerMetadata | null, AppError>> => {
  const timeout = AbortSignal.timeout(DISCOVERY_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl}${DISCOVERY_PATH}`, {
      headers: { accept: 'application/json' }, redirect: 'error', signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
    });
  } catch {
    return err(unavailable(`Could not reach ${apiUrl}${DISCOVERY_PATH}`));
  }
  if (response.status === 404) return ok(null);
  if (!response.ok) return err(unavailable(`OAuth discovery at ${apiUrl}${DISCOVERY_PATH} answered HTTP ${String(response.status)}`));
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return err(unavailable(`OAuth discovery at ${apiUrl}${DISCOVERY_PATH} did not return JSON`));
  }
  const parsed = metadataSchema.safeParse(body);
  if (!parsed.success) return err(unavailable(`OAuth discovery at ${apiUrl}${DISCOVERY_PATH} returned invalid metadata`));
  const problem = metadataProblem(parsed.data);
  if (problem !== null) return err(unavailable(`The OAuth authorization server cannot be used: ${problem}`));
  if (!sameOrigin(parsed.data.issuer, apiUrl)) {
    return err(unauthorized(`${apiUrl} advertises the OAuth issuer ${parsed.data.issuer}, which is not its own origin; refusing to sign in`));
  }
  return ok(parsed.data);
};

const randomToken = (): string => randomBytes(32).toString('base64url');

export const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

const sameSecret = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const PAT_ISSUE_SCOPE = 'pat:issue';

export const requestedScopes = (requested: readonly string[] | undefined, metadata: AuthorizationServerMetadata): Result<ApiTokenScope[], AppError> => {
  const supported = metadata.scopes_supported;
  if (requested === undefined || requested.length === 0) {
    const defaults = API_TOKEN_SCOPES.filter((scope) => supported === undefined || supported.includes(scope));
    return defaults.length > 0 ? ok(defaults) : err(validation('The authorization server supports none of the Taskoid scopes'));
  }
  const scopes: ApiTokenScope[] = [];
  for (const raw of new Set(requested)) {
    const parsed = apiTokenScopeSchema.safeParse(raw);
    if (!parsed.success || (supported !== undefined && !supported.includes(parsed.data))) return err(validation(`Unknown or unsupported OAuth scope: ${raw}`));
    scopes.push(parsed.data);
  }
  return ok(scopes);
};

export const scopeParameter = (scopes: readonly ApiTokenScope[], metadata: AuthorizationServerMetadata, patIssue: boolean): Result<string, AppError> => {
  if (!patIssue) return ok(scopes.join(' '));
  const supported = metadata.scopes_supported;
  if (supported !== undefined && !supported.includes(PAT_ISSUE_SCOPE)) {
    return err(unavailable('The authorization server does not offer the pat:issue scope, so it cannot mint an API token from a sign-in'));
  }
  return ok([...scopes, PAT_ISSUE_SCOPE].join(' '));
};

export interface OAuthGrant {
  issuer: string;
  resource: string;
  scopes: ApiTokenScope[];
  tokenEndpoint: string;
  revocationEndpoint: string | null;
  tokens: AccessTokenResponse;
}

export const grantCredentials = (grant: OAuthGrant, nowMs: number): Result<OAuthCredentials, AppError> => {
  const pair = tokenPairOf(grant.tokens);
  if (pair === null) return err(unauthorized('The token endpoint issued no refresh token, so the sign-in cannot be stored; nothing was stored'));
  return ok(credentialsFrom(pair, {
    clientId: OAUTH_CLIENT_ID, issuer: grant.issuer, resource: grant.resource, scopes: grant.scopes,
    tokenEndpoint: grant.tokenEndpoint, revocationEndpoint: grant.revocationEndpoint,
  }, nowMs));
};

export const tokenGrantError = (failure: { kind: 'invalid_grant' | 'rejected' | 'network'; message: string }): AppError =>
  failure.kind === 'network' ? unavailable(failure.message) : unauthorized(failure.message);

interface CallbackExpectation {
  state: string;
  issuer: string;
  issRequired: boolean;
}

const OAUTH_ERROR_CODE = /^[a-z_]{1,64}$/;

export const callbackCode = (params: URLSearchParams, expected: CallbackExpectation): Result<string, AppError> => {
  const state = params.get('state');
  if (state === null || !sameSecret(state, expected.state)) return err(unauthorized('The sign-in callback state does not match this login; nothing was stored'));
  const iss = params.get('iss');
  if ((iss === null && expected.issRequired) || (iss !== null && iss !== expected.issuer)) {
    return err(unauthorized('The sign-in callback names a different issuer; nothing was stored'));
  }
  const error = params.get('error');
  if (error !== null) {
    const code = OAUTH_ERROR_CODE.test(error) ? error : 'invalid_response';
    return err(code === 'access_denied'
      ? appError('sign_in_denied', 'The sign-in was denied in the browser; nothing was stored')
      : unauthorized(`The authorization server refused the sign-in (${code}); nothing was stored`));
  }
  const code = params.get('code');
  return code === null || code === '' ? err(unauthorized('The sign-in callback carried no authorization code; nothing was stored')) : ok(code);
};

const callbackPage = (signedIn: boolean): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Taskoid</title></head><body><p>${
    signedIn ? 'Signed in to Taskoid. You can close this window.' : 'Taskoid sign-in failed. Return to the terminal for details.'
  }</p></body></html>`;

const cancelled = (): AppError => unauthorized('The sign-in was cancelled; nothing was stored');
const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

interface Loopback {
  redirectUri: string;
  code: Promise<Result<string, AppError>>;
  close: () => void;
}

const startLoopback = async (check: (params: URLSearchParams) => Result<string, AppError>, timeoutMs: number, signal?: AbortSignal): Promise<Loopback> => {
  let settled = false;
  let settle: (outcome: Result<string, AppError>) => void = () => undefined;
  const code = new Promise<Result<string, AppError>>((resolve) => {
    settle = (outcome) => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
  });
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', `http://${LOOPBACK_HOST}`);
    if (request.method !== 'GET' || url.pathname !== CALLBACK_PATH || settled) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' }).end('Not found');
      return;
    }
    const outcome = check(url.searchParams);
    response.writeHead(outcome.ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', connection: 'close' })
      .end(callbackPage(outcome.ok));
    settle(outcome);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK_HOST, () => {
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    server.close();
    throw new Error('The loopback callback server has no port');
  }
  const timer = setTimeout(() => {
    settle(err(unauthorized(`No sign-in completed within ${String(Math.round(timeoutMs / 1000))} seconds; nothing was stored`)));
  }, timeoutMs);
  const onAbort = (): void => {
    settle(err(cancelled()));
  };
  if (isAborted(signal)) onAbort();
  signal?.addEventListener('abort', onAbort, { once: true });
  return {
    redirectUri: `http://${LOOPBACK_HOST}:${String(address.port)}${CALLBACK_PATH}`,
    code,
    close: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      settle(err(cancelled()));
      server.close();
      server.closeIdleConnections();
    },
  };
};

export const browserCommand = (platform: NodeJS.Platform, url: string): [string, string[]] => {
  if (platform === 'darwin') return ['open', [url]];
  if (platform === 'win32') return ['rundll32', ['url.dll,FileProtocolHandler', url]];
  return ['xdg-open', [url]];
};

export const launchBrowser = (url: string, platform: NodeJS.Platform = process.platform): Promise<boolean> => {
  if (!URL.canParse(url) || !['http:', 'https:'].includes(new URL(url).protocol)) return Promise.resolve(false);
  const [command, args] = browserCommand(platform, url);
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, shell: false });
    child.once('error', () => {
      resolve(false);
    });
    child.once('spawn', () => {
      child.unref();
      resolve(true);
    });
  });
};

export interface OAuthLoginOptions {
  apiUrl: string;
  explicit: boolean;
  scopes?: readonly string[] | undefined;
  patIssue?: boolean;
  openBrowser: boolean;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

export interface OAuthLoginDeps {
  fetchImpl: typeof fetch;
  launch: (url: string) => Promise<boolean>;
  notify: (line: string) => void;
  now?: () => number;
}

export const authorizeInBrowser = async (options: OAuthLoginOptions, deps: OAuthLoginDeps): Promise<Result<OAuthGrant | null, AppError>> => {
  const { signal } = options;
  const discovered = await discoverAuthorizationServer(options.apiUrl, deps.fetchImpl, signal);
  if (isAborted(signal)) return err(cancelled());
  if (!discovered.ok && !options.explicit && discovered.error.code === 'unavailable') return ok(null);
  if (!discovered.ok) return discovered;
  const metadata = discovered.value;
  if (metadata === null) {
    return options.explicit
      ? err(notFound(`${options.apiUrl} does not offer OAuth sign-in; use --email/--password or --token`))
      : ok(null);
  }
  if (!(metadata.code_challenge_methods_supported ?? []).includes('S256')) {
    return options.explicit ? err(unavailable('The OAuth authorization server cannot be used: it does not support PKCE with S256')) : ok(null);
  }
  const scopes = requestedScopes(options.scopes, metadata);
  if (!scopes.ok) return scopes;
  const scope = scopeParameter(scopes.value, metadata, options.patIssue === true);
  if (!scope.ok) return scope;
  const verifier = randomToken();
  const state = randomToken();
  const resource = metadata.issuer;
  const loopback = await startLoopback(
    (params) => callbackCode(params, { state, issuer: metadata.issuer, issRequired: metadata.authorization_response_iss_parameter_supported === true }),
    options.timeoutMs,
    signal,
  );
  try {
    const authorize = new URL(metadata.authorization_endpoint);
    for (const [name, value] of Object.entries({
      response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: loopback.redirectUri, scope: scope.value,
      state, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', resource,
    })) authorize.searchParams.set(name, value);
    deps.notify(`Open this URL in a browser to sign in to Taskoid:\n${authorize.href}`);
    if (options.openBrowser && !(await deps.launch(authorize.href))) deps.notify('Could not open a browser; open the URL above yourself.');
    const code = await loopback.code;
    if (!code.ok) return code;
    const granted = await requestAccessToken(metadata.token_endpoint, {
      grant_type: 'authorization_code', code: code.value, redirect_uri: loopback.redirectUri, client_id: OAUTH_CLIENT_ID, code_verifier: verifier, resource,
    }, deps.fetchImpl, signal);
    if (!granted.ok) return err(isAborted(signal) ? cancelled() : tokenGrantError(granted.error));
    return ok({
      issuer: metadata.issuer, resource, scopes: scopes.value, tokenEndpoint: metadata.token_endpoint,
      revocationEndpoint: metadata.revocation_endpoint ?? null, tokens: granted.value,
    });
  } finally {
    loopback.close();
  }
};

export type OAuthLoginOutcome = { kind: 'dormant' } | { kind: 'signed_in'; credentials: OAuthCredentials };

export const runOAuthLogin = async (options: OAuthLoginOptions, deps: OAuthLoginDeps): Promise<Result<OAuthLoginOutcome, AppError>> => {
  const grant = await authorizeInBrowser(options, deps);
  if (!grant.ok) return grant;
  if (grant.value === null) return ok({ kind: 'dormant' });
  const credentials = grantCredentials(grant.value, (deps.now ?? Date.now)());
  return credentials.ok ? ok({ kind: 'signed_in', credentials: credentials.value }) : credentials;
};
