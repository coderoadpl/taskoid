import * as oidc from 'openid-client';
import { z } from 'zod';

import { appError, err, ok, type AppError, type Result } from '@taskoid/domain';
import type { UpstreamSignInPort } from '#core/index.js';

export interface UpstreamOidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  insecureIssuerAllowed: boolean;
  fetch?: typeof fetch;
  requestTimeoutMs?: number;
}

export const UPSTREAM_OIDC_POLICY = {
  idTokenAlgorithms: ['RS256', 'PS256', 'ES256', 'EdDSA'],
  clockSkewSeconds: 60,
  maxIdTokenAgeSeconds: 10 * 60,
  discoveryTtlSeconds: 60 * 60,
  requestTimeoutSeconds: 5,
  responseLimitBytes: 256 * 1024,
} as const;

type FailureCode = 'unauthorized' | 'sign_in_unavailable';

class UpstreamRefusal extends Error {
  readonly failure: FailureCode;

  constructor(reason: string, failure: FailureCode) {
    super(reason);
    this.failure = failure;
  }
}

const providerRefused = (reason: string): UpstreamRefusal => new UpstreamRefusal(reason, 'sign_in_unavailable');
const responseRefused = (reason: string): UpstreamRefusal => new UpstreamRefusal(reason, 'unauthorized');

interface Failure {
  failure: FailureCode;
  reason: string;
}

const reasonToken = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);
const safeReason = (candidate: unknown, fallback: string): string => {
  const parsed = reasonToken.safeParse(candidate);
  return parsed.success ? parsed.data.toLowerCase() : fallback;
};

const refusalIn = (error: unknown): UpstreamRefusal | null => {
  if (error instanceof UpstreamRefusal) return error;
  return error instanceof Error && error.cause !== undefined ? refusalIn(error.cause) : null;
};

const describeFailure = (error: unknown): Failure => {
  const refusal = refusalIn(error);
  if (refusal) return { failure: refusal.failure, reason: refusal.message };
  if (error instanceof oidc.ResponseBodyError) {
    return error.error === 'invalid_client'
      ? { failure: 'sign_in_unavailable', reason: 'invalid_client' }
      : { failure: 'unauthorized', reason: `token_${safeReason(error.error, 'error')}` };
  }
  if (error instanceof oidc.WWWAuthenticateChallengeError) {
    return { failure: 'sign_in_unavailable', reason: error.status === 401 ? 'invalid_client' : 'challenge' };
  }
  if (error instanceof oidc.AuthorizationResponseError) return { failure: 'unauthorized', reason: 'authorization_error' };
  if (error instanceof oidc.ClientError) {
    const reason = safeReason(error.code, 'client_error');
    return { failure: reason === 'oauth_timeout' ? 'sign_in_unavailable' : 'unauthorized', reason };
  }
  return { failure: 'sign_in_unavailable', reason: 'unreachable' };
};

const failureOf = (error: unknown): Result<never, AppError> => {
  const { failure, reason } = describeFailure(error);
  return err(appError(failure, 'Upstream sign-in failed', { reason }));
};

const readBounded = async (response: Response): Promise<Uint8Array<ArrayBuffer> | null> => {
  const limit = UPSTREAM_OIDC_POLICY.responseLimitBytes;
  if (Number(response.headers.get('content-length') ?? '0') > limit) throw providerRefused('response_too_large');
  if (response.body === null) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel();
      throw providerRefused('response_too_large');
    }
    chunks.push(value);
  }
  return received === 0 ? null : Buffer.concat(chunks);
};

const outgoingBody = (body: oidc.FetchBody): BodyInit | null => {
  if (body === undefined || body === null) return null;
  return body instanceof Uint8Array ? new Uint8Array(body) : body;
};

