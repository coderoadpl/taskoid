import {
  TENANT_HEADER, idempotencyKeySchema, ifMatchSchema, taskIdSchema, taskUpdateInputSchema,
  type ChangesPage, type CommentCreateInput, type SyncSnapshot, type TaskUpdateInput,
} from '@taskoid/contract';
import { appError, err, ERROR_CODES, newCommentSchema, ok, type AppError, type ErrorCode, type Result } from '@taskoid/domain';
import { z } from 'zod';
import { createApiClient } from './http.js';

export interface SyncScope {
  readonly origin: string;
  readonly accountId: string;
  readonly workspaceId: string;
}

const commandIdentity = { id: idempotencyKeySchema, deviceId: z.string().min(1), taskId: taskIdSchema };
const commandSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...commandIdentity, type: z.literal('addComment'), input: z.custom<CommentCreateInput>((value) => newCommentSchema.safeParse(value).success) }),
  z.strictObject({ ...commandIdentity, type: z.literal('updateTask'), ifMatch: ifMatchSchema,
    input: z.custom<TaskUpdateInput>((value) => taskUpdateInputSchema.safeParse(value).success) }),
]);
export type SyncCommand = z.infer<typeof commandSchema>;

type BlockedReplay = { kind: 'receipt_window_elapsed' } | { kind: 'receipt_binding_changed' } | { kind: 'rejected'; error: AppError };
type ReplayIssue = BlockedReplay | { kind: 'retry'; error: AppError };

export type PendingSyncCommand = { readonly command: SyncCommand } & (
  | { readonly state: 'queued' }
  | { readonly state: 'attempted'; readonly firstAttemptAt: number; readonly receiptBinding?: string }
  | { readonly state: 'acknowledged' }
  | { readonly state: 'blocked'; readonly firstAttemptAt: number; readonly issue: BlockedReplay }
);

export interface SyncState {
  readonly confirmed: SyncSnapshot | null;
  readonly pending: readonly PendingSyncCommand[];
}

type StoredSyncState = SyncState & { readonly projectionBinding?: string };

export interface SyncStore {
  read(key: string): Promise<StoredSyncState>;
  update(key: string, change: (current: StoredSyncState) => StoredSyncState): Promise<void>;
  withSyncLock<T>(key: string, run: () => Promise<T>): Promise<T>;
}

export interface SyncTransport {
  readonly scope: SyncScope;
  readonly receiptBinding?: string;
  verifyScope(): Promise<Result<unknown, AppError>>;
  snapshot(): Promise<Result<SyncSnapshot, AppError>>;
  changes(since: string): Promise<Result<ChangesPage, AppError>>;
  send(command: SyncCommand): Promise<Result<unknown, AppError>>;
}

type SyncFailure = { phase: 'superseded' } | { phase: 'read'; error: AppError } | { phase: 'replay'; commandId: string; issue: ReplayIssue };
const superseded = (): Result<never, SyncFailure> => err({ phase: 'superseded' });
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;
export const syncRetryable: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['idempotency_in_progress', 'internal', 'unavailable', 'rate_limited', 'unauthorized', 'auth_required']);
export const syncWorkspaceAccessLost: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['unauthorized', 'auth_required', 'workspace_not_found']);
export const syncAmbiguousDenial: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['forbidden', 'insufficient_scope', 'not_found']);
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const receiptBindingSchema = z.uuidv4().optional();
const rejectionCode = z.object({ code: z.enum(ERROR_CODES) });

const rejected = (error: unknown) => ({
  kind: 'rejected' as const,
  error: appError(rejectionCode.safeParse(error).data?.code ?? 'internal', 'Sync command rejected'),
});

const safePending = (pending: readonly PendingSyncCommand[]): readonly PendingSyncCommand[] => pending.map((item) =>
  item.state === 'blocked' && item.issue.kind === 'rejected'
    ? { state: 'blocked', command: item.command, firstAttemptAt: item.firstAttemptAt, issue: rejected(item.issue.error) }
    : item);

type SyncLifecycle = { resetIntent: symbol; projection?: { owner: symbol; marker: string } };
const storeLifecycles = new WeakMap<SyncStore, Map<string, SyncLifecycle>>();

const lifecycleFor = (store: SyncStore, key: string): SyncLifecycle => {
  const scopes = storeLifecycles.get(store) ?? new Map<string, SyncLifecycle>();
  storeLifecycles.set(store, scopes);
  const lifecycle = scopes.get(key) ?? { resetIntent: Symbol() };
  scopes.set(key, lifecycle);
  return lifecycle;
};

