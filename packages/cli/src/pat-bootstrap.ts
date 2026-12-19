import { apiTokenIssuedSchema, apiTokenProjectAccessSchema, envelopeSchema, problemSchema } from '@taskoid/contract';
import { API_TOKEN_MAX_DAYS_CEILING, apiTokenScopesSchema, appError, err, ok, unauthorized, unavailable, validation, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

import type { TokenCreateOptions } from './api-token-cli.js';
import { sameOrigin } from './oauth-credentials.js';
import type { OAuthGrant } from './oauth-login.js';

const SELF_ISSUE_PATH = '/api/v1/tokens/self-issue';
const SELF_ISSUE_TIMEOUT_MS = 15_000;

const selfIssueInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  scopes: apiTokenScopesSchema.optional(),
  projectAccess: apiTokenProjectAccessSchema.optional(),
  expiresInDays: z.number().int().min(1).max(API_TOKEN_MAX_DAYS_CEILING).optional(),
});
export type SelfIssueInput = z.output<typeof selfIssueInputSchema>;

const issuedEnvelopeSchema = envelopeSchema(apiTokenIssuedSchema);
export type SelfIssuedToken = z.output<typeof apiTokenIssuedSchema>;

const splitList = (values: readonly string[] | undefined): string[] =>
  (values ?? []).flatMap((value) => value.split(',')).map((value) => value.trim()).filter((value) => value !== '');

export const selfIssueInput = (options: TokenCreateOptions, projectIds: readonly string[]): Result<SelfIssueInput, AppError> => {
  const parsed = selfIssueInputSchema.safeParse({
    name: options.name,
    scopes: splitList(options.scope),
    ...(projectIds.length === 0 ? {} : { projectAccess: { mode: 'listed', projectIds } }),
    ...(options.expiresInDays === undefined ? {} : { expiresInDays: Number(options.expiresInDays) }),
  });
  return parsed.success ? ok(parsed.data) : err(validation('Invalid token options', parsed.error.issues));
};

export const selfIssueToken = async (
  request: { apiUrl: string; grant: Pick<OAuthGrant, 'issuer' | 'resource' | 'tokens'>; input: SelfIssueInput; headers: Record<string, string> },
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
): Promise<Result<SelfIssuedToken, AppError>> => {
  const url = `${request.apiUrl}${SELF_ISSUE_PATH}`;
  const { grant } = request;
  if (!sameOrigin(url, grant.issuer) || !sameOrigin(url, grant.resource)) {
    return err(unauthorized(`The sign-in was issued by ${grant.issuer}, not ${request.apiUrl}; its access token was not sent`));
  }
  const timeout = AbortSignal.timeout(SELF_ISSUE_TIMEOUT_MS);
  let response: Response;
  let payload: unknown;
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { ...request.headers, 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${grant.tokens.access_token}` },
      body: JSON.stringify(request.input),
      redirect: 'error',
      signal: signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
    });
    payload = await response.json();
  } catch {
    return err(unavailable(`Could not get an answer from ${url}`));
  }
  const envelope = issuedEnvelopeSchema.safeParse(payload);
  if (envelope.success && envelope.data.ok && response.ok) return ok(envelope.data.data);
  const problem = problemSchema.safeParse(payload);
  if (problem.success && !response.ok) return err(appError(problem.data.code, problem.data.detail));
  return err(unavailable(`${url} answered HTTP ${String(response.status)} with a response that does not match the contract`));
};
