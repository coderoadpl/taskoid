import { createApiClient, type ApiClient } from '@taskoid/client';
import { TENANT_HEADER, workLogEventInputSchema, workLogUpsertInputSchema, type WorkLogWire } from '@taskoid/contract';
import {
  canonicalSlugSchema, hookLogKey, isWellFormedText, hookOutput, hookPayloadDigest, hookPayloadSchema, normalizeHook, parseHookEvent, parseHookHarness, planHook,
  rememberSentKey, renderHookContext, withHookLogState, type AppError, type ErrorCode, type HookOutboxEntry, type HookOutput, type HookRoute,
} from '@taskoid/domain';
import type { Readable } from 'node:stream';

import { z } from 'zod';

import { apiOrigin, type CliConfig, type CliProfile } from './config.js';
import { hostHeaders } from './host-label.js';
import { hookDestination, hookDigest, openHookOutbox, type HookOutbox, type HookStateScope, type QueuedEntry } from './hook-outbox.js';
import { isDirectory, resolveRepoConfigBefore, type RepoResolution } from './repo-config.js';
import { resolveTransport } from './ztab-transport.js';

const HOOK_STDIN_TIMEOUT_MS = 400;
const HOOK_GIT_TIMEOUT_MS = 500;
const HOOK_STATE_LOCK_MS = 500;
const HOOK_REQUEST_TIMEOUT_MS = 800;
const HOOK_RECORD_GRACE_MS = 50;
const BACKOFF_BASE_MS = 2000;
const BACKOFF_MAX_MS = 300_000;

type Env = Readonly<Record<string, string | undefined>>;

export interface HookDeps {
  env: Env;
  cwd: string;
  hostname: string;
  now: () => number;
  monotonic?: () => number;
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
  signal?: AbortSignal | undefined;
  flush?: boolean | undefined;
  waitForGit?: boolean | undefined;
}

type HookSkipReason = 'git' | 'origin' | 'workspace' | 'transport' | 'busy' | 'outbox-full';

export interface HookRunResult {
  action: 'ignored' | 'declined' | 'skipped' | 'recorded';
  reason: HookSkipReason | null;
  queued: boolean;
  flushed: number;
  dropped: number;
  pending: number;
  output: HookOutput | null;
}

const DEFER_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['unauthorized', 'auth_required']);
const RETRY_ERRORS: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['rate_limited', 'unavailable', 'internal', 'quota_exceeded', 'idempotency_in_progress']);
const statusOf = (error: AppError): number | undefined => {
  const parsed = z.object({ status: z.number().int() }).safeParse(error);
  return parsed.success ? parsed.data.status : undefined;
};

const originSchema = z.url().transform((url) => apiOrigin(url));
const firstGiven = (...values: (string | null | undefined)[]): string | undefined =>
  values.find((value): value is string => value !== undefined && value !== null && value.trim() !== '')?.trim();