const canonicalOrigin = (value: string): string => {
  const url = new URL(value);
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.href !== `${url.origin}/`) {
    throw new TypeError('Sync origin must be an HTTP(S) origin without credentials, path, query or fragment');
  }
  if (url.protocol === 'http:' && !loopbackHosts.has(url.hostname)) throw new TypeError('Sync requires HTTPS outside loopback');
  return url.origin;
};

export const createSyncTransport = (
  scope: SyncScope,
  { workspaceSlug, authorization, fetchImpl = fetch, receiptBinding = crypto.randomUUID() }: {
    workspaceSlug: string; authorization: string; fetchImpl?: typeof fetch; receiptBinding?: string;
  },
): SyncTransport => {
  const boundScope = Object.freeze({ ...scope, origin: canonicalOrigin(scope.origin) });
  const api = createApiClient({
    baseUrl: boundScope.origin,
    headers: () => ({ authorization, [TENANT_HEADER]: workspaceSlug }),
    fetchImpl: (input, init) => fetchImpl(input, { ...init, credentials: 'omit', redirect: 'error' }),
  });
  return Object.freeze({
    scope: boundScope,
    receiptBinding: z.uuidv4().parse(receiptBinding),
    verifyScope: async () => {
      const identity = await api.me();
      if (!identity.ok) return identity;
      if (identity.value.userId !== boundScope.accountId || identity.value.tenant?.id !== boundScope.workspaceId) {
        return err(appError('forbidden', 'Sync credentials resolved to a different account or workspace'));
      }
      return ok(undefined);
    },
    snapshot: () => api.getSyncSnapshot(),
    changes: (since: string) => api.listChanges({ since, limit: 1 }),
    send: (command: SyncCommand) => command.type === 'addComment'
      ? api.addComment(command.taskId, command.input, false, undefined, command.id)
      : api.updateTask(command.taskId, command.input, command.ifMatch, undefined, false, command.id),
  });
};

