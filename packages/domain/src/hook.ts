import { z } from 'zod';
import { err, ok, type Result } from './result.js';
import { validation, type AppError } from './errors.js';
import { decodePublicId, encodePublicId } from './public-id.js';
import { captureAntigravitySession, captureT3Thread } from './session-capture.js';
import { workLogIdentityTextSchema, workLogTextSchema, type WorkLogState } from './work-log.js';
import { safeResumeSessionIdSchema } from './work-log-open.js';
import { sha256Hex } from './sha256.js';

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
const SENT_KEYS_KEPT = 64;
const RUN_IDS_KEPT = 64;
const SOURCE_EVENT_ID_MAX = 200;

const eventKey = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/gu, '');
export const parseHookHarness = (value: string): HookHarness | null => HOOK_HARNESSES.find((harness) => harness === value.trim().toLowerCase()) ?? null;
export const parseHookEvent = (value: string): HookEvent | null => HOOK_EVENTS.find((event) => eventKey(event) === eventKey(value)) ?? null;

export const hookPayloadSchema = z.record(z.string(), z.unknown());
export const isWellFormedText = (value: string): boolean => !/\p{Cs}/u.test(value);
const wellFormedTextSchema = z.string().refine(isWellFormedText, { message: 'must be well-formed UTF-16' });
export type HookPayload = z.infer<typeof hookPayloadSchema>;
type Env = Readonly<Record<string, string | undefined>>;

export const hookIdentityText = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return workLogIdentityTextSchema.safeParse(trimmed).success && isWellFormedText(trimmed) ? trimmed : undefined;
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

export const HOOK_FAILURE_CATEGORIES = [
  'rate_limit', 'overloaded', 'authentication', 'permission', 'invalid_request', 'context_length', 'timeout', 'network', 'server_error',
  'cancelled', 'tool_error', 'unknown',
] as const;
export type HookFailureCategory = (typeof HOOK_FAILURE_CATEGORIES)[number];
export interface HookFailure { category: HookFailureCategory; code?: string; status?: number }

const FAILURE_CODES: ReadonlyMap<string, HookFailureCategory> = new Map<string, HookFailureCategory>([
  ['rate_limit_error', 'rate_limit'], ['rate_limit_exceeded', 'rate_limit'], ['rate_limited', 'rate_limit'], ['insufficient_quota', 'rate_limit'],
  ['usage_limit_reached', 'rate_limit'], ['overloaded_error', 'overloaded'], ['overloaded', 'overloaded'],
  ['authentication_error', 'authentication'], ['invalid_api_key', 'authentication'], ['unauthorized', 'authentication'],
  ['permission_error', 'permission'], ['permission_denied', 'permission'], ['forbidden', 'permission'],
  ['invalid_request_error', 'invalid_request'], ['invalid_request', 'invalid_request'], ['not_found_error', 'invalid_request'],
  ['request_too_large', 'invalid_request'], ['context_length_exceeded', 'context_length'], ['prompt_too_long', 'context_length'],
  ['max_tokens', 'context_length'], ['timeout', 'timeout'], ['timeout_error', 'timeout'], ['request_timeout', 'timeout'], ['ETIMEDOUT', 'timeout'],
  ['ECONNRESET', 'network'], ['ECONNREFUSED', 'network'], ['ENOTFOUND', 'network'], ['EAI_AGAIN', 'network'], ['network_error', 'network'],
  ['connection_error', 'network'], ['api_error', 'server_error'], ['server_error', 'server_error'], ['internal_server_error', 'server_error'],
  ['aborted', 'cancelled'], ['cancelled', 'cancelled'], ['canceled', 'cancelled'], ['interrupted', 'cancelled'],
]);
const SESSION_SOURCES: ReadonlySet<string> = new Set(['startup', 'resume', 'clear', 'compact', 'fork']);
const END_REASONS: ReadonlySet<string> = new Set(['clear', 'logout', 'prompt_input_exit', 'resume', 'exit', 'bypass_permissions_disabled', 'other']);
const FAILED_STATUSES: ReadonlySet<string> = new Set(['failed', 'failure', 'error', 'errored']);