const guardedFetch = (settings: UpstreamOidcSettings): oidc.CustomFetch => {
  const issuerOrigin = new URL(settings.issuer).origin;
  const send = settings.fetch ?? fetch;
  const timeoutMs = settings.requestTimeoutMs ?? UPSTREAM_OIDC_POLICY.requestTimeoutSeconds * 1000;
  return async (url, init) => {
    const target = new URL(url);
    if (target.origin !== issuerOrigin) throw providerRefused('endpoint_off_origin');
    if (target.protocol !== 'https:' && !settings.insecureIssuerAllowed) throw providerRefused('endpoint_not_https');
    const response = await send(url, {
      method: init.method,
      headers: init.headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
      body: outgoingBody(init.body),
    });
    if (response.status >= 300 && response.status < 400) throw providerRefused('redirect_refused');
    return new Response(await readBounded(response), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
};

const basicFirst = (settings: UpstreamOidcSettings): oidc.ClientAuth => {
  const basic = oidc.ClientSecretBasic(settings.clientSecret);
  const post = oidc.ClientSecretPost(settings.clientSecret);
  return (server, client, body, headers) => {
    const offered = server.token_endpoint_auth_methods_supported;
    const method = offered === undefined || offered.includes('client_secret_basic') ? basic : post;
    method(server, client, body, headers);
  };
};

const acceptedAlgorithms = (advertised: readonly string[] | undefined): readonly string[] =>
  UPSTREAM_OIDC_POLICY.idTokenAlgorithms.filter((algorithm) => advertised?.includes(algorithm) === true);

const assertProviderContract = (settings: UpstreamOidcSettings, server: oidc.ServerMetadata): void => {
  if (server.issuer !== settings.issuer) throw providerRefused('issuer_mismatch');
  const issuerOrigin = new URL(settings.issuer).origin;
  const endpoints = Object.entries(server).filter(([name]) => name.endsWith('_endpoint') || name === 'jwks_uri');
  for (const required of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    if (!endpoints.some(([name]) => name === required)) throw providerRefused('endpoint_missing');
  }
  for (const [, value] of endpoints) {
    if (typeof value !== 'string' || !URL.canParse(value)) throw providerRefused('endpoint_malformed');
    const endpoint = new URL(value);
    if (endpoint.origin !== issuerOrigin) throw providerRefused('endpoint_off_origin');
    if (endpoint.protocol !== 'https:' && !settings.insecureIssuerAllowed) throw providerRefused('endpoint_not_https');
  }
  if (server.code_challenge_methods_supported?.includes('S256') !== true) throw providerRefused('pkce_s256_unsupported');
  const offered = server.token_endpoint_auth_methods_supported;
  if (offered !== undefined && !offered.includes('client_secret_basic') && !offered.includes('client_secret_post')) {
    throw providerRefused('client_authentication_unsupported');
  }
  if (acceptedAlgorithms(server.id_token_signing_alg_values_supported).length === 0) {
    throw providerRefused('signing_algorithm_unsupported');
  }
};

const idTokenHeader = z.object({ alg: z.string() });
const idTokenClaims = z.looseObject({
  iss: z.string(),
  sub: z.string().min(1),
  iat: z.number(),
  azp: z.unknown().optional(),
});

const algorithmOf = (idToken: string): string => {
  const [protectedHeader = ''] = idToken.split('.');
  const parsed = idTokenHeader.safeParse(JSON.parse(Buffer.from(protectedHeader, 'base64url').toString('utf8')));
  if (!parsed.success) throw responseRefused('id_token_header_malformed');
  return parsed.data.alg;
};

export const createUpstreamOidc = (settings: UpstreamOidcSettings): UpstreamSignInPort => {
  const customFetch = guardedFetch(settings);
  let cached: { provider: Promise<oidc.Configuration>; discoveredAt: number } | null = null;

  const discover = async (): Promise<oidc.Configuration> => {
    try {
      const configuration = await oidc.discovery(
        new URL(settings.issuer),
        settings.clientId,
        { [oidc.clockTolerance]: UPSTREAM_OIDC_POLICY.clockSkewSeconds },
        basicFirst(settings),
        {
          [oidc.customFetch]: customFetch,
          timeout: UPSTREAM_OIDC_POLICY.requestTimeoutSeconds,
          execute: [
            oidc.enableNonRepudiationChecks,
            ...(settings.insecureIssuerAllowed ? [oidc.allowInsecureRequests] : []),
          ],
        },
      );
      assertProviderContract(settings, configuration.serverMetadata());
      return configuration;
    } catch (error) {
      throw providerRefused(describeFailure(error).reason);
    }
  };

  const provider = (): Promise<oidc.Configuration> => {
    const now = Date.now();
    if (cached && now - cached.discoveredAt < UPSTREAM_OIDC_POLICY.discoveryTtlSeconds * 1000) return cached.provider;
    const attempt = { provider: discover(), discoveredAt: now };
    cached = attempt;
    attempt.provider.catch(() => {
      if (cached === attempt) cached = null;
    });
    return attempt.provider;
  };

  return {
    begin: async () => {
      try {
        const configuration = await provider();
        const transaction = {
          state: oidc.randomState(),
          nonce: oidc.randomNonce(),
          codeVerifier: oidc.randomPKCECodeVerifier(),
        };
        const authorizationUrl = oidc.buildAuthorizationUrl(configuration, {
          redirect_uri: settings.redirectUri,
          scope: 'openid',
          state: transaction.state,
          nonce: transaction.nonce,
          code_challenge: await oidc.calculatePKCECodeChallenge(transaction.codeVerifier),
          code_challenge_method: 'S256',
        });
        return ok({ authorizationUrl: authorizationUrl.toString(), transaction });
      } catch (error) {
        return failureOf(error);
      }
    },
    complete: async (callbackParams, transaction) => {
      try {
        const configuration = await provider();
        const callbackUrl = new URL(settings.redirectUri);
        callbackUrl.search = callbackParams.toString();
        const tokens = await oidc.authorizationCodeGrant(configuration, callbackUrl, {
          pkceCodeVerifier: transaction.codeVerifier,
          expectedState: transaction.state,
          expectedNonce: transaction.nonce,
          idTokenExpected: true,
        });
        if (tokens.id_token === undefined) throw responseRefused('id_token_missing');
        const advertised = configuration.serverMetadata().id_token_signing_alg_values_supported;
        if (!acceptedAlgorithms(advertised).includes(algorithmOf(tokens.id_token))) {
          throw responseRefused('signing_algorithm_refused');
        }
        const claims = idTokenClaims.safeParse(tokens.claims());
        if (!claims.success) throw responseRefused('id_token_claims_malformed');
        if (claims.data.iss !== settings.issuer) throw responseRefused('id_token_issuer_mismatch');
        if (claims.data.azp !== undefined && claims.data.azp !== settings.clientId) {
          throw responseRefused('id_token_azp_mismatch');
        }
        const ageSeconds = Date.now() / 1000 - claims.data.iat;
        if (ageSeconds > UPSTREAM_OIDC_POLICY.maxIdTokenAgeSeconds) throw responseRefused('id_token_stale');
        if (ageSeconds < -UPSTREAM_OIDC_POLICY.clockSkewSeconds) throw responseRefused('id_token_issued_in_future');
        return ok({ issuer: claims.data.iss, subject: claims.data.sub, claims: claims.data });
      } catch (error) {
        return failureOf(error);
      }
    },
  };
};
