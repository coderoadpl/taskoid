import { createApiClient, type ApiClient } from '@taskoid/client';
import { TENANT_HEADER, workLogEventInputSchema, workLogUpsertInputSchema, type WorkLogWire } from '@taskoid/contract';
import {
  canonicalSlugSchema, hookOutput, hookPayloadDigest, hookPayloadSchema, normalizeHook, parseHookEvent, parseHookHarness, planHook,
  rememberSentKey, renderHookContext, type AppError, type ErrorCode, type HookOutput, type HookRoute,
} from '@taskoid/domain';
import type { Readable } from 'node:stream';

import { z } from 'zod';

import { apiOrigin, DEFAULT_DEV_API_URL, resolveCliConfig, type CliConfig } from './config.js';
import { hostHeaders } from './host-label.js';
import { openHookOutbox, type HookOutbox, type QueuedEntry } from './hook-outbox.js';
import { isDirectory, resolveRepoConfig, type RepoResolution } from './repo-config.js';

export const HOOK_DEFAULT_BUDGET_MS = 1200;
const HOOK_GIT_TIMEOUT_MS = 500;
const HOOK_STDIN_TIMEOUT_MS = 400;

type Env = Readonly<Record<string, string | undefined>>;

export interface HookDeps {
  env: Env;
  cwd: string;
  hostname: string;
  now: () => number;
  loadConfig: () => CliConfig;
  readStdin: (timeoutMs: number) => Promise<string>;
  fetchImpl?: typeof fetch;
}

export interface HookRequest {
  harness: string;
  event: string;
  outboxDir: string;
  budgetMs: number;
  origin?: string | undefined;
  workspace?: string | undefined;
}

export interface HookRunResult {
  action: 'ignored' | 'declined' | 'recorded';
  queued: boolean;
  flushed: number;
  dropped: number;
  pending: number;
  output: HookOutput | null;
}

const PERMANENT_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'validation', 'not_found', 'workspace_not_found', 'conflict', 'precondition_failed', 'payload_too_large',
  'idempotency_key_reused', 'sensitive_content_rejected', 'proposal_required',
]);
const isPermanent = (error: AppError): boolean => PERMANENT_ERRORS.has(error.code);

const emptyConfig = (): CliConfig => ({ version: 2, currentOrigin: DEFAULT_DEV_API_URL, profiles: {} });
const originSchema = z.url().transform((url) => apiOrigin(url));
const parsedOrigin = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined || value.trim() === '') return undefined;
  const parsed = originSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : undefined;
};
const parsedWorkspace = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) return undefined;
  const parsed = canonicalSlugSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : undefined;
};

const ATTRIBUTION_HOST = /[^A-Za-z0-9._-]/gu;
const ATTRIBUTION_SESSION = /[^A-Za-z0-9._:/@+-]/gu;
const attributionText = (value: string, invalid: RegExp): string => {
  const cleaned = value.replace(invalid, '-').replace(/^[^A-Za-z0-9]+/u, '').slice(0, 255);
  return cleaned === '' ? 'unknown' : cleaned;
};

const resolveRoute = (directory: string, gitTimeoutMs: number): { route: HookRoute; resolution: RepoResolution | null } => {
  let resolution: RepoResolution;
  try {
    if (!isDirectory(directory)) return { route: { kind: 'unrouted', reason: 'unmapped', repoRoot: null, worktreePath: null }, resolution: null };
    resolution = resolveRepoConfig(directory, gitTimeoutMs);
  } catch {
    return { route: { kind: 'unrouted', reason: 'unmapped', repoRoot: null, worktreePath: null }, resolution: null };
  }
  const repoRoot = resolution.mainRepoRoot ?? resolution.repoRoot;
  const worktreePath = resolution.linkedWorktree ? resolution.repoRoot : null;
  switch (resolution.status) {
    case 'declined': return { route: { kind: 'declined' }, resolution };
    case 'project': return { route: { kind: 'project', projectId: resolution.projectId, displayName: resolution.displayName, repoRoot, worktreePath }, resolution };
    case 'shared': return { route: { kind: 'shared', candidates: resolution.candidates, repoRoot, worktreePath }, resolution };
    case 'unmapped': return { route: { kind: 'unrouted', reason: 'unmapped', repoRoot: repoRoot ?? resolution.cwd, worktreePath }, resolution };
    case 'invalid': return { route: { kind: 'unrouted', reason: resolution.reason === 'git' ? 'git' : 'invalid', repoRoot: repoRoot ?? resolution.cwd, worktreePath }, resolution };
  }
};

