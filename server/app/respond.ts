import { randomUUID } from 'node:crypto';

import { trace } from '@opentelemetry/api';
import type { Context, HonoRequest, Next } from 'hono';

import { toEnvelope, type ProblemContext } from '@taskoid/contract';
import type { StoredResponse } from '#core/index.js';
import type { AppError, Result } from '@taskoid/domain';

import { recordAppError } from './telemetry.js';

const requests = new WeakMap<Request | HonoRequest, ProblemContext>();

export const requestContext = (request: Request | HonoRequest): ProblemContext => {
  const existing = requests.get(request);
  if (existing) return existing;
  const context = { requestId: randomUUID(), instance: new URL(request.url).pathname };
  requests.set(request, context);
  return context;
};

export const requestIdMiddleware = async (c: Context, next: Next): Promise<void> => {
  const { requestId } = requestContext(c.req);
  c.header('X-Request-Id', requestId);
  trace.getActiveSpan()?.setAttribute('app.request.id', requestId);
  await next();
};

export const storedResponse = <T>(request: Request | HonoRequest, result: Result<T, AppError>, cacheControl = 'no-store'): StoredResponse => {
  const context = requestContext(request);
  const envelope = toEnvelope(result, context);
  if (!result.ok) recordAppError(result.error);
  return {
    body: JSON.stringify(envelope),
    status: envelope.ok ? 200 : envelope.status,
    headers: {
      'content-type': envelope.ok ? 'application/json' : 'application/problem+json',
      'cache-control': envelope.ok ? cacheControl : 'no-store',
      'x-request-id': context.requestId,
    },
  };
};

export const respond = <T>(request: Request | HonoRequest, result: Result<T, AppError>, cacheControl = 'no-store'): Response => {
  const response = storedResponse(request, result, cacheControl);
  return new Response(response.body, { status: response.status, headers: response.headers });
};

export const storedVersionedResponse = <T extends { version: number }>(request: Request | HonoRequest, result: Result<T, AppError>): StoredResponse => {
  const response = storedResponse(request, result);
  if (result.ok) response.headers['ETag'] = '"' + result.value.version + '"';
  return response;
};

export const respondVersioned = <T extends { version: number }>(request: Request | HonoRequest, result: Result<T, AppError>): Response => {
  const response = storedVersionedResponse(request, result);
  return new Response(response.body, { status: response.status, headers: response.headers });
};