export interface HookSession {
  harness: HookHarness;
  event: HookEvent;
  nativeSessionId: string;
  nativeThreadId?: string | undefined;
  rootSessionId?: string | undefined;
  forkedFromThreadId?: string | undefined;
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
  runId?: string | undefined;
  model?: string | undefined;
  stopHookActive: boolean;
  t3ThreadId?: string | undefined;
  t3EnvironmentId?: string | undefined;
  prompt?: string | undefined;
  failure?: HookFailure | undefined;
  reason?: string | undefined;
  modelFailed: boolean;
}

const defined = (value: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined));

const nestedError = (payload: HookPayload): HookPayload => {
  const nested = hookPayloadSchema.safeParse(payload['error']);
  return nested.success ? nested.data : {};
};

const failureCode = (payload: HookPayload): string | undefined => {
  const nested = nestedError(payload);
  return [payload['error_type'], payload['errorType'], payload['code'], payload['error_code'], payload['errorCode'], payload['error'], nested['type'], nested['code']]
    .find((value): value is string => typeof value === 'string' && FAILURE_CODES.has(value));
};

const failureStatus = (payload: HookPayload): number | undefined => {
  const nested = nestedError(payload);
  return [payload['status'], payload['status_code'], payload['statusCode'], payload['http_status'], nested['status'], nested['status_code']]
    .find((value): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599);
};

const statusCategory = (status: number): HookFailureCategory | undefined => {
  if (status === 401) return 'authentication';
  if (status === 403) return 'permission';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status === 529) return 'overloaded';
  if (status >= 500) return 'server_error';
  return status >= 400 ? 'invalid_request' : undefined;
};

const hookFailure = (payload: HookPayload, fallback: HookFailureCategory): HookFailure => {
  const code = failureCode(payload);
  const status = failureStatus(payload);
  const category = (code === undefined ? undefined : FAILURE_CODES.get(code)) ?? (status === undefined ? undefined : statusCategory(status)) ?? fallback;
  return { category, ...(code === undefined ? {} : { code }), ...(status === undefined ? {} : { status }) };
};

const modelRequestFailed = (payload: HookPayload): boolean => {
  if (payload['success'] === false || payload['ok'] === false) return true;
  const status = payload['status'];
  if (typeof status === 'string' && FAILED_STATUSES.has(status.trim().toLowerCase())) return true;
  const httpStatus = failureStatus(payload);
  if (httpStatus !== undefined && httpStatus >= 400) return true;
  return payload['error'] !== undefined && payload['error'] !== null && payload['error'] !== false;
};

const allowed = (allowList: ReadonlySet<string>, value: string | undefined, otherwise: string | undefined): string | undefined =>
  value === undefined ? undefined : allowList.has(value) ? value : otherwise;

