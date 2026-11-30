import { z } from 'zod';

import { pageQueryInputSchema } from './pagination.js';
import { taskIdSchema } from './task.js';

const SEQ_PATTERN = /^(0|[1-9][0-9]{0,18})$/;
const SEQ_MAX = 9223372036854775807n;

export const changeSeqSchema = z.string().regex(SEQ_PATTERN).refine((seq) => SEQ_PATTERN.test(seq) && BigInt(seq) <= SEQ_MAX, 'The sequence number is out of range')
  .meta({ description: 'A workspace change sequence number as a decimal string.' });

export const changeItemSchema = z.object({
  seq: changeSeqSchema,
  entityType: z.string().min(1),
  entityId: z.string().min(1),
  action: z.string().min(1),
  at: z.iso.datetime({ offset: true }),
  actorId: z.string().regex(/^act_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).nullable(),
  actorKind: z.enum(['human', 'agent']).nullable(),
  requestId: z.string().min(1).max(200).nullable()
    .meta({ description: 'The X-Request-Id of the write that made this change; null unless the reader is the actor who made it.' }),
  projectId: z.string().regex(/^prj_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).nullable(),
  taskIds: z.array(taskIdSchema).max(2).meta({ description: 'The tasks a comment or relation change belongs to; empty for every other entity type.' }),
});
export type ChangeItem = z.infer<typeof changeItemSchema>;

export const changesQuerySchema = z.object({
  since: changeSeqSchema.optional().meta({ description: 'Return changes after this sequence number; omit it to read only the current head.' }),
  limit: pageQueryInputSchema.shape.limit,
});
export type ChangesQuery = z.input<typeof changesQuerySchema>;

export const changesPageSchema = z.object({ items: z.array(changeItemSchema), nextSeq: changeSeqSchema, hasMore: z.boolean() });
export type ChangesPage = z.infer<typeof changesPageSchema>;

export const eventsStreamQuerySchema = z.object({
  since: changeSeqSchema.optional().meta({ description: 'Resume after this sequence number; the Last-Event-ID header wins when both are sent.' }),
});

export const LIVE_EVENT_NAMES = ['ready', 'change', 'reset', 'revoked'] as const;
export type LiveEventName = (typeof LIVE_EVENT_NAMES)[number];
export const liveCursorEventSchema = z.object({ seq: changeSeqSchema });
export const liveRevokedEventSchema = z.object({ reason: z.enum(['unauthorized', 'forbidden']) });
export const liveEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('ready'), data: liveCursorEventSchema }),
  z.object({ event: z.literal('change'), data: changeItemSchema }),
  z.object({ event: z.literal('reset'), data: liveCursorEventSchema }),
  z.object({ event: z.literal('revoked'), data: liveRevokedEventSchema }),
]).meta({ description: 'One server-sent event: `event:` carries the name, `data:` the JSON payload and `id:` the sequence number to resume after. Events are invalidation signals, never entity state.' });
export type LiveEvent = z.infer<typeof liveEventSchema>;
