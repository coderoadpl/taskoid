import { z } from 'zod';
import { auditSourceSchema, fieldChangeSchema, workLogAgentKindSchema, workLogDisplayStateSchema, workLogOpenSchema, workLogStateSchema } from '@taskoid/domain';
import { actorIdSchema } from './epic-id.js';
import { decodeJsonCursor, encodeJsonCursor, pageQueryInputSchema, pageSchema } from './pagination.js';
import { projectIdSchema } from './project.js';
import { taskIdSchema } from './task.js';
import { workLogIdSchema } from './work-log.js';

const instant = z.iso.datetime({ offset: true });

export const agentFeedKindSchema = z.enum(['worklog', 'audit']);
export type AgentFeedKind = z.output<typeof agentFeedKindSchema>;
export interface AgentFeedCursor { at: string; kind: AgentFeedKind; id: string }
const agentFeedCursorSchema = z.tuple([z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/), agentFeedKindSchema, z.uuid()]);
export const encodeAgentFeedCursor = ({ at, kind, id }: AgentFeedCursor): string => encodeJsonCursor([at, kind, id]);
export const decodeAgentFeedCursor = (cursor: string): AgentFeedCursor | null => {
  const tuple = agentFeedCursorSchema.safeParse(decodeJsonCursor(cursor));
  return tuple.success && !Number.isNaN(Date.parse(tuple.data[0])) ? { at: tuple.data[0], kind: tuple.data[1], id: tuple.data[2] } : null;
};
export const agentFeedQuerySchema = pageQueryInputSchema.extend({
  agentKind: workLogAgentKindSchema.optional(), host: z.string().min(1).max(255).optional(), projectId: projectIdSchema.optional(),
  action: z.string().min(1).max(100).optional(), kind: agentFeedKindSchema.optional(), unrouted: z.enum(['true', 'false']).optional(),
}).strict();
export type AgentFeedQuery = z.input<typeof agentFeedQuerySchema>;

export const agentFeedWorkLogItemSchema = z.object({
  kind: z.literal('worklog'), id: workLogIdSchema, occurredAt: instant, agentKind: workLogAgentKindSchema,
  state: workLogStateSchema, displayState: workLogDisplayStateSchema, host: z.string(), projectId: projectIdSchema.nullable(),
  title: z.string().nullable(), summary: z.string().nullable(), taskIds: z.array(taskIdSchema), open: workLogOpenSchema,
});
export const agentFeedAuditItemSchema = z.object({
  kind: z.literal('audit'), id: z.string().regex(/^aud_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/), seq: z.string().regex(/^[1-9][0-9]*$/),
  occurredAt: instant, action: z.string(), entityType: z.string(), entityId: z.string(), projectId: projectIdSchema.nullable(),
  actorId: actorIdSchema, agentKind: workLogAgentKindSchema, host: z.string().nullable(), source: auditSourceSchema,
  changes: z.array(fieldChangeSchema),
});
export const agentFeedItemSchema = z.discriminatedUnion('kind', [agentFeedWorkLogItemSchema, agentFeedAuditItemSchema]);
export type AgentFeedItem = z.output<typeof agentFeedItemSchema>;
export const agentFeedPageSchema = pageSchema(agentFeedItemSchema);
export type AgentFeedPage = z.output<typeof agentFeedPageSchema>;
