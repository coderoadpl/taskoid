import { z } from 'zod';

export const auditSourceSchema = z.enum(['web', 'macos', 'ios', 'cli', 'mcp', 'api', 'hook', 'import', 'system']);
export const fieldChangeSchema = z.object({ field: z.string(), before: z.json(), after: z.json() });
export const auditEventSchema = z.object({
  id: z.uuid(), tenantId: z.string(), seq: z.string().regex(/^[1-9][0-9]*$/),
  at: z.string().datetime(), actorUserId: z.string(), actorId: z.string().nullable(),
  tokenId: z.string().nullable(), sessionId: z.string().nullable(), host: z.string().nullable(),
  source: auditSourceSchema, requestId: z.string(), idempotencyKey: z.string().nullable(),
  planId: z.string().nullable(), entityType: z.string(), entityId: z.string(), action: z.string(),
  changes: z.array(fieldChangeSchema), revertedEventId: z.uuid().nullable().default(null), causeEventId: z.uuid().nullable().optional(),
});
export type AuditEvent = z.infer<typeof auditEventSchema>;
export type AuditSource = z.infer<typeof auditSourceSchema>;
export type FieldChange = z.infer<typeof fieldChangeSchema>;
