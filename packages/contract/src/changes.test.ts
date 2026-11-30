import { describe, expect, it } from 'vitest';

import { changeItemSchema, changeSeqSchema, changesQuerySchema, liveEventSchema } from './changes.js';

describe('change feed contract', () => {
  it('accepts decimal sequence numbers up to the bigint maximum only', () => {
    for (const seq of ['0', '1', '42', '9223372036854775807']) expect(changeSeqSchema.safeParse(seq).success).toBe(true);
    for (const seq of ['', '-1', '01', '1.5', 'seq_1', '9223372036854775808', '99999999999999999999']) expect(changeSeqSchema.safeParse(seq).success).toBe(false);
  });

  it('coerces the page limit and keeps since optional', () => {
    expect(changesQuerySchema.parse({ since: '7', limit: '20' })).toEqual({ since: '7', limit: 20 });
    expect(changesQuerySchema.parse({})).toEqual({});
    expect(changesQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
  });

  it('carries public ids, never internal uuids', () => {
    const item = { seq: '3', entityType: 'task', entityId: 'tsk_01', action: 'task.update', at: '2026-11-30T10:00:00.000Z', actorId: null, actorKind: null, requestId: null, projectId: null, taskIds: [] };
    expect(changeItemSchema.parse(item)).toEqual(item);
    expect(changeItemSchema.safeParse({ ...item, taskIds: ['0193b3c4-0000-7000-8000-000000000000'] }).success).toBe(false);
    expect(changeItemSchema.safeParse({ ...item, projectId: '0193b3c4-0000-7000-8000-000000000000' }).success).toBe(false);
    expect(changeItemSchema.safeParse({ ...item, actorKind: 'robot' }).success).toBe(false);
  });

  it('names every live event and rejects unknown ones', () => {
    expect(liveEventSchema.parse({ event: 'ready', data: { seq: '0' } })).toEqual({ event: 'ready', data: { seq: '0' } });
    expect(liveEventSchema.parse({ event: 'revoked', data: { reason: 'forbidden' } }).event).toBe('revoked');
    expect(liveEventSchema.safeParse({ event: 'snapshot', data: {} }).success).toBe(false);
  });
});
