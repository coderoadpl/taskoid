import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

import { API_TOKEN_SCOPES, apiTokenScopeSchema, appError, err, notFound, ok, unauthorized, unavailable, validation, type ApiTokenScope, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

import { OAUTH_CLIENT_ID, sameOrigin, type OAuthCredentials } from './oauth-credentials.js';
import { credentialsFrom, requestTokens } from './oauth-session.js';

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
  code_challenge_methods_supported: z.array(z.string()).optional(),
  scopes_supported: z.array(z.string()).optional(),
  authorization_response_iss_parameter_supported: z.boolean().optional(),
});

type AuthorizationServerMetadata = z.output<typeof metadataSchema>;

const trustedEndpoint = (value: string, issuer: URL): boolean => {
  const url = new URL(value);
  const transportOk = url.protocol === 'https:' || (url.protocol === 'http:' && (LOOPBACK_HOSTNAMES.has(url.hostname) || url.hostname.endsWith('.localhost')));
  return transportOk && url.origin === issuer.origin && url.username === '' && url.password === '';
};

const metadataProblem = (metadata: AuthorizationServerMetadata): string | null => {
  const issuer = new URL(metadata.issuer);
  const endpoints = [metadata.issuer, metadata.authorization_endpoint, metadata.token_endpoint, ...(metadata.revocation_endpoint === undefined ? [] : [metadata.revocation_endpoint])];
  if (!endpoints.every((endpoint) => trustedEndpoint(endpoint, issuer))) return 'its endpoints must be HTTPS (or loopback HTTP) on the issuer origin';
  if (!(metadata.code_challenge_methods_supported ?? []).includes('S256')) return 'it does not support PKCE with S256';
  return null;
};

const discoverAuthorizationServer = async (apiUrl: string, fetchImpl: typeof fetch): Promise<Result<AuthorizationServerMetadata | null, AppError>> => {
  let response: Response;
  try {
    response = await fetchImpl(`${apiUrl}${DISCOVERY_PATH}`, {
      headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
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
  return problem === null ? ok(parsed.data) : err(unavailable(`The OAuth authorization server cannot be used: ${problem}`));
};

const randomToken = (): string => randomBytes(32).toString('base64url');

export const pkceChallenge = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

const sameSecret = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const requestedScopes = (requested: readonly string[] | undefined, metadata: AuthorizationServerMetadata): Result<ApiTokenScope[], AppError> => {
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

interface Loopback {
  redirectUri: string;
  code: Promise<Result<string, AppError>>;
  close: () => void;
}

const startLoopback = async (check: (params: URLSearchParams) => Result<string, AppError>, timeoutMs: number): Promise<Loopback> => {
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
  return {
    redirectUri: `http://${LOOPBACK_HOST}:${String(address.port)}${CALLBACK_PATH}`,
    code,
    close: () => {
      clearTimeout(timer);
      settle(err(unauthorized('The sign-in was cancelled')));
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
  openBrowser: boolean;
  timeoutMs: number;
}

export interface OAuthLoginDeps {
  fetchImpl: typeof fetch;
  launch: (url: string) => Promise<boolean>;
  notify: (line: string) => void;
  now?: () => number;
}

export type OAuthLoginOutcome = { kind: 'dormant' } | { kind: 'signed_in'; credentials: OAuthCredentials };

export const runOAuthLogin = async (options: OAuthLoginOptions, deps: OAuthLoginDeps): Promise<Result<OAuthLoginOutcome, AppError>> => {
  const discovered = await discoverAuthorizationServer(options.apiUrl, deps.fetchImpl);
  if (!discovered.ok && !options.explicit && discovered.error.code === 'unavailable') return ok({ kind: 'dormant' });
  if (!discovered.ok) return discovered;
  const metadata = discovered.value;
  if (metadata === null) {
    return options.explicit
      ? err(notFound(`${options.apiUrl} does not offer OAuth sign-in; use --email/--password or --token`))
      : ok({ kind: 'dormant' });
  }
  if (!sameOrigin(metadata.issuer, options.apiUrl)) {
    return err(unauthorized(`${options.apiUrl} advertises the OAuth issuer ${metadata.issuer}, which is not its own origin; refusing to sign in`));
  }
  const scopes = requestedScopes(options.scopes, metadata);
  if (!scopes.ok) return scopes;
  const verifier = randomToken();
  const state = randomToken();
  const resource = metadata.issuer;
  const loopback = await startLoopback(
    (params) => callbackCode(params, { state, issuer: metadata.issuer, issRequired: metadata.authorization_response_iss_parameter_supported === true }),
    options.timeoutMs,
  );
  try {
    const authorize = new URL(metadata.authorization_endpoint);
    for (const [name, value] of Object.entries({
      response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: loopback.redirectUri, scope: scopes.value.join(' '),
      state, code_challenge: pkceChallenge(verifier), code_challenge_method: 'S256', resource,
    })) authorize.searchParams.set(name, value);
    deps.notify(`Open this URL in a browser to sign in to Taskoid:\n${authorize.href}`);
    if (options.openBrowser && !(await deps.launch(authorize.href))) deps.notify('Could not open a browser; open the URL above yourself.');
    const code = await loopback.code;
    if (!code.ok) return code;
    const granted = await requestTokens(metadata.token_endpoint, {
      grant_type: 'authorization_code', code: code.value, redirect_uri: loopback.redirectUri, client_id: OAUTH_CLIENT_ID, code_verifier: verifier, resource,
    }, deps.fetchImpl);
    if (!granted.ok) return err(granted.error.kind === 'network' ? unavailable(granted.error.message) : unauthorized(granted.error.message));
    return ok({
      kind: 'signed_in',
      credentials: credentialsFrom(granted.value, {
        clientId: OAUTH_CLIENT_ID, issuer: metadata.issuer, resource, scopes: scopes.value,
        tokenEndpoint: metadata.token_endpoint, revocationEndpoint: metadata.revocation_endpoint ?? null,
      }, (deps.now ?? Date.now)()),
    });
  } finally {
    loopback.close();
  }
};
