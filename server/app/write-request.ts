import { createHash } from 'node:crypto';
import { z } from 'zod';
import { writeHeadersSchema, writeQuerySchema } from '@taskoid/contract';
import { err, ok, validation } from '@taskoid/domain';
import type { WriteRequest } from '#core/index.js';

const canonical = (value: z.infer<ReturnType<typeof z.json>>): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key] ?? null)}`).join(',')}}`;
  return JSON.stringify(value);
};

export const parseWriteRequest = (
  request: Request, body: unknown, identity: { userId: string; sessionId: string | null }, requestId: string,
) => {
  const headers = writeHeadersSchema.safeParse(Object.fromEntries(
    Object.keys(writeHeadersSchema.shape).flatMap((name) => {
      const value = request.headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  ));
  const query = writeQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  const json = z.json().safeParse(body);
  if (!headers.success || !query.success || !json.success) return err(validation('Invalid write headers, query or body'));
  const value: WriteRequest = {
    requestId, source: headers.data['Taskoid-Source'] ?? 'api', host: headers.data['Taskoid-Host'] ?? null,
    sessionId: identity.sessionId, actorUserId: identity.userId, principal: `user:${identity.userId}`,
    idempotencyKey: headers.data['Idempotency-Key'] ?? null, dryRun: query.data.dryRun === 'true',
    requestHash: createHash('sha256').update(`${request.method}\n${new URL(request.url).pathname}\n${canonical(json.data)}`).digest('hex'),
  };
  return ok(value);
};
