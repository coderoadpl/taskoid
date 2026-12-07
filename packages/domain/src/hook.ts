import { z } from 'zod';
import { err, ok, type Result } from './result.js';
import { validation, type AppError } from './errors.js';
import { decodePublicId } from './public-id.js';
import { captureAntigravitySession, captureT3Thread } from './session-capture.js';
import { workLogIdentityTextSchema, workLogTextSchema, type WorkLogState } from './work-log.js';

export const HOOK_HARNESSES = ['claude-code', 'codex', 'antigravity'] as const;
export type HookHarness = (typeof HOOK_HARNESSES)[number];
export const HOOK_EVENTS = [
  'SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop',
  'Stop', 'StopFailure', 'PostModelRequest', 'Interrupt', 'SessionEnd',
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export const HOOK_CONTEXT_MAX_LINES = 12;
export const STOP_DEBOUNCE_MS = 60_000;
const CONTEXT_LINE_MAX = 240;
const REDACTED_TEXT_MAX = 500;
const SENT_KEYS_KEPT = 64;

const eventKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/gu, '');
export const parseHookHarness = (value: string): HookHarness | null => HOOK_HARNESSES.find((harness) => harness === value.trim().toLowerCase()) ?? null;
export const parseHookEvent = (value: string): HookEvent | null => HOOK_EVENTS.find((event) => eventKey(event) === eventKey(value)) ?? null;

export const hookPayloadSchema = z.record(z.string(), z.unknown());
export type HookPayload = z.infer<typeof hookPayloadSchema>;
type Env = Readonly<Record<string, string | undefined>>;

const identityText = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return workLogIdentityTextSchema.safeParse(trimmed).success ? trimmed : undefined;
};
const pathText = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return workLogTextSchema(4096).safeParse(trimmed).success ? trimmed : undefined;
};
const pick = (payload: HookPayload, read: (value: unknown) => string | undefined, ...keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = read(payload[key]);
    if (value !== undefined) return value;
  }
  return undefined;
};
const rawText = (payload: HookPayload, ...keys: string[]): string | undefined =>
  pick(payload, (value) => (typeof value === 'string' && value.trim() !== '' ? value : undefined), ...keys);

export interface HookSession {
  harness: HookHarness;
  event: HookEvent;
  nativeSessionId: string;
  nativeThreadId?: string | undefined;
  rootSessionId?: string | undefined;
  agentId?: string | undefined;
  agentType?: string | undefined;
  cwd?: string | undefined;
  repoRoot?: string | undefined;
  transcriptPath?: string | undefined;
  source?: string | undefined;
  promptId?: string | undefined;
  toolUseId?: string | undefined;
  toolName?: string | undefined;
  turnId?: string | undefined;
  model?: string | undefined;
  stopHookActive: boolean;
  t3ThreadId?: string | undefined;
  t3EnvironmentId?: string | undefined;
  prompt?: string | undefined;
  failure?: string | undefined;
  reason?: string | undefined;
  modelFailed: boolean;
}

const defined = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));

const errorText = (payload: HookPayload): string | undefined => {
  const direct = rawText(payload, 'error', 'error_message', 'errorMessage', 'reason', 'message');
  if (direct !== undefined) return direct;
  const nested = z.object({ message: z.string() }).safeParse(payload['error']);
  return nested.success ? nested.data.message : undefined;
};

const modelRequestFailed = (payload: HookPayload): boolean => {
  if (payload['success'] === false || payload['ok'] === false) return true;
  const status = z.number().safeParse(payload['status'] ?? payload['status_code'] ?? payload['statusCode']);
  if (status.success && status.data >= 400) return true;
  return payload['error'] !== undefined && payload['error'] !== null && payload['error'] !== false;
};

