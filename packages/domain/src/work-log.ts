import { z } from 'zod';
import { ACTOR_AGENT_KINDS } from './workspace.js';

export const workLogAgentKindSchema = z.enum(ACTOR_AGENT_KINDS);
export type WorkLogAgentKind = z.infer<typeof workLogAgentKindSchema>;
export const workLogStateSchema = z.enum(['active', 'idle', 'waiting', 'interrupted', 'failed', 'ended']);
export type WorkLogState = z.infer<typeof workLogStateSchema>;
export const workLogEvidenceLevelSchema = z.enum(['client-reported', 'connector-observed']);
export const workLogRelationSchema = z.enum(['primary', 'supporting', 'review']);
export type WorkLogRelation = z.infer<typeof workLogRelationSchema>;
export const workLogArtifactKindSchema = z.enum(['pr', 'commit', 'branch', 'file', 'url']);

export const workLogTextSchema = (max: number) => z.string().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]*$/u, 'Control characters are not allowed');
export const workLogIdentityTextSchema = workLogTextSchema(512);

export const workLogResumeSchema = z.strictObject({
  executable: workLogTextSchema(512),
  args: z.array(z.string().max(4096).regex(/^[^\u0000]*$/u, 'NUL is not allowed in an argument')).max(64),
});
export type WorkLogResume = z.infer<typeof workLogResumeSchema>;
export const workLogArtifactSchema = z.strictObject({ kind: workLogArtifactKindSchema, value: workLogTextSchema(2048) });
export type WorkLogArtifact = z.infer<typeof workLogArtifactSchema>;
export const workLogTitleSchema = z.string().trim().min(1).max(200);
export const workLogSummarySchema = z.string().refine((summary) => new TextEncoder().encode(summary).length <= 4096, 'Summary must be at most 4 KiB')
  .meta({ maxLength: 4096 });

const USERINFO_WITHOUT_SCHEME = /^[^\s/@:]+:[^\s/@]*@/u;
const HIERARCHICAL_URL = /^[a-z][a-z0-9+.-]*:\/\//iu;

export const stripUrlUserinfo = (value: string): string => {
  if (!HIERARCHICAL_URL.test(value) || !URL.canParse(value)) return value.replace(USERINFO_WITHOUT_SCHEME, '');
  const url = new URL(value);
  if (url.username === '' && url.password === '') return value;
  url.username = '';
  url.password = '';
  return url.toString();
};

export const workLogSchema = z.object({
  id: z.uuid(), tenantId: z.string(), projectId: z.uuid().nullable(),
  actorId: z.uuid().nullable(), tokenId: z.string().nullable(), installationId: z.uuid().nullable(),
  agentKind: workLogAgentKindSchema, provider: z.string().nullable(),
  nativeSessionId: z.string(), nativeThreadId: z.string().nullable(), rootSessionId: z.string().nullable(), forkedFromThreadId: z.string().nullable(),
  agentId: z.string().nullable(), agentType: z.string().nullable(), parentWorkLogId: z.uuid().nullable(),
  t3EnvironmentId: z.string().nullable(), t3ThreadId: z.string().nullable(), threadUrl: z.string().nullable(),
  host: z.string(), cwd: z.string().nullable(), repoRoot: z.string().nullable(), repositoryUrl: z.string().nullable(),
  gitBranch: z.string().nullable(), commitSha: z.string().nullable(), worktreePath: z.string().nullable(),
  resume: workLogResumeSchema.nullable(), modelRequested: z.string().nullable(), modelServed: z.string().nullable(),
  title: z.string().nullable(), summary: z.string().nullable(), artifacts: z.array(workLogArtifactSchema),
  state: workLogStateSchema, evidenceLevel: workLogEvidenceLevelSchema,
  startedAt: z.iso.datetime(), lastActivityAt: z.iso.datetime(), endedAt: z.iso.datetime().nullable(),
  localSequence: z.number().int().nonnegative(), version: z.number().int().positive(),
});
export type WorkLog = z.infer<typeof workLogSchema>;

export const workLogTaskLinkSchema = z.object({ taskId: z.uuid(), relation: workLogRelationSchema });
export type WorkLogTaskLink = z.infer<typeof workLogTaskLinkSchema>;

export const workLogEventNameSchema = z.string().min(1).max(64).regex(/^[a-z][a-z0-9_.-]*$/u);
export const workLogEventDataSchema = z.record(z.string(), z.unknown())
  .refine((data) => new TextEncoder().encode(JSON.stringify(data)).length <= 16_384, 'Event data must be at most 16 KiB of JSON');
export const workLogEventSchema = z.object({
  id: z.uuid(), workLogId: z.uuid(), eventName: workLogEventNameSchema, sourceEventId: z.string().min(1).max(200),
  occurredAt: z.iso.datetime(), receivedAt: z.iso.datetime(), data: workLogEventDataSchema,
});
export type WorkLogEvent = z.infer<typeof workLogEventSchema>;
