import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ifMatchSchema, writeHeadersSchema, writeQuerySchema } from '@taskoid/contract';
import { err, ok, validation } from '@taskoid/domain';
import type { WriteRequest } from '#core/index.js';

const canonical = (value: z.infer<ReturnType<typeof z.json>>): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key] ?? null)}`).join(',')}}`;
  return JSON.stringify(value);
};

export const parseWriteRequest = (
  request: Request, body: unknown, identity: { userId: string; sessionId: string | null; actorId?: string | null; apiTokenId?: string | undefined }, requestId: string,
) => {
  const headers = writeHeadersSchema.safeParse(Object.fromEntries(
    Object.keys(writeHeadersSchema.shape).flatMap((name) => {
      const value = request.headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  ));
  const ifMatch = ifMatchSchema.optional().safeParse(request.headers.get('If-Match') ?? undefined);
  if (!ifMatch.success) return err(validation('Invalid If-Match validator'));
  const params = new URL(request.url).searchParams;
  const duplicateFields = [...new Set(params.keys())].filter((key) => params.getAll(key).length > 1);
  if (duplicateFields.length > 0) return err(validation('Repeated write query parameters', { duplicateFields }));
  const unknownFields = [...new Set(params.keys())].filter((key) => !Object.hasOwn(writeQuerySchema.shape, key));
  if (unknownFields.length > 0) return err(validation('Invalid write query', { unknownFields }));
  const query = writeQuerySchema.safeParse(Object.fromEntries(params));
  if (!query.success) return err(validation('Invalid write query', { unknownFields }));
  const json = z.json().safeParse(body);
  if (!headers.success || !json.success) return err(validation('Invalid write headers, query or body'));
  const value: WriteRequest = {
    ifMatch: ifMatch.data, actorId: identity.actorId ?? null, requestId, source: headers.data['Taskoid-Source'] ?? 'api', host: headers.data['Taskoid-Host'] ?? null,
    sessionId: identity.sessionId, actorUserId: identity.userId, principal: identity.apiTokenId === undefined ? `user:${identity.userId}` : `token:${identity.apiTokenId}`,
    idempotencyKey: headers.data['Idempotency-Key'] ?? null, dryRun: query.data.dryRun === 'true',
    requestHash: createHash('sha256').update(`${request.method}\n${new URL(request.url).pathname}\n${canonical(json.data)}${ifMatch.data === undefined ? '' : '\n' + ifMatch.data}`).digest('hex'),
  };
  return ok(value);
};

export const readJsonBody = async (req: { text(): Promise<string> }) => {
  const text = await req.text();
  if (text === '') return ok({});
  try {
    const parsed: unknown = JSON.parse(text);
    return ok(parsed);
  } catch {
    return err(validation('Invalid JSON'));
  }
};
