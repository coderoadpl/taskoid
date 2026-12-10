import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { createApiClient } from '@taskoid/client';
import { idempotencyKeySchema, tailscaleWriteAttributionSchema } from '@taskoid/contract';
import { type Result } from '@taskoid/domain';
import { z } from 'zod';

const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const originSchema = z.string().trim().pipe(z.url()).transform((value) => new URL(value)).refine((url) =>
  (url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname))) &&
  url.href === `${url.origin}/`,
'Use an HTTPS origin without a path, credentials, query, or fragment (HTTP is allowed only on loopback).');

const preferencesSchema = z.object({
  origin: originSchema,
  workspace: z.string().trim().regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'Enter the workspace slug.'),
  host: z.string().trim().optional(),
});

export const createCommandClient = (
  rawPreferences: unknown,
  { session = randomUUID(), defaultHost = hostname(), fetchImpl = fetch } = {},
) => (key?: string) => {
  const preferences = preferencesSchema.safeParse(rawPreferences);
  if (!preferences.success) {
    throw new Error(`Check Taskoid preferences: ${preferences.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(' ')}`);
  }
  const { origin, workspace, host } = preferences.data;
  const attribution = tailscaleWriteAttributionSchema.safeParse({
    actor: 'human', host: `raycast-${host || defaultHost}`, session,
  });
  if (!attribution.success) throw new Error('Use a valid host label in Taskoid preferences (letters, digits, dot, underscore, and hyphen).');

  const headers: Record<string, string> = { 'X-Tenant': workspace };
  if (key !== undefined) headers['Idempotency-Key'] = idempotencyKeySchema.parse(key);
  return createApiClient({
    baseUrl: origin.origin,
    headers: () => headers,
    writeAttribution: attribution.data,
    fetchImpl: (input, init) => fetchImpl(input, { ...init, redirect: 'error' }),
  });
};

export const requireValue = <T>(result: Result<T, { message: string }>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};