export const createSyncClient = (store: SyncStore, transport: SyncTransport, now: () => number = Date.now) => {
  const { origin, accountId, workspaceId } = transport.scope;
  const key = JSON.stringify([canonicalOrigin(origin), accountId, workspaceId]);
  const binding = receiptBindingSchema.parse(transport.receiptBinding);
  const lifecycle = lifecycleFor(store, key);
  const owner = Symbol();
  const active = (intent: symbol) => lifecycle.resetIntent === intent;
  const visibleSnapshot = ({ confirmed, projectionBinding }: StoredSyncState) => {
    const projection = lifecycle.projection;
    return projection?.owner === owner && projection.marker === projectionBinding ? confirmed : null;
  };
  const read = async (): Promise<SyncState> => {
    const stored = await store.read(key);
    return { confirmed: visibleSnapshot(stored), pending: safePending(stored.pending) };
  };
  const clearProjection = async (marker: string | undefined) => {
    if (lifecycle.projection?.marker === marker) delete lifecycle.projection;
    await store.update(key, (current) => current.projectionBinding === marker
      ? { confirmed: null, pending: safePending(current.pending) } : current);
  };
  const readFailure = async (intent: symbol, marker: string | undefined, error: AppError): Promise<Result<never, SyncFailure>> => {
    if (syncWorkspaceAccessLost.has(error.code) || syncAmbiguousDenial.has(error.code)) await clearProjection(marker);
    return active(intent) ? err({ phase: 'read', error }) : superseded();
  };
  const enqueue = async (input: SyncCommand) => {
    const command = commandSchema.parse(structuredClone(input));
    await store.update(key, (current) => {
      if (current.pending.some((item) => item.command.id === command.id)) throw new Error('Command is already queued');
      return { ...current, pending: [...current.pending, { state: 'queued', command }] };
    });
  };

  const replacePending = (pending: PendingSyncCommand, canReplace = () => true) => store.update(key, (current) => canReplace() ? {
    ...current, pending: current.pending.map((item) => item.command.id === pending.command.id ? pending : item),
  } : current);

  const refresh = async (intent: symbol, previousMarker: string | undefined): Promise<Result<string, SyncFailure>> => {
    if (!active(intent)) return superseded();
    const snapshot = await transport.snapshot();
    if (!snapshot.ok) return readFailure(intent, previousMarker, snapshot.error);
    if (!active(intent)) return superseded();
    const marker = crypto.randomUUID();
    await store.update(key, (current) => {
      if (!active(intent)) return current;
      const pending = safePending(current.pending.filter((item) => item.state !== 'acknowledged'));
      lifecycle.projection = { owner, marker };
      return { confirmed: snapshot.value, projectionBinding: marker, pending };
    });
    return active(intent) ? ok(snapshot.value.seq) : superseded();
  };

  const checkReplayCursor = async (intent: symbol): Promise<Result<void, SyncFailure>> => {
    const stored = await store.read(key);
    if (!active(intent)) return superseded();
    const confirmed = visibleSnapshot(stored);
    if (confirmed === null || !stored.pending.some((item) => item.state === 'queued' || item.state === 'attempted')) return ok(undefined);
    const changes = await transport.changes(confirmed.seq);
    if (!changes.ok && changes.error.code !== 'cursor_expired') return readFailure(intent, stored.projectionBinding, changes.error);
    if (!active(intent)) return superseded();
    if (!changes.ok) delete lifecycle.projection;
    return ok(undefined);
  };

  const clock = () => {
    const value = now();
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Sync clock must return epoch milliseconds');
    return value;
  };

  const replay = async (intent: symbol, marker: string | undefined, item: PendingSyncCommand): Promise<Result<void, SyncFailure>> => {
    if (!active(intent)) return superseded();
    const { command } = item;
    const stop = (issue: ReplayIssue): Result<never, SyncFailure> => err({ phase: 'replay', commandId: command.id, issue });
    if (item.state === 'blocked') return stop(item.issue);
    if (item.state === 'acknowledged') return ok(undefined);
    const firstAttemptAt = item.state === 'attempted' ? item.firstAttemptAt : clock();
    const block = async (issue: BlockedReplay) => {
      await replacePending({ state: 'blocked', command, firstAttemptAt, issue });
      return stop(issue);
    };
    if (item.state === 'queued') {
      const attempted = { state: 'attempted', command, firstAttemptAt, ...(binding === undefined ? {} : { receiptBinding: binding }) } as const;
      await replacePending(attempted, () => active(intent));
      if (!active(intent)) {
        await replacePending(item);
        return superseded();
      }
    }
    const age = clock() - firstAttemptAt;
    if (age < 0 || age >= REPLAY_WINDOW_MS) return block({ kind: 'receipt_window_elapsed' });
    if (item.state === 'attempted' && (binding === undefined || item.receiptBinding !== binding)) return block({ kind: 'receipt_binding_changed' });
    const result = await transport.send(command);
    if (result.ok) {
      await replacePending({ state: 'acknowledged', command });
      return active(intent) ? ok(undefined) : superseded();
    }
    if (syncWorkspaceAccessLost.has(result.error.code)) await clearProjection(marker);
    if (syncRetryable.has(result.error.code)) {
      return active(intent) ? stop({ kind: 'retry', error: result.error }) : superseded();
    }
    const blocked = await block(rejected(result.error));
    if (active(intent) && syncAmbiguousDenial.has(result.error.code)) await refresh(intent, marker);
    return blocked;
  };

  const sync = (forceSnapshot = false): Promise<Result<string, SyncFailure>> => {
    if (forceSnapshot) {
      delete lifecycle.projection;
      lifecycle.resetIntent = Symbol();
    }
    const intent = lifecycle.resetIntent;
    return store.withSyncLock(key, async () => {
      if (!active(intent)) return superseded();
      const previous = await store.read(key);
      if (!active(intent)) return superseded();
      const verified = await transport.verifyScope();
      if (!verified.ok) return readFailure(intent, previous.projectionBinding, verified.error);
      if (!active(intent)) return superseded();
      const cursor = await checkReplayCursor(intent);
      if (!cursor.ok) return cursor;
      const refreshed = await refresh(intent, previous.projectionBinding);
      if (!refreshed.ok) return refreshed;
      const { pending, projectionBinding } = await store.read(key);
      if (!active(intent)) return superseded();
      if (pending.length === 0) return refreshed;
      for (const item of safePending(pending)) {
        const result = await replay(intent, projectionBinding, item);
        if (!result.ok) return result;
      }
      return refresh(intent, projectionBinding);
    });
  };

  return { read, enqueue, sync };
};