export const normalizeHook = (harness: HookHarness, event: HookEvent, payload: HookPayload, env: Env): Result<HookSession, AppError> => {
  const thread = captureT3Thread(env);
  const t3 = thread.ok && thread.value !== null ? thread.value : {};
  let nativeSessionId: string | undefined;
  let cwd = pick(payload, pathText, 'cwd');
  let repoRoot: string | undefined;
  if (harness === 'antigravity') {
    const captured = captureAntigravitySession(payload, env);
    if (!captured.ok) return captured;
    nativeSessionId = captured.value.nativeSessionId;
    cwd = captured.value.cwd ?? cwd;
    repoRoot = captured.value.repoRoot;
  } else {
    nativeSessionId = pick(payload, identityText, 'session_id', 'sessionId');
  }
  if (nativeSessionId === undefined) return err(validation(`The ${harness} hook payload has no session id`));
  const stopHookActive = payload['stop_hook_active'] === true || payload['stopHookActive'] === true;
  const failing = event === 'PostToolUseFailure' || event === 'StopFailure' || event === 'PostModelRequest';
  return ok({
    harness, event, nativeSessionId, stopHookActive,
    modelFailed: event === 'PostModelRequest' && modelRequestFailed(payload),
    nativeThreadId: harness === 'codex' ? pick(payload, identityText, 'thread_id', 'threadId') : undefined,
    rootSessionId: pick(payload, identityText, 'root_session_id', 'rootSessionId'),
    agentId: pick(payload, identityText, 'agent_id', 'agentId'),
    agentType: pick(payload, identityText, 'agent_type', 'agentType'),
    cwd, repoRoot: repoRoot ?? pick(payload, pathText, 'workspaceRoot', 'workspace_root'),
    transcriptPath: pick(payload, pathText, 'transcript_path', 'transcriptPath'),
    source: pick(payload, identityText, 'source'),
    promptId: pick(payload, identityText, 'prompt_id', 'promptId'),
    toolUseId: pick(payload, identityText, 'tool_use_id', 'toolUseId'),
    toolName: pick(payload, identityText, 'tool_name', 'toolName'),
    turnId: pick(payload, identityText, 'turn_id', 'turnId'),
    model: pick(payload, identityText, 'model'),
    prompt: event === 'UserPromptSubmit' ? rawText(payload, 'prompt', 'user_prompt', 'userPrompt') : undefined,
    failure: failing ? errorText(payload) : undefined,
    reason: event === 'SessionEnd' ? pick(payload, identityText, 'reason') : undefined,
    ...t3,
  });
};

const TASK_REF = /\b(?:[A-Z]{2,6}-[1-9][0-9]{0,8}|tsk_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25})\b/gu;
const MAX_TASK_REFS = 5;
export const extractTaskRefs = (text: string): string[] => [...new Set(text.match(TASK_REF) ?? [])].slice(0, MAX_TASK_REFS);
export const taskRefsChanged = (previous: readonly string[], next: readonly string[]): boolean => {
  if (next.length === 0) return false;
  const seen = new Set(previous);
  return next.length !== previous.length || next.some((ref) => !seen.has(ref));
};

export const stopDue = (lastStopAtMs: number | undefined, nowMs: number): boolean =>
  lastStopAtMs === undefined || nowMs - lastStopAtMs >= STOP_DEBOUNCE_MS || nowMs < lastStopAtMs;

const CONTROL = /[\u0000-\u001f\u007f]+/gu;
export const formatHookContext = (lines: readonly string[]): string[] => {
  const clean = lines.map((line) => line.replace(CONTROL, ' ').trim()).filter((line) => line !== '')
    .map((line) => (line.length > CONTEXT_LINE_MAX ? `${line.slice(0, CONTEXT_LINE_MAX - 1)}…` : line));
  if (clean.length <= HOOK_CONTEXT_MAX_LINES) return clean;
  return [...clean.slice(0, HOOK_CONTEXT_MAX_LINES - 1), `… ${String(clean.length - HOOK_CONTEXT_MAX_LINES + 1)} more`];
};

const hookOutputSchema = z.strictObject({
  hookSpecificOutput: z.strictObject({ hookEventName: z.enum(HOOK_EVENTS), additionalContext: z.string().min(1) }),
});
export type HookOutput = z.infer<typeof hookOutputSchema>;
export const isNonBlockingHookOutput = (value: unknown): boolean => value === null || hookOutputSchema.safeParse(value).success;
export const hookOutput = (event: HookEvent, lines: readonly string[]): HookOutput | null => {
  const context = formatHookContext(lines);
  return event === 'Stop' || context.length === 0 ? null : { hookSpecificOutput: { hookEventName: event, additionalContext: context.join('\n') } };
};

