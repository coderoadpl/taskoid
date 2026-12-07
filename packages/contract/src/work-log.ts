import { z } from 'zod';
import {
  decodePublicId, deriveWorkLogOpen, deriveWorkLogState, encodePublicId, isT3InternalUri, parseT3ThreadUrl, T3_INTERNAL_URI_MESSAGE, workLogAgentKindSchema, workLogArtifactSchema, workLogDisplayStateSchema, workLogEventDataSchema,
  workLogEventNameSchema, workLogIdentityTextSchema, workLogRelationSchema, workLogRepositoryUrlSchema, workLogResumeSchema, workLogSchema,
  workLogOpenSchema, workLogStateSchema, workLogSummarySchema, workLogT3IdSchema, workLogTextSchema, workLogThreadUrlSchema, workLogTitleSchema,
  type T3HostEnvironments, type WorkLog, type WorkLogEvent, type WorkLogTaskLink,
} from '@taskoid/domain';
import { actorIdSchema, epicIdSchema } from './epic-id.js';
import { pageQueryInputSchema, pageSchema } from './pagination.js';
import { projectIdSchema } from './project.js';
import { taskIdSchema } from './task.js';
import { dryRunSchema } from './write.js';

export const workLogIdSchema = z.string().regex(/^wl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/)
  .refine((id) => z.uuid().safeParse(decodePublicId('wl', id)).success, 'Invalid work log UUID');
export const installationIdSchema = z.string().regex(/^ins_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/)
  .refine((id) => z.uuid().safeParse(decodePublicId('ins', id)).success, 'Invalid installation UUID');
const sourceEventIdSchema = z.string().min(1).max(200);
const instant = z.iso.datetime({ offset: true });

export const workLogWireSchema = workLogSchema.omit({ tenantId: true, tokenId: true }).extend({
  id: workLogIdSchema, projectId: projectIdSchema.nullable(), actorId: actorIdSchema.nullable(),
  installationId: installationIdSchema.nullable(), parentWorkLogId: workLogIdSchema.nullable(), state: workLogDisplayStateSchema,
  open: workLogOpenSchema,
});
export type WorkLogWire = z.infer<typeof workLogWireSchema>;
export const workLogEventWireSchema = z.object({
  sourceEventId: sourceEventIdSchema, eventName: workLogEventNameSchema, occurredAt: z.iso.datetime(), receivedAt: z.iso.datetime(), data: workLogEventDataSchema,
});
export const workLogTaskLinkWireSchema = z.object({ taskId: taskIdSchema, relation: workLogRelationSchema });
export const workLogDetailSchema = workLogWireSchema.extend({
  tasks: z.array(workLogTaskLinkWireSchema), events: z.array(workLogEventWireSchema), latestEventReceivedAt: z.iso.datetime().nullable(),
});
export const workLogsPageSchema = pageSchema(workLogWireSchema);