export const normalizeHook = (harness: HookHarness, event: HookEvent, payload: HookPayload, env: Env): Result<HookSession, AppError> => {
  const t3Thread = captureT3Thread(env);
  const t3 = t3Thread.ok && t3Thread.value !== null ? t3Thread.value : {};
  let nativeSessionId: string | undefined;
  let cwd = pick(payload, pathText, 'cwd');
  let repoRoot: string | undefined;
  if (harness === 'antigravity') {
    const captured = captureAntigravitySession(payload, env);
    if (!captured.ok) return captured;
    nativeSessionId = captured.value.nativeSessionId;
    cwd = captured.value.cwd ?? cwd;
    repoRoot = captured.value.repoRoot;
  }
  const codex = harness === 'codex';
  const nestedThread = codex ? hookPayloadSchema.safeParse(payload['thread']) : null;
  const thread = nestedThread?.success === true ? nestedThread.data : {};
  if (harness !== 'antigravity') {
    nativeSessionId = pick(payload, hookIdentityText, 'session_id', 'sessionId') ?? (codex ? pick(thread, hookIdentityText, 'sessionId', 'session_id', 'id') : undefined);
  }
  if (nativeSessionId === undefined) return err(validation(`The ${harness} hook payload has no session id`));
  const stopHookActive = payload['stop_hook_active'] === true || payload['stopHookActive'] === true;
  const modelFailed = event === 'PostModelRequest' && modelRequestFailed(payload);
  const failing = event === 'PostToolUseFailure' || event === 'StopFailure' || modelFailed;
  return ok({
    harness, event, nativeSessionId, stopHookActive, modelFailed,
    nativeThreadId: codex ? pick(payload, hookIdentityText, 'thread_id', 'threadId') ?? pick(thread, hookIdentityText, 'id') : undefined,
    rootSessionId: pick(payload, hookIdentityText, 'root_session_id', 'rootSessionId')
      ?? (codex ? pick(payload, hookIdentityText, 'parent_session_id', 'parentSessionId') ?? pick(thread, hookIdentityText, 'sessionId', 'session_id') : undefined),
    forkedFromThreadId: codex
      ? pick(payload, hookIdentityText, 'forked_from_id', 'forkedFromId', 'forked_from_thread_id', 'forkedFromThreadId', 'parent_thread_id', 'parentThreadId')
        ?? pick(thread, hookIdentityText, 'forkedFromId', 'forked_from_id')
      : undefined,
    agentId: pick(payload, hookIdentityText, 'agent_id', 'agentId'),
    agentType: pick(payload, hookIdentityText, 'agent_type', 'agentType'),
    cwd, repoRoot: repoRoot ?? pick(payload, pathText, 'workspaceRoot', 'workspace_root'),
    transcriptPath: pick(payload, pathText, 'transcript_path', 'transcriptPath'),
    source: allowed(SESSION_SOURCES, pick(payload, hookIdentityText, 'source'), undefined),
    promptId: pick(payload, hookIdentityText, 'prompt_id', 'promptId'),
    toolUseId: pick(payload, hookIdentityText, 'tool_use_id', 'toolUseId'),
    toolName: pick(payload, hookIdentityText, 'tool_name', 'toolName'),
    turnId: pick(payload, hookIdentityText, 'turn_id', 'turnId'),
    runId: event === 'SessionStart' ? pick(payload, hookIdentityText, 'event_id', 'eventId', 'run_id', 'runId', 'invocation_id', 'invocationId') : undefined,
    model: pick(payload, hookIdentityText, 'model'),
    prompt: event === 'UserPromptSubmit' ? rawText(payload, 'prompt', 'user_prompt', 'userPrompt') : undefined,
    failure: failing ? hookFailure(payload, event === 'PostToolUseFailure' ? 'tool_error' : 'unknown') : undefined,
    reason: event === 'SessionEnd' ? allowed(END_REASONS, pick(payload, hookIdentityText, 'reason'), 'other') : undefined,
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

export const isTaskoidTool = (toolName: string | undefined): boolean =>
  toolName !== undefined && /^mcp__(?:plugin_taskoid_)?taskoid__[a-z0-9_-]+$/iu.test(toolName);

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

export interface HookDedupeParts {
  destination: string;
  installationId: string;
  harness: HookHarness;
  nativeSessionId: string;
  threadId: string | null;
  agentId: string | null;
  event: HookEvent;
  sourceKind: 'run' | 'digest' | 'tool' | 'agent' | 'turn' | 'stop';
  sourceId: string;
  epoch: number;
}
export const HOOK_DEDUPE_KEY_MAX = 4096;
export const hookDedupeKey = (parts: HookDedupeParts): string => {
  const raw = [
    parts.destination, parts.installationId, parts.harness, parts.nativeSessionId, parts.threadId ?? '', parts.agentId ?? '', parts.event,
    parts.sourceKind, parts.sourceId, String(parts.epoch),
  ].map(encodeURIComponent).join('|');
  return raw.length <= HOOK_DEDUPE_KEY_MAX ? raw : `h:${sha256Hex(raw)}`;
};
export type HookLegacyDedupeParts = Omit<HookDedupeParts, 'sourceKind'>;
export const legacyHookDedupeKey = (parts: HookLegacyDedupeParts): string =>
  [
    parts.destination, parts.installationId, parts.harness, parts.nativeSessionId, parts.threadId ?? '', parts.agentId ?? '', parts.event,
    parts.epoch === 0 ? parts.sourceId : `${parts.sourceId}@${String(parts.epoch)}`,
  ].map(encodeURIComponent).join('|');
type HookLogIdentity = Pick<HookDedupeParts, 'destination' | 'installationId' | 'harness' | 'nativeSessionId' | 'threadId' | 'agentId'>;
const keyEpochSuffix = encodeURIComponent('@');
const LEGACY_DIGEST_EVENTS: ReadonlySet<string> = new Set(['SessionStart', 'SessionEnd', 'StopFailure', 'PostModelRequest']);
const legacySourceInEpoch = (event: string, source: string, epoch: number, agentId: string | null): boolean => {
  if (LEGACY_DIGEST_EVENTS.has(event)) {
    if (epoch === 0) return source.length > 0 && !source.includes(keyEpochSuffix);
    const suffix = `${keyEpochSuffix}${String(epoch)}`;
    return source.length > suffix.length && source.endsWith(suffix) && !source.slice(0, -suffix.length).includes(keyEpochSuffix);
  }
  if ((event === 'SubagentStart' || event === 'SubagentStop') && agentId !== null) {
    return source === encodeURIComponent(epoch === 0 ? agentId : `${agentId}@${String(epoch)}`);
  }
  return false;
};
const keyMatchesEpoch = (key: string, prefix: string, epoch: number, agentId: string | null, onlyEvent?: HookEvent): boolean => {
  if (!key.startsWith(prefix)) return false;
  const rest = key.slice(prefix.length).split('|');
  if (onlyEvent !== undefined && rest[0] !== onlyEvent) return false;
  if (rest.length === 4) return rest[3] === String(epoch);
  if (rest.length === 2) return legacySourceInEpoch(rest[0] ?? '', rest[1] ?? '', epoch, agentId);
  return false;
};
const logKeyPrefix = (identity: HookLogIdentity): string => `${[
  identity.destination, identity.installationId, identity.harness, identity.nativeSessionId, identity.threadId ?? '', identity.agentId ?? '',
].map(encodeURIComponent).join('|')}|`;
const hasEpochKey = (keys: readonly string[], identity: HookLogIdentity, epoch: number): boolean => {
  const prefix = logKeyPrefix(identity);
  return keys.some((key) => keyMatchesEpoch(key, prefix, epoch, identity.agentId));
};
const hasEndedEpochKey = (keys: readonly string[], identity: HookLogIdentity, epoch: number): boolean => {
  const prefix = logKeyPrefix(identity);
  const onlyEvent = identity.agentId === null ? 'SessionEnd' : 'SubagentStop';
  return keys.some((key) => keyMatchesEpoch(key, prefix, epoch, identity.agentId, onlyEvent));
};

type HookLocation = { repoRoot: string | null; worktreePath: string | null };
export type HookUnroutedReason = 'unmapped' | 'invalid' | 'git' | 'retargeted';
export type HookRoute =
  | { kind: 'declined' }
  | HookLocation & { kind: 'project'; projectId: string; displayName: string | null }
  | HookLocation & { kind: 'shared'; candidates: readonly { projectId: string; label: string; description?: string | undefined }[] }
  | HookLocation & { kind: 'unrouted'; reason: HookUnroutedReason };

const canonicalProjectId = (projectId: string): boolean => {
  const uuid = decodePublicId('prj', projectId);
  return uuid !== null && encodePublicId('prj', uuid) === projectId;
};
export const checkedHookRoute = (route: HookRoute): HookRoute => {
  if (route.kind === 'project' && !canonicalProjectId(route.projectId)) return { kind: 'unrouted', reason: 'invalid', repoRoot: route.repoRoot, worktreePath: route.worktreePath };
  if (route.kind === 'shared' && !route.candidates.every((candidate) => canonicalProjectId(candidate.projectId))) {
    return { kind: 'unrouted', reason: 'invalid', repoRoot: route.repoRoot, worktreePath: route.worktreePath };
  }
  return route;
};

const LOGS_KEPT = 256;
const hookLogStateSchema = z.object({
  workLogId: z.string().optional(), workLogSequence: z.number().int().positive().optional(),
  lastStopAt: z.number().int().optional(), epoch: z.number().int().nonnegative(), closed: z.boolean().optional(),
  outcome: z.enum(['failed', 'interrupted']).optional(), rootSessionId: z.string().optional(), forkedFromThreadId: z.string().optional(),
  seenRunIds: z.array(z.string()).optional(),
});
export type HookLogState = z.infer<typeof hookLogStateSchema>;
export const hookSessionStateSchema = z.object({
  version: z.literal(2),
  threadId: z.string().nullable(),
  lastSequence: z.number().int().nonnegative(),
  taskRefs: z.array(z.string()),
  sentKeys: z.array(z.string()),
  logs: z.record(z.string(), hookLogStateSchema),
});
export type HookSessionState = z.infer<typeof hookSessionStateSchema>;
export const emptyHookSessionState = (): HookSessionState => ({ version: 2, threadId: null, lastSequence: 0, taskRefs: [], sentKeys: [], logs: {} });
export const hookLogKey = (threadId: string | null, agentId: string | null): string => [threadId ?? '', agentId ?? ''].map(encodeURIComponent).join('|');
export const hookLogState = (state: HookSessionState, logKey: string): HookLogState => state.logs[logKey] ?? { epoch: 0 };
type HookLogPatch = { [K in keyof HookLogState]?: HookLogState[K] | undefined };
export const withHookLogState = (state: HookSessionState, logKey: string, patch: HookLogPatch): HookSessionState => {
  const others = Object.entries(state.logs).filter(([key]) => key !== logKey).slice(-(LOGS_KEPT - 1));
  const log = hookLogStateSchema.parse(defined({ ...hookLogState(state, logKey), ...patch }));
  return { ...state, logs: Object.fromEntries([...others, [logKey, log]]) };
};
export const rememberSentKey = (state: HookSessionState, key: string): HookSessionState =>
  ({ ...state, sentKeys: [...state.sentKeys.filter((known) => known !== key), key].slice(-SENT_KEYS_KEPT) });

const outboxEventSchema = z.object({
  sourceEventId: z.string().min(1).max(200), eventName: z.string().min(1).max(64),
  occurredAt: z.iso.datetime({ offset: true }), data: z.record(z.string(), z.unknown()),
});
export const hookOutboxEntrySchema = z.object({
  version: z.literal(2),
  key: z.string().min(1).max(HOOK_DEDUPE_KEY_MAX),
  sequence: z.number().int().positive(),
  createdAt: z.iso.datetime({ offset: true }),
  origin: wellFormedTextSchema.min(1),
  workspace: wellFormedTextSchema.nullable(),
  harness: z.enum(HOOK_HARNESSES),
  event: z.enum(HOOK_EVENTS),
  nativeSessionId: wellFormedTextSchema.min(1),
  threadId: wellFormedTextSchema.nullable(),
  agentId: wellFormedTextSchema.nullable(),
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
  installationId: string;
  origin: string;
  workspace: string | null;
  payloadDigest: string;
  pendingKeys?: () => readonly string[];
}
export interface HookPlan {
  entry: HookOutboxEntry | null;
  aliases?: readonly string[];
  context: HookContextPlan | null;
  state: HookSessionState;
}

interface EventSpec {
  eventName: string; sourceKind: Exclude<HookDedupeParts['sourceKind'], 'stop'>; sourceId: string; data: Record<string, unknown>;
  state?: WorkLogState; ended?: boolean; reopened?: boolean;
}

const hookSourceEventId = (spec: EventSpec, epoch: number): string => {
  const prefix = `hook:${spec.eventName}:e${String(epoch)}:${spec.sourceKind}:`;
  const full = `${prefix}${encodeURIComponent(spec.sourceId)}`;
  return full.length <= SOURCE_EVENT_ID_MAX ? full : `${prefix}h:${sha256Hex(full)}`;
};

const eventSpec = (session: HookSession, digest: string): EventSpec | null | 'activity' => {
  const failure = session.failure === undefined ? {} : { error: session.failure };
  switch (session.event) {
    case 'SessionStart': return {
      eventName: 'session.started', sourceKind: session.runId === undefined ? 'digest' : 'run', sourceId: session.runId ?? digest, data: defined({ source: session.source, transcriptPath: session.transcriptPath, model: session.model }),
      state: 'active', reopened: true,
    };
    case 'UserPromptSubmit': return null;
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      if (!isTaskoidTool(session.toolName)) return null;
      const failed = session.event === 'PostToolUseFailure';
      return {
        eventName: failed ? 'tool.failed' : 'tool.receipt', sourceKind: session.toolUseId === undefined ? 'digest' : 'tool', sourceId: session.toolUseId ?? digest,
        data: { tool: session.toolName, ...defined({ toolUseId: session.toolUseId }), ...(failed ? failure : {}) },
      };
    }
    case 'SubagentStart':
    case 'SubagentStop':
      if (session.agentId === undefined) return null;
      return session.event === 'SubagentStart'
        ? { eventName: 'subagent.started', sourceKind: 'agent', sourceId: session.agentId, data: defined({ agentType: session.agentType }), state: 'active' }
        : { eventName: 'subagent.stopped', sourceKind: 'agent', sourceId: session.agentId, data: defined({ agentType: session.agentType, transcriptPath: session.transcriptPath }), state: 'ended', ended: true };
    case 'Stop': return session.stopHookActive ? null : 'activity';
    case 'StopFailure': return { eventName: 'stop.failed', sourceKind: 'digest', sourceId: digest, data: failure, state: 'failed' };
    case 'PostModelRequest': return session.modelFailed ? { eventName: 'model.failed', sourceKind: 'digest', sourceId: digest, data: { ...defined({ model: session.model }), ...failure }, state: 'failed' } : null;
    case 'Interrupt': return {
      eventName: 'session.interrupted', sourceKind: session.turnId === undefined ? 'digest' : 'turn', sourceId: session.turnId ?? digest, data: defined({ turnId: session.turnId }), state: 'interrupted',
    };
    case 'SessionEnd': return { eventName: 'session.ended', sourceKind: 'digest', sourceId: digest, data: defined({ reason: session.reason }), state: 'ended', ended: true };
  }
};

const clearsOutcome = (spec: EventSpec): boolean => spec.reopened === true || spec.eventName === 'tool.receipt';

const routeFields = (route: HookRoute): Record<string, unknown> => {
  if (route.kind === 'declined') return {};
  return defined({ repoRoot: route.repoRoot ?? undefined, worktreePath: route.worktreePath ?? undefined, projectId: route.kind === 'project' ? route.projectId : undefined });
};

const resumeFor = (session: HookSession, threadId: string | null): { executable: string; args: string[] } | undefined => {
  if (session.harness === 'antigravity') return undefined;
  const id = session.harness === 'codex' ? threadId ?? session.nativeSessionId : session.nativeSessionId;
  if (!safeResumeSessionIdSchema.safeParse(id).success) return undefined;
  return session.harness === 'codex' ? { executable: 'codex', args: ['exec', 'resume', id] } : { executable: 'claude', args: ['--resume', id] };
};

interface Lineage { rootSessionId?: string | undefined; forkedFromThreadId?: string | undefined }

const lineageOf = (session: HookSession, state: HookSessionState, threadId: string | null): Lineage => {
  const known = hookLogState(state, hookLogKey(threadId, null));
  const forkedFromThreadId = session.forkedFromThreadId ?? known.forkedFromThreadId;
  const codex = session.harness === 'codex';
  const foreignThread = codex && threadId !== null && threadId !== session.nativeSessionId;
  const rootSessionId = session.rootSessionId ?? known.rootSessionId
    ?? (forkedFromThreadId === undefined ? undefined : state.logs[hookLogKey(forkedFromThreadId, null)]?.rootSessionId)
    ?? (foreignThread ? session.nativeSessionId : forkedFromThreadId)
    ?? (codex && session.event === 'SessionStart' && (session.source === undefined || session.source === 'startup') ? session.nativeSessionId : undefined);
  return { rootSessionId, forkedFromThreadId };
};

const sessionFields = (input: HookPlanInput, threadId: string | null, lineage: Lineage, nowIso: string): Record<string, unknown> => ({
  host: input.host, installationId: input.installationId, lastActivityAt: nowIso,
  ...defined({
    nativeThreadId: threadId ?? undefined, rootSessionId: lineage.rootSessionId, forkedFromThreadId: lineage.forkedFromThreadId,
    resume: resumeFor(input.session, threadId), provider: input.session.harness,
    cwd: input.session.cwd, repoRoot: input.session.repoRoot, modelRequested: input.session.model,
    t3ThreadId: input.session.t3ThreadId, t3EnvironmentId: input.session.t3EnvironmentId,
  }),
  ...routeFields(input.route),
});

export const planHook = (input: HookPlanInput): HookPlan => {
  const { session, nowMs } = input;
  const route = checkedHookRoute(input.route);
  if (route.kind === 'declined') return { entry: null, context: null, state: input.state };
  const threadId = session.nativeThreadId ?? input.state.threadId;
  const foreignThread = session.nativeThreadId !== undefined && session.nativeThreadId !== session.nativeSessionId;
  const forked = session.source === 'fork' || session.forkedFromThreadId !== undefined;
  const keepThread = (foreignThread || forked) && input.state.threadId !== null;
  let state: HookSessionState = { ...input.state, threadId: keepThread ? input.state.threadId : threadId };
  const lineage = lineageOf(session, state, threadId);
  const threadLogKey = hookLogKey(threadId, null);
  const threadLog = hookLogState(state, threadLogKey);
  if ((lineage.rootSessionId !== undefined && threadLog.rootSessionId !== lineage.rootSessionId)
    || (lineage.forkedFromThreadId !== undefined && threadLog.forkedFromThreadId !== lineage.forkedFromThreadId)) {
    state = withHookLogState(state, threadLogKey, lineage);
  }
  if (session.event === 'UserPromptSubmit') {
    const refs = extractTaskRefs(session.prompt ?? '');
    if (!taskRefsChanged(state.taskRefs, refs)) return { entry: null, context: null, state };
    return { entry: null, context: { kind: 'task-refs', refs }, state: { ...state, taskRefs: refs } };
  }
  const context: HookContextPlan | null = session.event === 'SessionStart' ? { kind: 'session-start', route } : null;
  const spec = eventSpec(session, input.payloadDigest);
  if (spec === null) return { entry: null, context, state };
  const agentId = session.agentId ?? null;
  const logKey = hookLogKey(threadId, agentId);
  const log = hookLogState(state, logKey);
  const recovering = spec === 'activity' && log.outcome !== undefined;
  if (spec === 'activity' && !recovering && !stopDue(log.lastStopAt, nowMs)) return { entry: null, context, state };
  const runId = session.event === 'SessionStart' ? session.runId : undefined;
  if (runId !== undefined && log.seenRunIds?.includes(runId) === true) return { entry: null, context, state: input.state };
  const identity = {
    destination: `${input.origin}|${input.workspace ?? ''}`, installationId: input.installationId, harness: session.harness,
    nativeSessionId: session.nativeSessionId, threadId, agentId, event: session.event,
  };
  const pending = input.pendingKeys?.() ?? [];
  const migratedClosed = log.closed === undefined && log.epoch > 0
    && (hasEndedEpochKey(state.sentKeys, identity, log.epoch - 1) || hasEndedEpochKey(pending, identity, log.epoch - 1))
    && !hasEpochKey(state.sentKeys, identity, log.epoch) && !hasEpochKey(pending, identity, log.epoch);
  const effectiveEpoch = migratedClosed ? log.epoch - 1 : log.epoch;
  const isClosed = log.closed === true || migratedClosed;
  const reopening = spec !== 'activity' && spec.reopened === true && isClosed;
  if (reopening) {
    const continuation = session.source === 'resume' || session.source === 'clear' || session.source === 'compact';
    if (!continuation) return { entry: null, context, state: input.state };
  }
  const epoch = reopening ? effectiveEpoch + 1 : effectiveEpoch;
  const sequence = Math.max(nowMs, state.lastSequence + 1);
  const key = hookDedupeKey({
    ...identity, epoch,
    ...(spec === 'activity' ? { sourceKind: 'stop', sourceId: String(sequence) } : { sourceKind: spec.sourceKind, sourceId: spec.sourceId }),
  });
  const aliases = spec === 'activity' || reopening
    ? []
    : [legacyHookDedupeKey({ ...identity, epoch, sourceId: session.event === 'SessionStart' ? input.payloadDigest : spec.sourceId })];
  if ([key, ...aliases].some((known) => state.sentKeys.includes(known) || pending.includes(known))) return { entry: null, context, state: input.state };
  const closedPatch: { closed?: boolean } = spec !== 'activity' && spec.ended === true ? { closed: true }
    : spec !== 'activity' && spec.reopened === true ? { closed: false }
      : migratedClosed ? { closed: true }
        : log.closed === undefined && log.epoch > 0 ? { closed: false }
          : {};
  state = withHookLogState({ ...state, lastSequence: sequence }, logKey, spec === 'activity'
    ? { epoch, ...closedPatch, lastStopAt: nowMs, outcome: undefined }
    : {
      epoch, ...closedPatch,
      ...(spec.state === 'failed' || spec.state === 'interrupted' ? { outcome: spec.state } : clearsOutcome(spec) ? { outcome: undefined } : {}),
      ...(runId === undefined ? {} : { seenRunIds: [...(log.seenRunIds ?? []), runId].slice(-RUN_IDS_KEPT) }),
    });
  const nowIso = new Date(nowMs).toISOString();
  const base = sessionFields({ ...input, route }, threadId, lineage, nowIso);
  const workState = spec === 'activity' ? undefined : spec.ended === true ? log.outcome ?? spec.state : spec.state;
  const upsert = spec === 'activity' ? { ...base, localSequence: sequence, ...(recovering ? { state: 'active' } : {}) } : {
    ...base, localSequence: sequence,
    ...(session.event === 'SessionStart' && (session.source === undefined || session.source === 'startup') ? { startedAt: nowIso } : {}),
    ...(workState === undefined ? {} : { state: workState }),
    ...(spec.ended === true ? { endedAt: nowIso } : spec.reopened === true ? { endedAt: null } : {}),
  };
  const workLogEvent = spec === 'activity' ? null : {
    sourceEventId: hookSourceEventId(spec, epoch), eventName: spec.eventName, occurredAt: nowIso, data: spec.data,
  };
  const entry: HookOutboxEntry = {
    version: 2, key, sequence, createdAt: nowIso, origin: input.origin, workspace: input.workspace,
    harness: session.harness, event: session.event, nativeSessionId: session.nativeSessionId, threadId, agentId,
    upsert: agentId === null ? upsert : { ...upsert, ...defined({ agentId, agentType: session.agentType }) },
    parent: agentId === null ? null : base, workLogEvent,
  };
  return { entry, aliases, context, state };
};

export interface HookContextStatus { workLogId: string | null; pending: number }
const routeCandidateLines = (route: Extract<HookRoute, { kind: 'shared' }>, room: number): string[] => {
  const line = (candidate: (typeof route.candidates)[number]) => `- ${candidate.projectId} ${candidate.label}${candidate.description === undefined ? '' : `: ${candidate.description}`}`;
  if (route.candidates.length <= room) return route.candidates.map(line);
  const shown = route.candidates.slice(0, Math.max(0, room - 1));
  return [...shown.map(line), `… ${String(route.candidates.length - shown.length)} more candidate(s) in .taskoid.json`];
};
const UNROUTED_LINES: Readonly<Record<Exclude<HookUnroutedReason, 'git'>, (root: string) => string>> = {
  invalid: (root) => `Unrouted: invalid .taskoid.json for ${root}.`,
  unmapped: (root) => `Unrouted: no .taskoid.json for ${root}.`,
  retargeted: (root) => `Unrouted: the origin or workspace override differs from .taskoid.json for ${root}.`,
};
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
  if (route.kind === 'unrouted' && route.reason === 'git') {
    return formatHookContext([`Taskoid: nothing recorded, git could not resolve the repository for ${route.repoRoot ?? 'this directory'}.`, ...queued]);
  }
  const head = status.workLogId === null ? 'Taskoid WorkLog: pending.' : `Taskoid WorkLog: ${status.workLogId}.`;
  const routeLines = (() => {
    switch (route.kind) {
      case 'declined': return [];
      case 'project': return [`Project: ${route.projectId}${route.displayName === null ? '' : ` (${route.displayName})`}.`];
      case 'shared': return [
        'Shared repository: no project picked. Route candidates:',
        ...routeCandidateLines(route, HOOK_CONTEXT_MAX_LINES - 3 - queued.length),
        `Route with: taskoid worklog route ${status.workLogId ?? '<worklog>'} <prj_id>`,
      ];
      case 'unrouted': return [UNROUTED_LINES[route.reason === 'git' ? 'unmapped' : route.reason](route.repoRoot ?? 'this directory')];
    }
  })();
  return formatHookContext([head, ...routeLines, ...queued]);
};
