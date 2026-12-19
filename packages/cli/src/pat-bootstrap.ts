import { createApiClient, type ClientError } from '@taskoid/client';
import { API_ROUTES, apiTokenSelfIssueInputSchema, type ApiTokenSelfIssueInput, type apiTokenIssuedSchema } from '@taskoid/contract';
import { err, ok, unauthorized, unavailable, validation, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

import type { TokenCreateOptions } from './api-token-cli.js';
import { sameOrigin } from './oauth-credentials.js';
import type { OAuthGrant } from './oauth-login.js';

const SELF_ISSUE_TIMEOUT_MS = 15_000;

export type SelfIssuedToken = z.output<typeof apiTokenIssuedSchema>;

const networkDetailsSchema = z.object({ transport: z.literal('network') });

const splitList = (values: readonly string[] | undefined): string[] =>
  (values ?? []).flatMap((value) => value.split(',')).map((value) => value.trim()).filter((value) => value !== '');

export const selfIssueInput = (options: TokenCreateOptions, projectIds: readonly string[]): Result<ApiTokenSelfIssueInput, AppError> => {
  const parsed = apiTokenSelfIssueInputSchema.safeParse({
    name: options.name,
    scopes: splitList(options.scope),
    ...(projectIds.length === 0 ? {} : { projectAccess: { mode: 'listed', projectIds } }),
    ...(options.expiresInDays === undefined ? {} : { expiresInDays: Number(options.expiresInDays) }),
  });
  return parsed.success ? ok(parsed.data) : err(validation('Invalid token options', parsed.error.issues));
};

const answerError = (error: ClientError, url: string): AppError => {
  if (networkDetailsSchema.safeParse(error.details).success) return unavailable(`Could not get an answer from ${url}`);
  if (error.requestId.startsWith('local-')) return unavailable(`${url} answered with a response that does not match the contract: ${error.message}`);
  return error;
};

export const selfIssueToken = async (
  request: { apiUrl: string; grant: Pick<OAuthGrant, 'issuer' | 'resource' | 'tokens'>; input: ApiTokenSelfIssueInput; headers: Record<string, string> },
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Result<SelfIssuedToken, AppError>> => {
  const url = `${request.apiUrl}${API_ROUTES.tokenSelfIssue.path}`;
  const { grant } = request;
  if (!sameOrigin(url, grant.issuer) || !sameOrigin(url, grant.resource)) {
    return err(unauthorized(`The sign-in was issued by ${grant.issuer}, not ${request.apiUrl}; its access token was not sent`));
  }
  const api = createApiClient({
    baseUrl: request.apiUrl,
    fetchImpl: (input, init) => fetchImpl(input, { ...init, redirect: 'error' }),
    headers: () => ({ ...request.headers, accept: 'application/json', authorization: `Bearer ${grant.tokens.access_token}` }),
  });
  const timeout = AbortSignal.timeout(SELF_ISSUE_TIMEOUT_MS);
  const issued = await api.selfIssueToken(request.input, signal === undefined ? timeout : AbortSignal.any([timeout, signal]));
  return issued.ok ? ok(issued.value) : err(answerError(issued.error, url));
};