const optionalText = (max: number) => workLogTextSchema(max).nullable().optional();
const workLogDescriptionFields = {
  provider: optionalText(512), rootSessionId: optionalText(512), forkedFromThreadId: optionalText(512), agentType: optionalText(512),
  parentWorkLogId: workLogIdSchema.nullable().optional(), t3EnvironmentId: workLogT3IdSchema.nullable().optional(), t3ThreadId: workLogT3IdSchema.nullable().optional(),
  threadUrl: workLogThreadUrlSchema.nullable().optional(), cwd: optionalText(4096), repoRoot: optionalText(4096), repositoryUrl: workLogRepositoryUrlSchema.nullable().optional(),
  gitBranch: optionalText(512), commitSha: optionalText(128), worktreePath: optionalText(4096), resume: workLogResumeSchema.nullable().optional(),
  modelRequested: optionalText(200), modelServed: optionalText(200),
  title: workLogTitleSchema.nullable().optional(), summary: workLogSummarySchema.nullable().optional(),
  artifacts: z.array(workLogArtifactSchema).max(100).optional(), state: workLogStateSchema.optional(),
  endedAt: instant.nullable().optional(), lastActivityAt: instant.optional(),
};
export const workLogUpdateInputSchema = z.strictObject(workLogDescriptionFields);
export const workLogUpsertInputSchema = z.strictObject({
  ...workLogDescriptionFields,
  installationId: installationIdSchema.optional(), nativeThreadId: workLogIdentityTextSchema.optional(), agentId: workLogIdentityTextSchema.optional(),
  host: workLogIdentityTextSchema, startedAt: instant.optional(), localSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  projectId: projectIdSchema.nullable().optional(),
});
export const workLogLinkTaskInputSchema = z.strictObject({ relation: workLogRelationSchema.default('primary') });
export const workLogEventInputSchema = z.strictObject({
  sourceEventId: sourceEventIdSchema, eventName: workLogEventNameSchema, occurredAt: instant.optional(), data: workLogEventDataSchema.optional(),
  title: workLogDescriptionFields.title, summary: workLogDescriptionFields.summary, artifacts: workLogDescriptionFields.artifacts,
  state: workLogDescriptionFields.state, endedAt: workLogDescriptionFields.endedAt, lastActivityAt: workLogDescriptionFields.lastActivityAt,
  localSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
});
export const workLogRouteInputSchema = z.strictObject({ projectId: projectIdSchema.nullable() });
export const workLogLinkThreadInputSchema = z.strictObject({
  url: z.string().min(1).max(2048)
    .refine((value) => !isT3InternalUri(value), T3_INTERNAL_URI_MESSAGE)
    .refine((value) => isT3InternalUri(value) || parseT3ThreadUrl(value) !== null, 'Expected a https://app.t3.codes/threads/<environmentId>/<threadId> link'),
});
export const workLogsQuerySchema = pageQueryInputSchema.extend({
  projectId: projectIdSchema.optional(), state: workLogDisplayStateSchema.optional(), unrouted: z.enum(['true', 'false']).optional(),
  agentKind: workLogAgentKindSchema.optional(), taskId: taskIdSchema.optional(), epicId: epicIdSchema.optional(),
}).strict();
export const workLogGetQuerySchema = z.strictObject({ sourceEventId: sourceEventIdSchema.optional() });
export type WorkLogUpsertInput = z.input<typeof workLogUpsertInputSchema>;
export type WorkLogUpdateInput = z.input<typeof workLogUpdateInputSchema>;
export type WorkLogEventInput = z.input<typeof workLogEventInputSchema>;
export type WorkLogLinkThreadInput = z.input<typeof workLogLinkThreadInputSchema>;
export type WorkLogsQuery = z.input<typeof workLogsQuerySchema>;
export type WorkLogGetQuery = z.input<typeof workLogGetQuerySchema>;

export const workLogWriteResultSchema = z.object({ workLog: workLogWireSchema });
export const workLogWriteOutputSchema = z.union([workLogWriteResultSchema, dryRunSchema(workLogWriteResultSchema)]);
export const workLogLinkResultSchema = z.object({ workLog: workLogWireSchema, link: workLogTaskLinkWireSchema });
export const workLogLinkOutputSchema = z.union([workLogLinkResultSchema, dryRunSchema(workLogLinkResultSchema)]);
export const workLogEventResultSchema = z.object({ workLog: workLogWireSchema, event: workLogEventWireSchema, duplicate: z.boolean() });
export const workLogEventOutputSchema = z.union([workLogEventResultSchema, dryRunSchema(workLogEventResultSchema)]);

const publicOrNull = (prefix: 'prj' | 'act' | 'ins' | 'wl', id: string | null) => (id === null ? null : encodePublicId(prefix, id));
export const workLogToWire = (log: WorkLog, nowMs?: number, t3HostEnvironments?: T3HostEnvironments): WorkLogWire => workLogWireSchema.parse({ ...log,
  state: nowMs === undefined ? log.state : deriveWorkLogState(log, nowMs), open: deriveWorkLogOpen(log, t3HostEnvironments),
  id: encodePublicId('wl', log.id), projectId: publicOrNull('prj', log.projectId), actorId: publicOrNull('act', log.actorId),
  installationId: publicOrNull('ins', log.installationId), parentWorkLogId: publicOrNull('wl', log.parentWorkLogId),
});
export const workLogEventToWire = ({ sourceEventId, eventName, occurredAt, receivedAt, data }: WorkLogEvent) =>
  workLogEventWireSchema.parse({ sourceEventId, eventName, occurredAt, receivedAt, data });
export const workLogTaskLinkToWire = (link: WorkLogTaskLink) => workLogTaskLinkWireSchema.parse({ taskId: encodePublicId('tsk', link.taskId), relation: link.relation });