const parsedOrigin = (value: string): string | null => {
  const parsed = originSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

const ATTRIBUTION_HOST = /[^A-Za-z0-9._-]/gu;
const ATTRIBUTION_SESSION = /[^A-Za-z0-9._:/@+-]/gu;
const attributionText = (value: string, invalid: RegExp): string => {
  const cleaned = value.replace(invalid, '-').replace(/^[^A-Za-z0-9]+/u, '').slice(0, 255);
  return cleaned === '' ? 'unknown' : cleaned;
};

const unrouted = (reason: 'unmapped' | 'git', repoRoot: string | null): HookRoute => ({ kind: 'unrouted', reason, repoRoot, worktreePath: null });

const resolveRoute = async (directory: string, deadline: number, monotonic: () => number, signal: AbortSignal | undefined):
  Promise<{ route: HookRoute; resolution: RepoResolution | null }> => {
  let resolution: RepoResolution;
  try {
    if (!isDirectory(directory)) return { route: unrouted('unmapped', null), resolution: null };
    resolution = await resolveRepoConfigBefore(directory, deadline, monotonic, signal);
  } catch {
    return { route: unrouted('git', directory), resolution: null };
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

type SendOutcome = { kind: 'sent'; workLogId: string; parentWorkLogId: string | null } | { kind: 'dropped' | 'defer' | 'backoff' | 'halt' };

interface FlushContext {
  outbox: HookOutbox;
  clientFor: (entry: HookOutboxEntry) => ApiClient;
  fingerprintFor: (origin: string) => string;
  usesBroker: (origin: string) => boolean;
  deadline: number;
  monotonic: () => number;
  now: () => number;
  signal: AbortSignal | undefined;
}

const scopeOf = (entry: HookOutboxEntry): HookStateScope =>
  ({ origin: entry.origin, workspace: entry.workspace, harness: entry.harness, nativeSessionId: entry.nativeSessionId });
const workLogIdentity = (entry: HookOutboxEntry): string =>
  JSON.stringify([entry.origin, entry.workspace ?? '', entry.harness, entry.nativeSessionId, entry.threadId ?? '', entry.agentId ?? '']);

const classify = (error: AppError, context: FlushContext): SendOutcome => {
  if (context.signal?.aborted === true) return { kind: 'halt' };
  if (DEFER_ERRORS.has(error.code)) return { kind: 'defer' };
  const status = statusOf(error) ?? 0;
  if (!RETRY_ERRORS.has(error.code) && status < 500 && status !== 429 && status !== 408) return { kind: 'dropped' };
  return context.monotonic() >= context.deadline ? { kind: 'halt' } : { kind: 'backoff' };
};

const sendQueued = async ({ entry, id }: QueuedEntry, context: FlushContext, signal: AbortSignal): Promise<SendOutcome> => {
  if (!isWellFormedText(entry.nativeSessionId)) return { kind: 'dropped' };
  const api = context.clientFor(entry);
  const upsert = workLogUpsertInputSchema.safeParse(entry.upsert);
  if (!upsert.success) return { kind: 'dropped' };
  const state = context.outbox.readState(scopeOf(entry));
  let parentWorkLogId = entry.agentId === null ? null : state.logs[hookLogKey(entry.threadId, null)]?.workLogId ?? null;
  if (entry.agentId !== null && parentWorkLogId === null && entry.parent !== null) {
    const parentInput = workLogUpsertInputSchema.safeParse(entry.parent);
    if (parentInput.success) {
      const parent = await api.upsertWorkLog(entry.harness, entry.nativeSessionId, parentInput.data, { idempotencyKey: `${id}:parent`, signal });
      if (parent.ok) parentWorkLogId = writtenWorkLog(parent.value).id;
      else {
        const outcome = classify(parent.error, context);
        if (outcome.kind !== 'dropped') return outcome;
      }
    }
  }
  const input = parentWorkLogId === null ? upsert.data : { ...upsert.data, parentWorkLogId };
  const saved = await api.upsertWorkLog(entry.harness, entry.nativeSessionId, input, {
    idempotencyKey: `${id}:upsert${parentWorkLogId === null ? '' : ':child'}`, signal,
  });
  if (!saved.ok) return classify(saved.error, context);
  const workLog = writtenWorkLog(saved.value);
  if (entry.workLogEvent !== null) {
    const event = workLogEventInputSchema.safeParse({ ...entry.workLogEvent, localSequence: entry.sequence });
    if (!event.success) return { kind: 'dropped' };
    const recorded = await api.addWorkLogEvent(workLog.id, event.data, { idempotencyKey: `${id}:event`, signal });
    if (!recorded.ok) return classify(recorded.error, context);
  }
  return { kind: 'sent', workLogId: workLog.id, parentWorkLogId };
};

const sendEntry = async (queued: QueuedEntry, context: FlushContext, signal: AbortSignal): Promise<SendOutcome> => {
  try {
    return await sendQueued(queued, context, signal);
  } catch (error) {
    if (error instanceof URIError) return { kind: 'dropped' };
    throw error;
  }
};

const recordSent = async (queued: QueuedEntry, sent: { workLogId: string; parentWorkLogId: string | null }, context: FlushContext): Promise<boolean> => {
  const { entry } = queued;
  const scope = scopeOf(entry);
  const recorded = await context.outbox.withStateLock(scope, Math.max(context.deadline, context.monotonic() + HOOK_RECORD_GRACE_MS), context.monotonic, () => {
    let state = withHookLogState(context.outbox.readState(scope), hookLogKey(entry.threadId, entry.agentId), { workLogId: sent.workLogId });
    if (sent.parentWorkLogId !== null) state = withHookLogState(state, hookLogKey(entry.threadId, null), { workLogId: sent.parentWorkLogId });
    context.outbox.writeState(scope, rememberSentKey(state, entry.key));
  }, context.signal);
  return recorded !== null;
};

const groupBy = <T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
};

interface FlushCount { flushed: number; dropped: number }

const isAborted = (signal: AbortSignal | undefined): boolean => signal?.aborted === true;

const flushDestination = async (destination: string, items: readonly QueuedEntry[], context: FlushContext): Promise<FlushCount> => {
  const count: FlushCount = { flushed: 0, dropped: 0 };
  const origin = items[0]?.entry.origin;
  if (origin === undefined || context.usesBroker(origin)) return count;
  const record = context.outbox.readDestination(destination);
  const fingerprint = context.fingerprintFor(origin);
  if (record.authFingerprint === fingerprint) return count;
  if (record.retryAt !== undefined && record.retryAt > context.now()) return count;
  let healthy = record.authFingerprint === undefined && record.retryAt === undefined && record.failures === 0;
  for (const group of groupBy(items, ({ entry }) => workLogIdentity(entry)).values()) {
    const first = group[0];
    if (first === undefined) continue;
    const release = context.outbox.tryLock(`flush|${workLogIdentity(first.entry)}`);
    if (release === null) continue;
    try {
      for (const queued of group) {
        const remaining = context.deadline - context.monotonic();
        if (remaining <= 0 || isAborted(context.signal)) return count;
        const timeout = AbortSignal.timeout(Math.max(1, Math.floor(Math.min(remaining, HOOK_REQUEST_TIMEOUT_MS))));
        let outcome: SendOutcome;
        try {
          outcome = await sendEntry(queued, context, context.signal === undefined ? timeout : AbortSignal.any([timeout, context.signal]));
        } catch {
          outcome = { kind: 'halt' };
        }
        if (isAborted(context.signal) && outcome.kind !== 'sent') return count;
        switch (outcome.kind) {
          case 'sent':
            if (!await recordSent(queued, outcome, context)) return count;
            context.outbox.remove(queued.id);
            count.flushed += 1;
            if (!healthy) context.outbox.writeDestination(destination, { failures: 0 });
            healthy = true;
            break;
          case 'dropped':
            context.outbox.remove(queued.id);
            count.dropped += 1;
            break;
          case 'defer':
            context.outbox.writeDestination(destination, { authFingerprint: fingerprint, failures: 0 });
            return count;
          case 'backoff': {
            const failures = record.failures + 1;
            context.outbox.writeDestination(destination, { failures, retryAt: context.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 16)) });
            return count;
          }
          case 'halt':
            return count;
        }
      }
    } finally {
      release();
    }
  }
  return count;
};

