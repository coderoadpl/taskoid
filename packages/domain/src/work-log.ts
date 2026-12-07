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

const URL_SCHEMES = ['http:', 'https:', 'ssh:', 'git:', 'git+ssh:', 'git+https:'];
const THREAD_URL = /^https?:\/\//iu;
const REPOSITORY_URL = /^(?:https?|ssh|git|git\+ssh|git\+https):\/\//iu;
const SCP_ADDRESS = /^(?:([a-z0-9._-]+)(:[^@\s/]*)?@)?([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):([^\s/][^\s]*)$/iu;
const SCP_RESERVED_HOSTS = new Set(['http', 'https', 'ssh', 'git', 'ftp', 'file', 'javascript', 'data']);

const parsedUrl = (value: string, scheme: RegExp) => {
  if (value.includes('\\') || !scheme.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  return URL_SCHEMES.includes(url.protocol) && url.hostname.length > 0 ? url : null;
};

const scpAddress = (value: string) => {
  if (value.includes('\\')) return null;
  const match = SCP_ADDRESS.exec(value);
  if (!match) return null;
  const [, , password, host = '', path = ''] = match;
  return SCP_RESERVED_HOSTS.has(host.toLowerCase()) || /^[^/]*@/u.test(path) ? null : { password, host, path };
};

export const stripUrlUserinfo = (value: string): string => {
  const url = parsedUrl(value, REPOSITORY_URL);
  if (url) {
    if (url.username === '' && url.password === '') return value;
    url.username = '';
    url.password = '';
    return url.toString();
  }
  const scp = scpAddress(value);
  if (!scp) throw new Error('Unrecognized repository address');
  return value.startsWith('git@') && scp.password === undefined ? value : `${scp.host}:${scp.path}`;
};

export const T3_INTERNAL_URI_MESSAGE = 'Internal t3-thread:// URIs are never stored; use the https://app.t3.codes/threads/<environmentId>/<threadId> link';
export const isT3InternalUri = (value: string) => /^\s*t3-thread:/iu.test(value);
export const workLogThreadUrlSchema = workLogTextSchema(2048)
  .refine((value) => !isT3InternalUri(value), T3_INTERNAL_URI_MESSAGE)
  .refine((value) => isT3InternalUri(value) || ['http:', 'https:'].includes(parsedUrl(value, THREAD_URL)?.protocol ?? ''), 'Thread URL must be an http or https URL');
export const workLogT3IdSchema = workLogIdentityTextSchema
  .refine((value) => !isT3InternalUri(value), T3_INTERNAL_URI_MESSAGE)
  .refine((value) => !value.includes('/'), 'A T3 id cannot contain "/"')
  .refine((value) => value !== '.' && value !== '..', 'A T3 id cannot be "." or ".."');
export const isT3IdSegment = (value: string) => workLogT3IdSchema.safeParse(value).success;
export const isHttpsUrl = (value: string) => parsedUrl(value, THREAD_URL)?.protocol === 'https:';
export const workLogRepositoryUrlSchema = workLogTextSchema(2048)
  .refine((value) => parsedUrl(value, REPOSITORY_URL) !== null || scpAddress(value) !== null, 'Repository URL must be an http, https, ssh or git URL or an scp-like git address');

export const WORK_LOG_STALLED_AFTER_MS = 24 * 60 * 60 * 1000;
export const WORK_LOG_LIVE_STATES = ['active', 'idle', 'waiting'] as const satisfies readonly WorkLogState[];
export const workLogDisplayStateSchema = z.enum([...workLogStateSchema.options, 'stalled']);
export type WorkLogDisplayState = z.infer<typeof workLogDisplayStateSchema>;
const isLiveState = (state: WorkLogState) => WORK_LOG_LIVE_STATES.some((live) => live === state);

export const deriveWorkLogState = (log: Pick<WorkLog, 'state' | 'lastActivityAt'>, nowMs: number): WorkLogDisplayState =>
  isLiveState(log.state) && nowMs - Date.parse(log.lastActivityAt) >= WORK_LOG_STALLED_AFTER_MS ? 'stalled' : log.state;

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