const parsePayload = (text: string): Record<string, unknown> => {
  try {
    const parsed = hookPayloadSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
};

const writtenWorkLog = (value: { workLog: WorkLogWire } | { dryRun: true; result: { workLog: WorkLogWire } }): WorkLogWire =>
  'workLog' in value ? value.workLog : value.result.workLog;

type SendOutcome = 'sent' | 'dropped' | 'retry';

interface FlushContext {
  outbox: HookOutbox;
  clientFor: (entry: QueuedEntry) => ApiClient;
  deadline: number;
  now: () => number;
}

const sendEntry = async (queued: QueuedEntry, context: FlushContext, signal: AbortSignal): Promise<SendOutcome> => {
  const { entry, id } = queued;
  const api = context.clientFor(queued);
  const upsert = workLogUpsertInputSchema.safeParse(entry.upsert);
  if (!upsert.success) return 'dropped';
  const state = context.outbox.readState(entry.harness, entry.nativeSessionId);
  let parentWorkLogId = entry.agentId === null ? undefined : state.workLogId;
  if (entry.agentId !== null && parentWorkLogId === undefined && entry.parent !== null) {
    const parentInput = workLogUpsertInputSchema.safeParse(entry.parent);
    if (parentInput.success) {
      const parent = await api.upsertWorkLog(entry.harness, entry.nativeSessionId, parentInput.data, { idempotencyKey: `${id}:parent`, signal });
      if (parent.ok) {
        parentWorkLogId = writtenWorkLog(parent.value).id;
        context.outbox.writeState(entry.harness, entry.nativeSessionId, { ...context.outbox.readState(entry.harness, entry.nativeSessionId), workLogId: parentWorkLogId });
      } else if (!isPermanent(parent.error)) {
        return 'retry';
      }
    }
  }
  const input = parentWorkLogId === undefined || entry.agentId === null ? upsert.data : { ...upsert.data, parentWorkLogId };
  const saved = await api.upsertWorkLog(entry.harness, entry.nativeSessionId, input, {
    idempotencyKey: `${id}:upsert${input === upsert.data ? '' : ':child'}`, signal,
  });
  if (!saved.ok) return isPermanent(saved.error) ? 'dropped' : 'retry';
  const workLog = writtenWorkLog(saved.value);
  if (entry.agentId === null) {
    context.outbox.writeState(entry.harness, entry.nativeSessionId, { ...context.outbox.readState(entry.harness, entry.nativeSessionId), workLogId: workLog.id });
  }
  if (entry.workLogEvent !== null) {
    const event = workLogEventInputSchema.safeParse({ ...entry.workLogEvent, localSequence: entry.sequence });
    if (!event.success) return 'dropped';
    const recorded = await api.addWorkLogEvent(workLog.id, event.data, { idempotencyKey: `${id}:event`, signal });
    if (!recorded.ok) return isPermanent(recorded.error) ? 'dropped' : 'retry';
  }
  return 'sent';
};

const flushHookOutbox = async (context: FlushContext): Promise<{ flushed: number; dropped: number }> => {
  let flushed = 0;
  let dropped = 0;
  for (const queued of context.outbox.list()) {
    const remaining = context.deadline - context.now();
    if (remaining <= 0) break;
    let outcome: SendOutcome;
    try {
      outcome = await sendEntry(queued, context, AbortSignal.timeout(remaining));
    } catch {
      outcome = 'retry';
    }
    if (outcome === 'retry') break;
    context.outbox.remove(queued.id);
    if (outcome === 'dropped') {
      dropped += 1;
      continue;
    }
    flushed += 1;
    const { harness, nativeSessionId, key } = queued.entry;
    context.outbox.writeState(harness, nativeSessionId, rememberSentKey(context.outbox.readState(harness, nativeSessionId), key));
  }
  return { flushed, dropped };
};

const STDIN_MAX_BYTES = 1024 * 1024;

export const readProcessStdin = (timeoutMs: number, stdin: Readable & { isTTY?: boolean } = process.stdin): Promise<string> => {
  if (timeoutMs <= 0 || stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const finish = () => {
      clearTimeout(timer);
      stdin.off('data', onData);
      stdin.off('end', finish);
      stdin.off('error', finish);
      stdin.pause();
      stdin.destroy();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const onData = (chunk: unknown) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += buffer.length;
      if (size > STDIN_MAX_BYTES) {
        chunks.length = 0;
        finish();
        return;
      }
      chunks.push(buffer);
    };
    const timer = setTimeout(finish, timeoutMs);
    stdin.on('data', onData);
    stdin.once('end', finish);
    stdin.once('error', finish);
  });
};

