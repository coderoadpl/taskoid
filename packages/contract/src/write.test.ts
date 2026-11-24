import { describe, expect, it } from 'vitest';
import { decodePublicId, type AuditEvent } from '@taskoid/domain';
import { auditEventWireSchema, auditPageSchema, auditQuerySchema, auditToWire, writeQuerySchema } from './write.js';

const event: AuditEvent = {
  id: '019ab712-5678-7000-8000-000000000001', tenantId: 'workspace', seq: '1', at: '2026-11-24T00:00:00.000Z',
  actorUserId: 'writer', actorId: null, tokenId: null, sessionId: null, host: null, source: 'api', requestId: 'request',
  idempotencyKey: null, planId: null, revertedEventId: null, entityType: 'task', entityId: 'tsk_00000000000000000000000001', action: 'task.create', changes: [],
};

describe('audit wire contract', () => {
  it('exposes aud ids that decode to the UUIDv7 storage identity', () => {
    const wire = auditToWire(event);
    expect(wire.id).toMatch(/^aud_/);
    expect(decodePublicId('aud', wire.id)).toBe(event.id);
    expect(decodePublicId('aud', wire.id)?.[14]).toBe('7');
    expect(auditPageSchema.parse({ items: [wire], nextCursor: null }).items).toEqual([wire]);
    expect(auditEventWireSchema.safeParse(event).success).toBe(false);
  });
  it.each(['tsk_00000000000000000000000001', 'aud_80000000000000000000000000', 'aud_short'])('rejects invalid audit id %s', (id) => {
    expect(auditEventWireSchema.safeParse({ ...event, id }).success).toBe(false);
  });
  it.each(['0', '201', '1.5', 'bad'])('rejects audit page limit %s', (limit) => {
    expect(auditQuerySchema.safeParse({ limit }).success).toBe(false);
  });
  it('uses shared numeric page bounds and rejects unknown preview fields', () => {
    expect(auditQuerySchema.parse({ limit: '200' }).limit).toBe(200);
    expect(writeQuerySchema.safeParse({ dryrun: 'true' }).success).toBe(false);
    expect(writeQuerySchema.parse({ dryRun: 'true' })).toEqual({ dryRun: 'true' });
  });
});
