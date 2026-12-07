import { z } from 'zod';
import { isHttpsUrl, isT3InternalUri, workLogIdentityTextSchema, workLogT3IdSchema, type WorkLog } from './work-log.js';

export const T3_APP_ORIGIN = 'https://app.t3.codes';

const noWhitespace = (value: string) => !/\s/u.test(value);
export const t3HostSchema = workLogIdentityTextSchema
  .refine(noWhitespace, 'A host cannot contain whitespace')
  .refine((value) => !value.startsWith('-'), 'A host cannot start with "-"');
export const t3EnvironmentIdSchema = workLogT3IdSchema.refine(noWhitespace, 'A T3 environment id cannot contain whitespace');

export const t3HostMappingSchema = z.object({ host: t3HostSchema, environmentId: t3EnvironmentIdSchema, updatedAt: z.iso.datetime({ offset: true }) });
export type T3HostMapping = z.infer<typeof t3HostMappingSchema>;

export interface T3ThreadRef { environmentId: string; threadId: string }

const decodeSegment = (segment: string): string | null => {
  try {
    const decoded = decodeURIComponent(segment);
    return workLogT3IdSchema.safeParse(decoded).success ? decoded : null;
  } catch {
    return null;
  }
};

export const parseT3ThreadUrl = (value: string): T3ThreadRef | null => {
  if (isT3InternalUri(value) || /[\\?#@\s]/u.test(value) || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.host !== 'app.t3.codes' || url.username !== '' || url.password !== '') return null;
  if (!value.toLowerCase().startsWith(`${T3_APP_ORIGIN}/`)) return null;
  const [lead, root, environment, thread, ...rest] = url.pathname.split('/');
  if (lead !== '' || root !== 'threads' || environment === undefined || thread === undefined || rest.length > 0) return null;
  const environmentId = decodeSegment(environment);
  const threadId = decodeSegment(thread);
  return environmentId === null || threadId === null ? null : { environmentId, threadId };
};

export const buildT3ThreadUrl = (environmentId: string, threadId: string): string =>
  `${T3_APP_ORIGIN}/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;

export const workLogOpenSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('url'), url: z.string().min(1) }),
  z.strictObject({
    kind: z.literal('terminal'), host: z.string().min(1), cwd: z.string().nullable(),
    argv: z.array(z.string()).min(1), remoteArgv: z.array(z.string()).min(4),
  }),
  z.strictObject({ kind: z.literal('copy'), text: z.string().min(1), label: z.string().min(1) }),
]);
export type WorkLogOpen = z.infer<typeof workLogOpenSchema>;

export type WorkLogOpenSource = Pick<WorkLog,
  'agentKind' | 'nativeSessionId' | 'nativeThreadId' | 't3EnvironmentId' | 't3ThreadId' | 'threadUrl' | 'host' | 'cwd' | 'repoRoot' | 'resume'>;
export type T3HostEnvironments = ReadonlyMap<string, string>;

export const isSshSafeHost = (host: string) => t3HostSchema.safeParse(host).success;

const t3Id = (value: string | null) => (value !== null && workLogT3IdSchema.safeParse(value).success ? value : null);
const t3EnvironmentId = (value: string | undefined) => (value !== undefined && t3EnvironmentIdSchema.safeParse(value).success ? value : null);

const resumeArgv = (log: WorkLogOpenSource, sessionId: string): string[] => {
  if (log.resume) return [log.resume.executable, ...log.resume.args];
  return log.agentKind === 'claude-code' ? ['claude', '--resume', sessionId] : ['codex', 'resume', sessionId];
};

const AGENT_LABELS: Record<WorkLog['agentKind'], string> = {
  'claude-code': 'Claude Code', codex: 'Codex', 't3-code': 'T3 Code', antigravity: 'Antigravity', other: 'Agent',
};

export const deriveWorkLogOpen = (log: WorkLogOpenSource, t3HostEnvironments: T3HostEnvironments = new Map()): WorkLogOpen => {
  const sessionId = log.nativeThreadId ?? log.nativeSessionId;
  const threadId = t3Id(log.t3ThreadId);
  if (threadId !== null) {
    const environmentId = t3Id(log.t3EnvironmentId) ?? t3EnvironmentId(t3HostEnvironments.get(log.host));
    return environmentId === null
      ? { kind: 'copy', text: threadId, label: `T3 Code thread id (map host ${log.host} to a T3 environment to open it)` }
      : { kind: 'url', url: buildT3ThreadUrl(environmentId, threadId) };
  }
  if (log.threadUrl !== null && !isT3InternalUri(log.threadUrl) && isHttpsUrl(log.threadUrl)) return { kind: 'url', url: log.threadUrl };
  if ((log.agentKind === 'claude-code' || log.agentKind === 'codex') && isSshSafeHost(log.host)) {
    const argv = resumeArgv(log, sessionId);
    return { kind: 'terminal', host: log.host, cwd: log.cwd, argv, remoteArgv: ['ssh', '-t', log.host, ...argv] };
  }
  if (log.agentKind === 'antigravity') {
    const workspace = log.repoRoot ?? log.cwd;
    return { kind: 'copy', text: sessionId, label: workspace === null ? 'Antigravity conversation id' : `Antigravity conversation id (workspace ${workspace})` };
  }
  return { kind: 'copy', text: sessionId, label: `${AGENT_LABELS[log.agentKind]} session id` };
};