const ignored = (): HookRunResult => ({ action: 'ignored', queued: false, flushed: 0, dropped: 0, pending: 0, output: null });

export const runHook = async (request: HookRequest, deps: HookDeps): Promise<HookRunResult> => {
  const start = deps.now();
  const deadline = start + request.budgetMs;
  const harness = parseHookHarness(request.harness);
  const event = parseHookEvent(request.event);
  if (harness === null || event === null) return ignored();
  const stdinBudget = Math.max(0, Math.min(HOOK_STDIN_TIMEOUT_MS, Math.floor(request.budgetMs / 3)));
  const payload = parsePayload(await deps.readStdin(stdinBudget));
  const session = normalizeHook(harness, event, payload, deps.env);
  if (!session.ok) return ignored();
  const { route, resolution } = resolveRoute(
    session.value.cwd ?? session.value.repoRoot ?? deps.cwd,
    Math.max(50, Math.min(HOOK_GIT_TIMEOUT_MS, Math.floor((deadline - deps.now()) / 2))),
  );
  if (route.kind === 'declined') return { ...ignored(), action: 'declined' };
  let config: CliConfig;
  try {
    config = deps.loadConfig();
  } catch {
    config = emptyConfig();
  }
  const repoTarget = resolution !== null && (resolution.status === 'project' || resolution.status === 'shared') ? resolution : null;
  const requestedOrigin = parsedOrigin(request.origin) ?? parsedOrigin(repoTarget?.origin)
    ?? parsedOrigin(deps.env['TASKOID_ORIGIN']) ?? parsedOrigin(deps.env['TASKOID_API_URL']);
  const resolved = resolveCliConfig({ config, cwd: deps.cwd, env: {}, ...(requestedOrigin === undefined ? {} : { apiUrl: requestedOrigin }) });
  const workspace = parsedWorkspace(request.workspace) ?? parsedWorkspace(repoTarget?.workspaceId)
    ?? parsedWorkspace(deps.env['TASKOID_WORKSPACE']) ?? parsedWorkspace(deps.env['TASKOID_TENANT']) ?? parsedWorkspace(resolved.profile.tenant);
  const host = hostHeaders(deps.hostname)['Taskoid-Host'] ?? 'unknown';
  const outbox = openHookOutbox(request.outboxDir);
  const state = outbox.readState(harness, session.value.nativeSessionId);
  const plan = planHook({
    session: session.value, route, state, nowMs: deps.now(), host, installation: host,
    origin: resolved.origin, workspace: workspace ?? null, payloadDigest: hookPayloadDigest(payload),
  });
  const queued = plan.entry === null ? false : outbox.enqueue(plan.entry) === 'queued';
  outbox.writeState(harness, session.value.nativeSessionId, plan.state);
  const clients = new Map<string, ApiClient>();
  const clientFor = ({ entry }: QueuedEntry): ApiClient => {
    const cacheKey = `${entry.origin ?? ''}|${entry.workspace ?? ''}|${entry.harness}|${entry.nativeSessionId}`;
    const known = clients.get(cacheKey);
    if (known !== undefined) return known;
    const origin = entry.origin ?? resolved.origin;
    const profile = config.profiles[origin] ?? { token: null, tenant: null };
    const native = profile.authMode === 'tailscale-single-owner';
    const tenant = entry.workspace ?? profile.tenant;
    const api = createApiClient({
      baseUrl: origin,
      ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
      ...(native ? { writeAttribution: {
        actor: entry.harness, host: attributionText(host, ATTRIBUTION_HOST), session: attributionText(entry.nativeSessionId, ATTRIBUTION_SESSION),
      } } : {}),
      headers: () => ({
        'Taskoid-Source': 'hook', ...(native ? {} : { 'Taskoid-Host': host }),
        ...(!native && profile.token !== null ? { authorization: `Bearer ${profile.token}` } : {}),
        ...(tenant === null ? {} : { [TENANT_HEADER]: tenant }),
      }),
    });
    clients.set(cacheKey, api);
    return api;
  };
  const { flushed, dropped } = await flushHookOutbox({ outbox, clientFor, deadline, now: deps.now });
  const pending = outbox.list().length;
  const after = outbox.readState(harness, session.value.nativeSessionId);
  const lines = plan.context === null ? [] : renderHookContext(plan.context, { workLogId: after.workLogId ?? null, pending });
  return { action: 'recorded', queued, flushed, dropped, pending, output: hookOutput(event, lines) };
};
