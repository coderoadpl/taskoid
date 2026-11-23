import { randomUUID } from 'node:crypto';

import { toEnvelope, type ProblemContext } from '@taskoid/contract';
import type { AppError, Result } from '@taskoid/domain';

import { recordAppError } from './telemetry.js';

const requests = new WeakMap<Request, ProblemContext>();

export const requestContext = (request: Request): ProblemContext => {
  const existing = requests.get(request);
  if (existing) return existing;
  const context = { requestId: randomUUID(), instance: new URL(request.url).pathname };
  requests.set(request, context);
  return context;
};

export const respond = <T>(request: Request, result: Result<T, AppError>, cacheControl = 'no-store'): Response => {
  const context = requestContext(request);
  const envelope = toEnvelope(result, context);
  if (!result.ok) recordAppError(result.error);
  return new Response(JSON.stringify(envelope), {
    status: envelope.ok ? 200 : envelope.status,
    headers: {
      'content-type': envelope.ok ? 'application/json' : 'application/problem+json',
      'cache-control': envelope.ok ? cacheControl : 'no-store',
      'x-request-id': context.requestId,
    },
  });
};