const REDACTIONS: readonly (readonly [RegExp, string])[] = [
  [/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/giu, '[redacted]'],
  [/\b((?:api[_-]?key|token|secret|password|passwd|pwd|authorization|cookie)["']?\s*[:=]\s*)["']?[^\s"',;]+/giu, '$1[redacted]'],
  [/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|github_pat|xox[abpr]|glpat|AKIA)[-_][A-Za-z0-9_-]{8,}/gu, '[redacted]'],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu, '[email]'],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/gu, '[redacted]'],
  [/:\/\/[^/\s:@]+:[^/\s@]+@/gu, '://[redacted]@'],
];
export const redactHookText = (text: string): string => {
  const redacted = REDACTIONS.reduce((current, [pattern, replacement]) => current.replace(pattern, replacement), text.replace(CONTROL, ' ')).trim();
  return redacted.length > REDACTED_TEXT_MAX ? `${redacted.slice(0, REDACTED_TEXT_MAX - 1)}…` : redacted;
};

export const isTaskoidTool = (toolName: string | undefined): boolean =>
  toolName !== undefined && /^mcp__(?:[a-z0-9_-]*?_)?taskoid(?:__|_[a-z0-9-]*__)/iu.test(toolName);

const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
};
const fnv1a = (text: string, seed: number): string => {
  let hash = seed;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};
export const hookPayloadDigest = (payload: HookPayload): string => {
  const text = stableJson(payload);
  return `${fnv1a(text, 0x811c9dc5)}${fnv1a(text, 0x050c5d1f)}`;
};

export interface HookDedupeParts { installation: string; nativeSessionId: string; agentId: string | null; event: HookEvent; sourceId: string }
export const hookDedupeKey = (parts: HookDedupeParts): string =>
  [parts.installation, parts.nativeSessionId, parts.agentId ?? '', parts.event, parts.sourceId].map(encodeURIComponent).join('|');

export type HookRoute =
  | { kind: 'declined' }
  | { kind: 'project'; projectId: string; displayName: string | null; repoRoot: string | null; worktreePath: string | null }
  | { kind: 'shared'; candidates: readonly { projectId: string; label: string; description?: string | undefined }[]; repoRoot: string | null; worktreePath: string | null }
  | { kind: 'unrouted'; reason: 'unmapped' | 'invalid' | 'git'; repoRoot: string | null; worktreePath: string | null };

export const hookSessionStateSchema = z.object({
  version: z.literal(1),
  nativeThreadId: z.string().nullable().optional(),
  workLogId: z.string().optional(),
  lastSequence: z.number().int().nonnegative(),
  lastStopAt: z.number().int().optional(),
  taskRefs: z.array(z.string()),
  sentKeys: z.array(z.string()),
});
export type HookSessionState = z.infer<typeof hookSessionStateSchema>;
export const emptyHookSessionState = (): HookSessionState => ({ version: 1, lastSequence: 0, taskRefs: [], sentKeys: [] });
export const rememberSentKey = (state: HookSessionState, key: string): HookSessionState =>
  ({ ...state, sentKeys: [...state.sentKeys.filter((known) => known !== key), key].slice(-SENT_KEYS_KEPT) });

const outboxEventSchema = z.object({
  sourceEventId: z.string().min(1).max(200), eventName: z.string().min(1).max(64),
  occurredAt: z.iso.datetime({ offset: true }), data: z.record(z.string(), z.unknown()),
});
export const hookOutboxEntrySchema = z.object({
  version: z.literal(1),
  key: z.string().min(1).max(4096),
  sequence: z.number().int().positive(),
  createdAt: z.iso.datetime({ offset: true }),
  origin: z.string().nullable(),
  workspace: z.string().nullable(),
  harness: z.enum(HOOK_HARNESSES),
  event: z.enum(HOOK_EVENTS),
  nativeSessionId: z.string().min(1),
  agentId: z.string().nullable(),
  upsert: z.record(z.string(), z.unknown()),
  parent: z.record(z.string(), z.unknown()).nullable(),
  workLogEvent: outboxEventSchema.nullable(),
});
export type HookOutboxEntry = z.infer<typeof hookOutboxEntrySchema>;

