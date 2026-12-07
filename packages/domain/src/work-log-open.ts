import { z } from 'zod';
import { isHttpsUrl, isT3IdSegment, isT3InternalUri, workLogIdentityTextSchema, workLogT3IdSchema, type WorkLog } from './work-log.js';

export const T3_APP_ORIGIN = 'https://app.t3.codes';

const noWhitespace = (value: string) => !/\s/u.test(value);
export const t3HostSchema = workLogIdentityTextSchema
  .refine(noWhitespace, 'A host cannot contain whitespace')
  .refine((value) => !value.startsWith('-'), 'A host cannot start with "-"');
export const t3EnvironmentIdSchema = workLogT3IdSchema.refine(noWhitespace, 'A T3 environment id cannot contain whitespace');

export const t3HostMappingSchema = z.object({
  host: t3HostSchema, environmentId: t3EnvironmentIdSchema, version: z.number().int().positive(), updatedAt: z.iso.datetime({ offset: true }),
});
export type T3HostMapping = z.infer<typeof t3HostMappingSchema>;

export interface T3ThreadRef { environmentId: string; threadId: string }

const decodeSegment = (segment: string): string | null => {
  try {
    const decoded = decodeURIComponent(segment);
    return isT3IdSegment(decoded) ? decoded : null;
  } catch {
    return null;
  }
};

export const parseT3ThreadUrl = (value: string): T3ThreadRef | null => {
  const prefix = `${T3_APP_ORIGIN}/`;
  if (isT3InternalUri(value) || /[\\?#@\s]/u.test(value) || !URL.canParse(value)) return null;
  if (value.slice(0, prefix.length).toLowerCase() !== prefix) return null;
  const segments = value.slice(prefix.length).split('/');
  const [root, environment, thread] = segments;
  if (segments.length !== 3 || root !== 'threads' || environment === undefined || thread === undefined) return null;
  const environmentId = decodeSegment(environment);
  const threadId = decodeSegment(thread);
  return environmentId === null || threadId === null ? null : { environmentId, threadId };
};

export const buildT3ThreadUrl = (environmentId: string, threadId: string): string | null =>
  isT3IdSegment(environmentId) && isT3IdSegment(threadId)
    ? `${T3_APP_ORIGIN}/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`
    : null;

export const resumeAgentKindSchema = z.enum(['claude-code', 'codex']);
export type ResumeAgentKind = z.infer<typeof resumeAgentKindSchema>;
export const safeResumeSessionIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:@-]{0,255}$/u, 'Not a resumable session id');

export const resumeArgv = (agentKind: ResumeAgentKind, sessionId: string): string[] =>
  agentKind === 'claude-code' ? ['claude', '--resume', sessionId] : ['codex', 'resume', sessionId];

export const workLogOpenSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('url'), url: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('terminal'), agentKind: resumeAgentKindSchema, sessionId: safeResumeSessionIdSchema, host: t3HostSchema,
    cwd: z.string().nullable(), argv: z.array(z.string()).min(1),
  }),
  z.strictObject({ kind: z.literal('copy'), text: z.string().min(1), label: z.string().min(1) }),
]);
export type WorkLogOpen = z.infer<typeof workLogOpenSchema>;

export type WorkLogOpenSource = Pick<WorkLog,
  'agentKind' | 'nativeSessionId' | 'nativeThreadId' | 't3EnvironmentId' | 't3ThreadId' | 'threadUrl' | 'host' | 'cwd' | 'repoRoot'>;
export type T3HostEnvironments = ReadonlyMap<string, string>;

export const isSshSafeHost = (host: string) => t3HostSchema.safeParse(host).success;

const t3Id = (value: string | null) => (value !== null && isT3IdSegment(value) ? value : null);
const t3EnvironmentId = (value: string | undefined) => (value !== undefined && t3EnvironmentIdSchema.safeParse(value).success ? value : null);

const AGENT_LABELS: Record<WorkLog['agentKind'], string> = {
  'claude-code': 'Claude Code', codex: 'Codex', 't3-code': 'T3 Code', antigravity: 'Antigravity', other: 'Agent',
};

const t3ThreadOpen = (log: WorkLogOpenSource, threadId: string, t3HostEnvironments: T3HostEnvironments): WorkLogOpen => {
  const environmentId = t3Id(log.t3EnvironmentId) ?? t3EnvironmentId(t3HostEnvironments.get(log.host));
  const url = environmentId === null ? null : buildT3ThreadUrl(environmentId, threadId);
  return url === null
    ? { kind: 'copy', text: threadId, label: `T3 Code thread id (map host ${log.host} to a T3 environment to open it)` }
    : { kind: 'url', url };
};

export const deriveWorkLogOpen = (log: WorkLogOpenSource, t3HostEnvironments: T3HostEnvironments = new Map()): WorkLogOpen => {
  const sessionId = log.nativeThreadId ?? log.nativeSessionId;
  const threadId = t3Id(log.t3ThreadId);
  if (threadId !== null) return t3ThreadOpen(log, threadId, t3HostEnvironments);
  if (log.threadUrl !== null && !isT3InternalUri(log.threadUrl) && isHttpsUrl(log.threadUrl)) return { kind: 'url', url: log.threadUrl };
  const agentKind = resumeAgentKindSchema.safeParse(log.agentKind);
  if (agentKind.success && safeResumeSessionIdSchema.safeParse(sessionId).success && isSshSafeHost(log.host)) {
    return { kind: 'terminal', agentKind: agentKind.data, sessionId, host: log.host, cwd: log.cwd, argv: resumeArgv(agentKind.data, sessionId) };
  }
  if (log.agentKind === 'antigravity') {
    const workspace = log.repoRoot ?? log.cwd;
    return { kind: 'copy', text: sessionId, label: workspace === null ? 'Antigravity conversation id' : `Antigravity conversation id (workspace ${workspace})` };
  }
  return { kind: 'copy', text: sessionId, label: `${AGENT_LABELS[log.agentKind]} session id` };
};
