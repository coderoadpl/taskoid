import type { Hono } from 'hono';
import type { z } from 'zod';
import { API_ROUTES } from '@taskoid/contract';
import { err, ok, validation, type Identity } from '@taskoid/domain';
import { createApiToken, listApiTokens, revokeApiToken, rotateApiToken } from '#core/usecases/api-tokens.js';
import { selfIssueApiToken } from '#core/usecases/self-issue-token.js';
import { bearerApiToken } from './api-token-auth.js';
import type { AppDeps } from './composition.js';
import { requestContext, respond } from './respond.js';

type App = Hono<{ Variables: { identity: Identity; sessionId: string | null } }>;

const readBody = async <T>(request: Request, schema: z.ZodType<T>): Promise<{ ok: true; value: T } | { ok: false }> => {
  const text = await request.text();
  let body: unknown;
  try {
    body = text.trim() === '' ? {} : JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const parsed = schema.safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
};

export const registerApiTokenRoutes = (app: App, deps: AppDeps) => {
  const ctx = (identity: Identity) => ({ identity, tenantCreationMode: deps.tenantCreationMode });
  const { tokens, tokenCreate, tokenRotate, tokenRevoke, tokenSelfIssue } = API_ROUTES;

  app.get(tokens.path, async (c) => {
    const result = await listApiTokens(ctx(c.get('identity')), deps);
    return respond(c.req, result.ok ? ok(tokens.contract.output.parse(result.value)) : result);
  });

  app.post(tokenCreate.path, async (c) => {
    const input = await readBody(c.req.raw, tokenCreate.contract.input);
    if (!input.ok) return respond(c.req, err(validation('Invalid token payload')));
    const result = await createApiToken(ctx(c.get('identity')), input.value, deps);
    return respond(c.req, result.ok ? ok(tokenCreate.contract.output.parse(result.value)) : result);
  });

  app.post(tokenRotate.path, async (c) => {
    const input = await readBody(c.req.raw, tokenRotate.contract.input);
    if (!input.ok) return respond(c.req, err(validation('Invalid token rotation payload')));
    const result = await rotateApiToken(ctx(c.get('identity')), c.req.param('id'), input.value, deps);
    return respond(c.req, result.ok ? ok(tokenRotate.contract.output.parse(result.value)) : result);
  });

  app.post(tokenRevoke.path, async (c) => {
    const input = await readBody(c.req.raw, tokenRevoke.contract.input);
    if (!input.ok) return respond(c.req, err(validation('Invalid token revocation payload')));
    const result = await revokeApiToken(ctx(c.get('identity')), c.req.param('id'), input.value, deps);
    return respond(c.req, result.ok ? ok(tokenRevoke.contract.output.parse(result.value)) : result);
  });

  app.post(tokenSelfIssue.path, async (c) => {
    const input = await readBody(c.req.raw, tokenSelfIssue.contract.input);
    if (!input.ok) return respond(c.req, err(validation('Invalid token payload')));
    const result = await selfIssueApiToken(ctx(c.get('identity')), { accessToken: bearerApiToken(c.req.raw.headers), requestId: requestContext(c.req).requestId }, input.value, deps);
    return respond(c.req, result.ok ? ok(tokenSelfIssue.contract.output.parse(result.value)) : result);
  });
};