export type HookContextPlan =
  | { kind: 'session-start'; route: HookRoute }
  | { kind: 'task-refs'; refs: readonly string[] };

export interface HookPlanInput {
  session: HookSession;
  route: HookRoute;
  state: HookSessionState;
  nowMs: number;
  host: string;
  installation: string;
  origin: string | null;
  workspace: string | null;
  payloadDigest: string;
}
export interface HookPlan {
  entry: HookOutboxEntry | null;
  context: HookContextPlan | null;
  state: HookSessionState;
}

const validProjectId = (projectId: string): boolean => decodePublicId('prj', projectId) !== null;

interface EventSpec { eventName: string; sourceId: string; data: Record<string, unknown>; state?: WorkLogState; ended?: boolean; child?: boolean }

const eventSpec = (session: HookSession, digest: string): EventSpec | null | 'activity' => {
  const failure = session.failure === undefined ? {} : { error: redactHookText(session.failure) };
  switch (session.event) {
    case 'SessionStart': return { eventName: 'session.started', sourceId: digest, data: defined({ source: session.source, transcriptPath: session.transcriptPath, model: session.model }) };
    case 'UserPromptSubmit': return null;
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      if (!isTaskoidTool(session.toolName)) return null;
      const failed = session.event === 'PostToolUseFailure';
      return { eventName: failed ? 'tool.failed' : 'tool.receipt', sourceId: session.toolUseId ?? digest, data: { tool: session.toolName, ...defined({ toolUseId: session.toolUseId }), ...(failed ? failure : {}) } };
    }
    case 'SubagentStart':
    case 'SubagentStop':
      if (session.agentId === undefined) return null;
      return session.event === 'SubagentStart'
        ? { eventName: 'subagent.started', sourceId: session.agentId, data: defined({ agentType: session.agentType }), state: 'active', child: true }
        : { eventName: 'subagent.stopped', sourceId: session.agentId, data: defined({ agentType: session.agentType, transcriptPath: session.transcriptPath }), state: 'ended', ended: true, child: true };
    case 'Stop': return session.stopHookActive ? null : 'activity';
    case 'StopFailure': return { eventName: 'stop.failed', sourceId: digest, data: failure, state: 'failed' };
    case 'PostModelRequest': return session.modelFailed ? { eventName: 'model.failed', sourceId: digest, data: { ...defined({ model: session.model }), ...failure }, state: 'failed' } : null;
    case 'Interrupt': return { eventName: 'session.interrupted', sourceId: session.turnId ?? digest, data: defined({ turnId: session.turnId }), state: 'interrupted' };
    case 'SessionEnd': return { eventName: 'session.ended', sourceId: digest, data: defined({ reason: session.reason }), state: 'ended', ended: true };
  }
};

const routeFields = (route: HookRoute): Record<string, unknown> => {
  if (route.kind === 'declined') return {};
  return defined({
    repoRoot: route.repoRoot ?? undefined, worktreePath: route.worktreePath ?? undefined,
    projectId: route.kind === 'project' && validProjectId(route.projectId) ? route.projectId : undefined,
  });
};

const sessionFields = (session: HookSession, nativeThreadId: string | null, host: string, nowIso: string, sequence: number): Record<string, unknown> => ({
  host, lastActivityAt: nowIso, localSequence: sequence,
  ...defined({
    nativeThreadId: nativeThreadId ?? undefined, rootSessionId: session.rootSessionId, provider: session.harness,
    cwd: session.cwd, repoRoot: session.repoRoot, modelRequested: session.model,
    t3ThreadId: session.t3ThreadId, t3EnvironmentId: session.t3EnvironmentId,
  }),
});

