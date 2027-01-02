import { createApiClient, type ApiClient } from '@taskoid/client';
import { TENANT_HEADER } from '@taskoid/contract';
import {
  canonicalSlugSchema, hookLogKey, hookOutput, hookPayloadDigest, hookPayloadSchema, normalizeHook, parseHookEvent, parseHookHarness, planHook,
  renderHookContext, type HookOutboxEntry, type HookOutput, type HookRoute,
} from '@taskoid/domain';
import type { Readable } from 'node:stream';

import { z } from 'zod';

import { apiOrigin, type CliConfig, type CliProfile } from './config.js';
import { flushHookOutbox, type FlushCount, type Replay } from './hook-delivery.js';
import { hostHeaders } from './host-label.js';
import { hookDestination, hookDigest, openHookOutbox, type HookOutbox, type HookStateScope } from './hook-outbox.js';
import { grantFingerprint } from './oauth-credentials.js';
import { bearerFetch, oauthFetch, type OAuthSession } from './oauth-session.js';
import { isDirectory, resolveRepoConfigBefore, type RepoResolution } from './repo-config.js';
import { resolveTransport } from './ztab-transport.js';

const HOOK_STDIN_TIMEOUT_MS = 400;
const HOOK_GIT_TIMEOUT_MS = 500;
const HOOK_STATE_LOCK_MS = 500;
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
  oauthFor?: (profile: CliProfile, origin: string, inner: typeof fetch) => OAuthSession | null;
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

type HookSkipReason = 'git' | 'origin' | 'workspace' | 'transport' | 'busy' | 'outbox-full' | 'session';

export interface HookRunResult {
  action: 'ignored' | 'declined' | 'skipped' | 'recorded';
  reason: HookSkipReason | null;
  queued: boolean;
  flushed: number;
  dropped: number;
  pending: number;
  output: HookOutput | null;
}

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

interface FlushTarget { deadline: number; signal?: AbortSignal | undefined; replay?: Replay | undefined; snapshot?: ReturnType<HookOutbox['recover']> }
type FlushDeps = Pick<HookDeps, 'env' | 'hostname' | 'now' | 'monotonic' | 'fetchImpl' | 'oauthFor'>;

const admission = (origin: string, profile: CliProfile, host: string): string => {
  const principal = profile.authMode === 'tailscale-single-owner' ? ['owner', host]
    : profile.token !== null ? ['token', profile.token] : profile.oauth ? ['oauth', grantFingerprint(profile.oauth)] : ['anonymous'];
  return hookDigest(JSON.stringify([origin, principal]));
};

const flushWith = (outbox: HookOutbox, config: CliConfig, target: FlushTarget, deps: FlushDeps): Promise<FlushCount> => {
  const host = hostHeaders(deps.hostname)['Taskoid-Host'] ?? 'unknown';
  const inner = deps.fetchImpl ?? fetch;
  const connectionFor = ({ origin }: HookOutboxEntry) => {
    const profile = config.profiles[origin] ?? { token: null, tenant: null };
    const native = profile.authMode === 'tailscale-single-owner';
    const session = native || profile.token !== null ? null : deps.oauthFor?.(profile, origin, inner) ?? null;
    const oauth = () => session === null ? profile.oauth : session.credentials();
    const admittedAs = () => admission(origin, { ...profile, oauth: oauth() }, host);
    const fingerprint = () => hookDigest(JSON.stringify([origin, profile.authMode, native ? host : profile.token ?? oauth()?.accessToken]));
    const clientFor = (entry: HookOutboxEntry, tenant: string | null, identify = false): ApiClient => {
      const credentials = native || profile.token !== null ? null : oauth();
      // Only the read-only identity check may rotate a grant. A dispatched PUT is bound to the exact bearer.
      const fetchImpl = identify && session !== null ? oauthFetch(session, inner) : credentials ? bearerFetch(credentials, inner) : inner;
      return createApiClient({
        baseUrl: origin, fetchImpl,
        ...(native ? { writeAttribution: {
          actor: entry.harness, host: attributionText(host, ATTRIBUTION_HOST), session: attributionText(entry.nativeSessionId, ATTRIBUTION_SESSION),
        } } : {}),
        headers: () => ({
          'Taskoid-Source': 'hook', ...(native ? {} : { 'Taskoid-Host': host }),
          ...(!native && profile.token !== null ? { authorization: `Bearer ${profile.token}` } : {}),
          ...(tenant === null ? {} : { [TENANT_HEADER]: tenant }),
        }),
      });
    };
    const anonymous = admission(origin, { token: null, tenant: null }, host);
    return { clientFor, fingerprint, admittedAs, anonymous, canRefresh: session !== null };
  };
  const usesBroker = (origin: string): boolean => sendsThroughBroker(config.profiles[origin] ?? {}, deps.env);
  return flushHookOutbox({
    outbox, connectionFor, usesBroker, ...target, monotonic: deps.monotonic ?? (() => performance.now()), now: deps.now, signal: target.signal,
  });
};