const flushHookOutbox = async (context: FlushContext): Promise<FlushCount> => {
  const byDestination = groupBy(context.outbox.list(), ({ entry }) => hookDestination(entry.origin, entry.workspace));
  const counts = await Promise.all([...byDestination].map(([destination, items]) => flushDestination(destination, items, context)));
  return counts.reduce((total, next) => ({ flushed: total.flushed + next.flushed, dropped: total.dropped + next.dropped }), { flushed: 0, dropped: 0 });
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

// A broker call takes longer than the whole hook budget, so hooks never send through one,
// and an unreadable setting must not fall back to a direct request.
const sendsThroughBroker = (profile: Pick<CliProfile, 'transport'>, env: Env): boolean => {
  const transport = resolveTransport(profile, env);
  return !transport.ok || transport.value !== null;
};

interface FlushTarget { outboxDir: string; deadline: number; signal?: AbortSignal | undefined }
type FlushDeps = Pick<HookDeps, 'env' | 'hostname' | 'now' | 'monotonic' | 'fetchImpl'>;

const flushWith = (outbox: HookOutbox, config: CliConfig, target: FlushTarget, deps: FlushDeps): Promise<FlushCount> => {
  const host = hostHeaders(deps.hostname)['Taskoid-Host'] ?? 'unknown';
  const clients = new Map<string, ApiClient>();
  const clientFor = (entry: HookOutboxEntry): ApiClient => {
    const cacheKey = `${hookDestination(entry.origin, entry.workspace)}|${entry.harness}|${entry.nativeSessionId}`;
    const known = clients.get(cacheKey);
    if (known !== undefined) return known;
    const profile = config.profiles[entry.origin] ?? { token: null, tenant: null };
    const native = profile.authMode === 'tailscale-single-owner';
    const tenant = entry.workspace ?? profile.tenant;
    const bearer = profile.token ?? profile.oauth?.accessToken ?? null;
    const api = createApiClient({
      baseUrl: entry.origin,
      ...(deps.fetchImpl === undefined ? {} : { fetchImpl: deps.fetchImpl }),
      ...(native ? { writeAttribution: {
        actor: entry.harness, host: attributionText(host, ATTRIBUTION_HOST), session: attributionText(entry.nativeSessionId, ATTRIBUTION_SESSION),
      } } : {}),
      headers: () => ({
        'Taskoid-Source': 'hook', ...(native ? {} : { 'Taskoid-Host': host }),
        ...(!native && bearer !== null ? { authorization: `Bearer ${bearer}` } : {}),
        ...(tenant === null ? {} : { [TENANT_HEADER]: tenant }),
      }),
    });
    clients.set(cacheKey, api);
    return api;
  };
  const fingerprintFor = (origin: string): string => {
    const profile = config.profiles[origin];
    return hookDigest([origin, profile?.authMode ?? '', profile?.token ?? profile?.oauth?.accessToken ?? ''].join('|'));
  };
  const usesBroker = (origin: string): boolean => sendsThroughBroker(config.profiles[origin] ?? {}, deps.env);
  return flushHookOutbox({
    outbox, clientFor, fingerprintFor, usesBroker, deadline: target.deadline, monotonic: deps.monotonic ?? (() => performance.now()), now: deps.now, signal: target.signal,
  });
};

export const flushHookQueue = async (request: { outboxDir: string; budgetMs: number; signal?: AbortSignal | undefined }, deps: Omit<HookDeps, 'readStdin'>):
  Promise<FlushCount> => {
  const monotonic = deps.monotonic ?? (() => performance.now());
  let config: CliConfig;
  try {
    config = deps.loadConfig();
  } catch {
    return { flushed: 0, dropped: 0 };
  }
  return flushWith(openHookOutbox(request.outboxDir), config, { outboxDir: request.outboxDir, deadline: monotonic() + request.budgetMs, signal: request.signal }, deps);
};

const result = (action: HookRunResult['action'], reason: HookSkipReason | null = null, output: HookOutput | null = null): HookRunResult =>
  ({ action, reason, queued: false, flushed: 0, dropped: 0, pending: 0, output });

interface HookTarget { origin: string; workspace: string | null; profile: CliProfile }
const resolveTarget = (request: HookRequest, env: Env, config: CliConfig, repo: { origin: string | null; workspaceId: string } | null):
  HookTarget | 'origin' | 'workspace' => {
  const originText = firstGiven(request.origin, env['TASKOID_ORIGIN'], env['TASKOID_API_URL'], repo?.origin, config.currentOrigin);
  const origin = originText === undefined ? null : parsedOrigin(originText);
  if (origin === null) return 'origin';
  const profile = config.profiles[origin] ?? { token: null, tenant: null };
  const workspaceText = firstGiven(request.workspace, env['TASKOID_WORKSPACE'], env['TASKOID_TENANT'], repo?.workspaceId, profile.tenant);
  if (workspaceText === undefined) return { origin, workspace: null, profile };
  const workspace = canonicalSlugSchema.safeParse(workspaceText);
  return workspace.success ? { origin, workspace: workspace.data, profile } : 'workspace';
};

export const runHook = async (request: HookRequest, deps: HookDeps): Promise<HookRunResult> => {
  const monotonic = deps.monotonic ?? (() => performance.now());
  const deadline = monotonic() + request.budgetMs;
  const harness = parseHookHarness(request.harness);
  const event = parseHookEvent(request.event);
  if (harness === null || event === null) return result('ignored');
  const payload = parsePayload(await deps.readStdin(Math.max(0, Math.min(HOOK_STDIN_TIMEOUT_MS, Math.floor(request.budgetMs / 3)))));
  const session = normalizeHook(harness, event, payload, deps.env);
  if (!session.ok) return result('ignored');
  const gitDeadline = request.waitForGit === true ? Number.POSITIVE_INFINITY : Math.min(deadline, monotonic() + HOOK_GIT_TIMEOUT_MS);
  const { route: located, resolution } = await resolveRoute(session.value.cwd ?? session.value.repoRoot ?? deps.cwd, gitDeadline, monotonic, request.signal);
  if (located.kind === 'declined') return result('declined');
  if (located.kind === 'unrouted' && located.reason === 'git') {
    const lines = event === 'SessionStart' ? renderHookContext({ kind: 'session-start', route: located }, { workLogId: null, pending: 0 }) : [];
    return result('skipped', 'git', hookOutput(event, lines));
  }
  let config: CliConfig;
  try {
    config = deps.loadConfig();
  } catch {
    return result('skipped', 'origin');
  }
  const repo = resolution !== null && (resolution.status === 'project' || resolution.status === 'shared') ? resolution : null;
  const target = resolveTarget(request, deps.env, config, repo);
  if (typeof target === 'string') return result('skipped', target);
  if (sendsThroughBroker(target.profile, deps.env)) return result('skipped', 'transport');
  const repoOrigin = repo === null ? null : parsedOrigin(firstGiven(repo.origin, config.currentOrigin) ?? '');
  const route: HookRoute = repo !== null && (repoOrigin !== target.origin || repo.workspaceId !== target.workspace)
    ? { kind: 'unrouted', reason: 'retargeted', repoRoot: located.repoRoot, worktreePath: located.worktreePath }
    : located;
  const host = hostHeaders(deps.hostname)['Taskoid-Host'] ?? 'unknown';
  const outbox = openHookOutbox(request.outboxDir);
  const scope: HookStateScope = { origin: target.origin, workspace: target.workspace, harness, nativeSessionId: session.value.nativeSessionId };
  const planned = await outbox.withStateLock(scope, Math.min(deadline, monotonic() + HOOK_STATE_LOCK_MS), monotonic, () => {
    const state = outbox.readState(scope);
    const plan = planHook({
      session: session.value, route, state, nowMs: deps.now(), host, installationId: outbox.installationId,
      origin: target.origin, workspace: target.workspace, payloadDigest: hookPayloadDigest(payload),
      pendingKeys: () => outbox.list().filter(({ entry }) => entry.origin === target.origin && entry.workspace === target.workspace
        && entry.harness === harness && entry.nativeSessionId === session.value.nativeSessionId).map(({ entry }) => entry.key),
    });
    const enqueued = plan.entry === null ? null : outbox.enqueue(plan.entry, plan.aliases);
    if (enqueued !== 'full' && enqueued !== 'duplicate' && plan.state !== state) outbox.writeState(scope, plan.state);
    return { plan, enqueued };
  }, request.signal);
  if (planned === null) return result('skipped', 'busy');
  const { plan, enqueued } = planned.value;
  const { flushed, dropped } = request.flush === false
    ? { flushed: 0, dropped: 0 }
    : await flushWith(outbox, config, { outboxDir: request.outboxDir, deadline, signal: request.signal }, deps);
  const destination = hookDestination(target.origin, target.workspace);
  const pending = outbox.list().filter(({ entry }) => hookDestination(entry.origin, entry.workspace) === destination).length;
  const workLogId = outbox.readState(scope).logs[hookLogKey(plan.entry?.threadId ?? plan.state.threadId, session.value.agentId ?? null)]?.workLogId ?? null;
  const lines = plan.context === null ? [] : renderHookContext(plan.context, { workLogId, pending });
  return {
    action: enqueued === 'full' ? 'skipped' : 'recorded', reason: enqueued === 'full' ? 'outbox-full' : null,
    queued: enqueued === 'queued', flushed, dropped, pending, output: hookOutput(event, lines),
  };
};