export const planHook = (input: HookPlanInput): HookPlan => {
  const { session, route, nowMs } = input;
  if (route.kind === 'declined') return { entry: null, context: null, state: input.state };
  const nativeThreadId = input.state.nativeThreadId === undefined ? session.nativeThreadId ?? null : input.state.nativeThreadId;
  let state: HookSessionState = { ...input.state, nativeThreadId };
  if (session.event === 'UserPromptSubmit') {
    const refs = extractTaskRefs(session.prompt ?? '');
    if (!taskRefsChanged(state.taskRefs, refs)) return { entry: null, context: null, state };
    return { entry: null, context: { kind: 'task-refs', refs }, state: { ...state, taskRefs: refs } };
  }
  const context: HookContextPlan | null = session.event === 'SessionStart' ? { kind: 'session-start', route } : null;
  const spec = eventSpec(session, input.payloadDigest);
  if (spec === null) return { entry: null, context, state };
  if (spec === 'activity') {
    if (!stopDue(state.lastStopAt, nowMs)) return { entry: null, context, state };
    state = { ...state, lastStopAt: nowMs };
  }
  const agentId = spec !== 'activity' && spec.child === true ? session.agentId ?? null : null;
  const key = hookDedupeKey({
    installation: input.installation, nativeSessionId: session.nativeSessionId, agentId, event: session.event,
    sourceId: spec === 'activity' ? `${input.payloadDigest}@${String(Math.floor(nowMs / STOP_DEBOUNCE_MS))}` : spec.sourceId,
  });
  if (state.sentKeys.includes(key)) return { entry: null, context, state };
  const sequence = Math.max(nowMs, state.lastSequence + 1);
  state = { ...state, lastSequence: sequence };
  const nowIso = new Date(nowMs).toISOString();
  const base = { ...sessionFields(session, nativeThreadId, input.host, nowIso, sequence), ...routeFields(route) };
  const upsert = spec === 'activity' ? base : {
    ...base,
    ...(session.event === 'SessionStart' && (session.source === undefined || session.source === 'startup') ? { startedAt: nowIso } : {}),
    ...(spec.child === true ? defined({ agentId: session.agentId, agentType: session.agentType }) : {}),
    ...(spec.state === undefined ? {} : { state: spec.state }),
    ...(spec.ended === true ? { endedAt: nowIso } : {}),
  };
  const workLogEvent = spec === 'activity' ? null : {
    sourceEventId: `hook:${spec.eventName}:${spec.sourceId}`.slice(0, 200), eventName: spec.eventName, occurredAt: nowIso, data: spec.data,
  };
  const entry: HookOutboxEntry = {
    version: 1, key, sequence, createdAt: nowIso, origin: input.origin, workspace: input.workspace,
    harness: session.harness, event: session.event, nativeSessionId: session.nativeSessionId, agentId,
    upsert, parent: agentId === null ? null : base, workLogEvent,
  };
  return { entry, context, state };
};

export interface HookContextStatus { workLogId: string | null; pending: number }
export const renderHookContext = (plan: HookContextPlan, status: HookContextStatus): string[] => {
  const queued = status.pending > 0 ? [`Taskoid unreachable: ${String(status.pending)} update(s) queued offline, retried by the next hook.`] : [];
  if (plan.kind === 'task-refs') {
    return formatHookContext([
      `Taskoid task reference(s) in this prompt: ${plan.refs.join(', ')}.`,
      status.workLogId === null ? 'Link them to this session with: taskoid worklog link-task <worklog> <ref>' : `Link them to this session with: taskoid worklog link-task ${status.workLogId} <ref>`,
      ...queued,
    ]);
  }
  const { route } = plan;
  const head = status.workLogId === null ? 'Taskoid WorkLog: pending.' : `Taskoid WorkLog: ${status.workLogId}.`;
  const routeLines = (() => {
    switch (route.kind) {
      case 'declined': return [];
      case 'project': return [`Project: ${route.projectId}${route.displayName === null ? '' : ` (${route.displayName})`}.`];
      case 'shared': return [
        'Shared repository: no project picked. Route candidates:',
        ...route.candidates.map((candidate) => `- ${candidate.projectId} ${candidate.label}${candidate.description === undefined ? '' : `: ${candidate.description}`}`),
        `Route with: taskoid worklog route ${status.workLogId ?? '<worklog>'} <prj_id>`,
      ];
      case 'unrouted': return [{
        invalid: `Unrouted: invalid .taskoid.json for ${route.repoRoot ?? 'this directory'}.`,
        git: `Unrouted: git could not resolve the repository for ${route.repoRoot ?? 'this directory'}.`,
        unmapped: `Unrouted: no .taskoid.json for ${route.repoRoot ?? 'this directory'}.`,
      }[route.reason]];
    }
  })();
  return formatHookContext([head, ...routeLines, ...queued]);
};
