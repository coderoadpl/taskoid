import { z } from 'zod';
import { actorSchema, auditEventSchema, auditSourceSchema, fieldChangeSchema, encodePublicId, type AuditEvent } from '@taskoid/domain';
import { pageQueryInputSchema } from './pagination.js';

export const auditEventWireSchema = auditEventSchema.extend({
  id: z.string().regex(/^aud_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
  actorId: z.string().regex(/^act_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).nullable(),
  revertedEventId: z.string().regex(/^aud_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).nullable().default(null),
  causeEventId: z.string().regex(/^aud_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).nullable().default(null),
});
export const auditToWire = (event: AuditEvent) => auditEventWireSchema.parse({ ...event, id: encodePublicId('aud', event.id), actorId: event.actorId === null ? null : encodePublicId('act', event.actorId),
  revertedEventId: event.revertedEventId === null ? null : encodePublicId('aud', event.revertedEventId),
  causeEventId: event.causeEventId ? encodePublicId('aud', event.causeEventId) : null });

export const idempotencyKeySchema = z.string().min(1).max(255).regex(/^[\x21-\x7e]+$/);
export const tailscaleWriteAttributionSchema = z.object({
  actor: z.enum(['human', ...actorSchema.shape.agentKind.unwrap().exclude(['other']).options]),
  host: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/),
  session: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,254}$/),
});

export const writeHeadersSchema = z.object({
  'Idempotency-Key': idempotencyKeySchema.optional(),
  'Taskoid-Source': auditSourceSchema.optional(),
  'Taskoid-Host': z.string().min(1).max(255).regex(/^[\x21-\x7e]+$/).optional(),
  'Taskoid-Actor': tailscaleWriteAttributionSchema.shape.actor.optional().describe('Actor kind; required in Tailscale single-owner mode.'),
  'Taskoid-Session': tailscaleWriteAttributionSchema.shape.session.optional().describe('Audit session identifier; required in Tailscale single-owner mode.'),
});
export const writeQuerySchema = z.strictObject({ dryRun: z.enum(['true', 'false']).optional() });
export const dryRunSchema = <T extends z.ZodType>(result: T) => z.object({
  dryRun: z.literal(true), result,
  changes: z.array(fieldChangeSchema.extend({ entity: z.string(), id: z.string() })),
  warnings: z.array(z.string()),
});
export const auditQuerySchema = z.object({
  cursor: z.string().regex(/^seq_[0-9a-z]+$/).max(40).optional(),
  limit: pageQueryInputSchema.shape.limit,
});
export const auditPageSchema = z.object({ items: z.array(auditEventWireSchema), nextCursor: z.string().nullable() });
export const encodeAuditCursor = (seq: string): string => `seq_${BigInt(seq).toString(36)}`;
export const decodeAuditCursor = (cursor?: string): string => {
  let seq = 0n;
  for (const digit of (cursor ?? 'seq_0').slice(4)) seq = seq * 36n + BigInt(parseInt(digit, 36));
  return seq.toString();
};