export const flushHookQueue = async (request: { outboxDir: string; budgetMs: number; signal?: AbortSignal | undefined; replay?: Replay | undefined }, deps: Omit<HookDeps, 'readStdin'>):
  Promise<FlushCount> => {
  const monotonic = deps.monotonic ?? (() => performance.now());
  let config: CliConfig;
  try {
    config = deps.loadConfig();
  } catch {
    return { flushed: 0, dropped: 0, failure: 'internal' };
  }
  return flushWith(openHookOutbox(request.outboxDir), config, { deadline: monotonic() + request.budgetMs, signal: request.signal, replay: request.replay }, deps);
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
  const planned = await outbox.withMetadata(Math.min(deadline, monotonic() + HOOK_STATE_LOCK_MS), monotonic, () => {
    const snapshot = outbox.recover();
    if (outbox.blocked(scope, snapshot)) return null;
    let state;
    try { state = outbox.readState(scope); } catch { return null; }
    const plan = planHook({
      session: session.value, route, state, nowMs: deps.now(), host, installationId: outbox.installationId,
      origin: target.origin, workspace: target.workspace, payloadDigest: hookPayloadDigest(payload),
      pendingKeys: () => snapshot.records.filter(({ entry }) => entry.origin === target.origin && entry.workspace === target.workspace
        && entry.harness === harness && entry.nativeSessionId === session.value.nativeSessionId).map(({ entry }) => entry.key),
    });
    const enqueued = plan.entry === null ? null : outbox.enqueue(plan.entry, plan.aliases,
      { before: hookDigest(JSON.stringify(state)), after: plan.state }, admission(target.origin, target.profile, host), snapshot);
    if (plan.entry === null && plan.state !== state) outbox.writeState(scope, plan.state);
    return { plan, enqueued, snapshot };
  }, request.signal);
  if (planned === null) return result('skipped', 'busy');
  if (planned.value === null) return result('skipped', 'session');
  const { plan, enqueued, snapshot } = planned.value;
  const { flushed, dropped } = request.flush === false
    ? { flushed: 0, dropped: 0 }
    : await flushWith(outbox, config, { snapshot, deadline, signal: request.signal }, deps);
  const destination = hookDestination(target.origin, target.workspace);
  const pending = outbox.list().filter(({ entry }) => hookDestination(entry.origin, entry.workspace) === destination).length;
  const workLogId = outbox.readState(scope).logs[hookLogKey(plan.entry?.threadId ?? plan.state.threadId, session.value.agentId ?? null)]?.workLogId ?? null;
  const lines = plan.context === null ? [] : renderHookContext(plan.context, { workLogId, pending });
  return {
    action: enqueued === 'full' ? 'skipped' : 'recorded', reason: enqueued === 'full' ? 'outbox-full' : null,
    queued: enqueued === 'queued', flushed, dropped, pending, output: hookOutput(event, lines),
  };
};
