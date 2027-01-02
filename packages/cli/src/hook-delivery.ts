import { isDeepStrictEqual } from 'node:util';

import type { ApiClient } from '@taskoid/client';
import { workLogEventInputSchema, workLogUpsertInputSchema, type WorkLogWire } from '@taskoid/contract';
import { hookLogKey, rememberSentKey, type AppError, type ErrorCode, type HookOutboxEntry } from '@taskoid/domain';
import { z } from 'zod';

import type { Delivery, QueuedEntry } from './hook-inventory.js';
import { hookDestination, hookDigest, type HookOutbox } from './hook-outbox.js';

const DAY = 86_400_000;
const RETRY = new Set<ErrorCode>(['rate_limited', 'unavailable', 'internal', 'quota_exceeded', 'idempotency_in_progress']);
const auth = new Set<ErrorCode>(['unauthorized', 'auth_required']);

export interface Replay { id: string; origin: string; workspace: string; confirmLog?: string | undefined; confirmUser?: string | undefined }
interface Connection {
  clientFor: (entry: HookOutboxEntry, workspace: string | null, identify?: boolean) => ApiClient;
  canRefresh: boolean;
  admittedAs: () => string;
  anonymous: string;
  fingerprint: () => string;
}
interface Context {
  outbox: HookOutbox;
  connectionFor: (entry: HookOutboxEntry) => Connection;
  snapshot?: ReturnType<HookOutbox['recover']> | undefined;
  usesBroker: (origin: string) => boolean;
  deadline: number;
  monotonic: () => number;
  now: () => number;
  signal: AbortSignal | undefined;
  replay?: Replay | undefined;
}
export interface FlushCount { flushed: number; dropped: number; failure?: ErrorCode; skippedBroker?: number }
type Binding = NonNullable<Delivery['binding']>;
type Outcome = 'sent' | 'halt' | 'defer' | 'backoff' | 'parked';
const remaining = (c: Context) => c.signal?.aborted === true ? 0 : c.deadline - c.monotonic();
const timeoutFor = (c: Context, limit = 800) => {
  const timeout = AbortSignal.timeout(Math.max(1, Math.floor(Math.min(remaining(c), limit))));
  return c.signal === undefined ? timeout : AbortSignal.any([timeout, c.signal]);
};
const matches = (entry: HookOutboxEntry, log: WorkLogWire, agentId: string | null) =>
  log.installationId === entry.upsert['installationId'] && log.agentKind === entry.harness && log.agentId === agentId
  && (log.nativeThreadId ?? log.nativeSessionId) === (entry.threadId ?? entry.nativeSessionId);

const publish = async (c: Context, queued: QueuedEntry, finish = false): Promise<boolean> => {
  const { entry } = queued;
  const updated = await c.outbox.withMetadata(Math.max(c.deadline, c.monotonic() + 50), c.monotonic, () => {
    c.outbox.publish(queued);
    if (!finish) return;
    c.outbox.writeState(entry, rememberSentKey(c.outbox.readState(entry), entry.key));
    c.outbox.remove(queued);
  });
  return updated !== null;
};

const firstSignIn = ({ stage, binding }: Delivery, connection: Connection) =>
  stage.kind === 'plan' && binding === null && stage.credential === connection.anonymous && connection.admittedAs() !== connection.anonymous;

const send = async (queued: QueuedEntry, c: Context, connection: Connection, count: FlushCount,
  identify: () => ReturnType<ApiClient['me']>): Promise<Outcome> => {
  const { entry, id } = queued;
  const save = (patch: Partial<Delivery>) => c.outbox.checkpoint(queued, { ...queued.delivery, ...patch });
  const park = (reason: NonNullable<Delivery['parked']>, code: ErrorCode = 'conflict', status: number | null = null): Outcome => {
    const previous = queued.delivery.parked;
    if (previous !== 'legacy' && previous !== 'retained' && previous !== 'mismatch' && previous !== 'uncertain') save({ parked: reason, status });
    count.failure ??= code;
    return 'parked';
  };
  const classify = (error: AppError): Outcome => {
    if (c.signal?.aborted === true) return 'halt';
    const status = z.object({ status: z.number().int() }).safeParse(error).data?.status ?? null;
    if (error.code === 'conflict' && z.object({ reason: z.literal('idempotency_receipt_retained') }).safeParse(error.details).success) return park('retained', error.code, status);
    count.failure ??= error.code;
    if (auth.has(error.code) || status === 401) return 'defer';
    if (!RETRY.has(error.code) && status !== 408 && status !== 429 && (status ?? 0) < 500) return park('rejected', error.code, status);
    if (remaining(c) <= 0 || queued.delivery.parked === 'legacy') return 'halt';
    const failures = queued.delivery.failures + 1;
    if (failures >= 12) return park('exhausted', error.code, status);
    save({ failures, status });
    return 'backoff';
  };
  const refuse = (code: ErrorCode): Outcome => {
    count.failure ??= code;
    return 'parked';
  };
  const recipient = c.replay?.confirmUser;
  const initialStage = queued.delivery.stage;
  if (recipient !== undefined && (initialStage.kind !== 'plan' || initialStage.credential === undefined
    || queued.delivery.binding !== null || c.replay?.confirmLog !== undefined)) return refuse('validation');
  if (initialStage.kind === 'ack') return await publish(c, queued, true) ? 'sent' : 'halt';
  if (recipient === undefined && firstSignIn(queued.delivery, connection)) {
    save({ stage: { kind: 'plan', credential: connection.admittedAs() }, parked: null, status: null });
  }
  const { stage: admitted } = queued.delivery;
  const changed = () => recipient === undefined && admitted.kind === 'plan' && admitted.credential !== undefined && admitted.credential !== connection.admittedAs();
  const mismatch = () => c.replay ? refuse('conflict') : park('scope');
  if (changed()) return mismatch();
  const upsert = workLogUpsertInputSchema.safeParse(entry.upsert);
  const parent = workLogUpsertInputSchema.safeParse(entry.parent);
  const event = workLogEventInputSchema.safeParse({ ...entry.workLogEvent, localSequence: entry.sequence });
  if (!upsert.success || upsert.data.installationId !== c.outbox.installationId || upsert.data.localSequence !== entry.sequence
    || (upsert.data.agentId ?? null) !== entry.agentId || (upsert.data.nativeThreadId ?? null) !== entry.threadId
    || (entry.workLogEvent !== null && !event.success) || (entry.agentId !== null && (!parent.success || parent.data.installationId !== c.outbox.installationId))) return park('invalid', 'validation');
  const confirm = c.replay?.confirmLog;
  const protectedPut = queued.delivery.parked === 'legacy' || queued.delivery.parked === 'uncertain'
    || queued.delivery.parked === 'retained' || queued.delivery.parked === 'mismatch';
  if (protectedPut && confirm === undefined && queued.delivery.stage.kind !== 'event') {
    count.failure ??= 'conflict';
    return 'parked';
  }
  if (confirm !== undefined && (!event.success || queued.delivery.stage.kind === 'event'
    || (queued.delivery.stage.kind === 'plan' && queued.delivery.parked !== 'legacy'))) {
    count.failure ??= 'validation';
    return 'parked';
  }
  const me = await identify();
  if (!me.ok) return recipient === undefined ? classify(me.error) : refuse(me.error.code);
  if (changed() || (recipient !== undefined && recipient !== me.value.userId)) return mismatch();
  const tenant = me.value.tenant;
  if (tenant === null || (entry.workspace !== null && entry.workspace !== tenant.slug) || (c.replay !== undefined && tenant.slug !== c.replay.workspace)) return mismatch();
  const binding: Binding = { tenant: hookDigest(tenant.id), user: hookDigest(me.value.userId), slug: tenant.slug };
  if (queued.delivery.binding !== null && !isDeepStrictEqual(queued.delivery.binding, binding)) return park('scope');
  const credential = connection.fingerprint();
  const api = connection.clientFor(entry, binding.slug);
  const advance = (stage: Delivery['stage']) => save({ binding, stage, parked: null, status: null, failures: 0 });
  if (confirm !== undefined) {
    if (remaining(c) <= 0) return 'halt';
    const log = await api.getWorkLog(confirm, timeoutFor(c));
    if (!log.ok) return classify(log.error);
    const stage = queued.delivery.stage;
    if (log.value.id !== confirm || !matches(entry, log.value, entry.agentId)
      || (entry.agentId === null) !== (log.value.parentWorkLogId === null)
      || (stage.kind === 'upsert' && stage.parentId !== log.value.parentWorkLogId)) return park('mismatch');
    advance({ kind: 'event', logId: confirm, parentId: log.value.parentWorkLogId });
    if (!await publish(c, queued)) return 'halt';
  }
  for (;;) {
    const stage = queued.delivery.stage;
    if (stage.kind === 'ack') return await publish(c, queued, true) ? 'sent' : 'halt';
    if (remaining(c) <= 0) return 'halt';
    if (stage.kind === 'plan') {
      const parentId = entry.agentId === null ? null : c.outbox.readState(entry).logs[hookLogKey(entry.threadId, null)]?.workLogId ?? null;
      const intent = { credential, attemptedAt: c.now() };
      advance(entry.agentId !== null && parentId === null ? { kind: 'parent', ...intent } : { kind: 'upsert', ...intent, parentId });
    } else if (stage.kind === 'event') {
      if (!event.success) return park('invalid', 'validation');
      const recorded = await api.addWorkLogEvent(stage.logId, event.data, { idempotencyKey: `${id}:event`, signal: timeoutFor(c) });
      if (!recorded.ok) return classify(recorded.error);
      const result = recorded.value;
      if ('dryRun' in result || result.workLog.id !== stage.logId || result.event.sourceEventId !== event.data.sourceEventId
        || result.event.eventName !== event.data.eventName || Date.parse(result.event.occurredAt) !== Date.parse(event.data.occurredAt ?? '')
        || (result.duplicate && !isDeepStrictEqual(result.event.data, event.data.data))) return park('mismatch');
      advance({ ...stage, kind: 'ack' });
    } else {
      const elapsed = c.now() - stage.attemptedAt;
      if (stage.credential !== credential || elapsed < 0 || elapsed >= DAY) return park('uncertain');
      if (stage.kind === 'parent') {
        if (!parent.success || entry.agentId === null) return park('invalid', 'validation');
        const saved = await api.upsertWorkLog(entry.harness, entry.nativeSessionId, parent.data, { idempotencyKey: `${id}:parent`, signal: timeoutFor(c) });
        if (!saved.ok) return classify(saved.error);
        if ('dryRun' in saved.value || !matches(entry, saved.value.workLog, null)) return park('mismatch');
        advance({ kind: 'upsert', credential, attemptedAt: c.now(), parentId: saved.value.workLog.id, createdParent: true });
        if (!await publish(c, queued)) return 'halt';
      } else {
        const input = stage.parentId === null ? upsert.data : { ...upsert.data, parentWorkLogId: stage.parentId };
        const key = `${id}:upsert${stage.parentId === null ? '' : ':child'}`;
        const saved = await api.upsertWorkLog(entry.harness, entry.nativeSessionId, input, { idempotencyKey: key, signal: timeoutFor(c) });
        if (!saved.ok) return classify(saved.error);
        if ('dryRun' in saved.value || !matches(entry, saved.value.workLog, entry.agentId) || saved.value.workLog.parentWorkLogId !== stage.parentId) return park('mismatch');
        const ids = { logId: saved.value.workLog.id, parentId: stage.parentId };
        advance(entry.workLogEvent === null ? { kind: 'ack', ...ids } : { kind: 'event', ...ids });
        if (entry.workLogEvent !== null && !await publish(c, queued)) return 'halt';
      }
    }
  }
};

const destinationOf = ({ entry }: QueuedEntry) => hookDestination(entry.origin, entry.workspace);
const flushDestination = async (destination: string, items: QueuedEntry[], c: Context, count: FlushCount) => {
  const first = items[0]?.entry;
  if (first === undefined) return;
  if (c.usesBroker(first.origin)) {
    count.skippedBroker = (count.skippedBroker ?? 0) + items.length;
    return;
  }
  const release = c.outbox.tryLock(destination);
  if (release === null) {
    count.failure ??= 'unavailable';
    return;
  }
  try {
    const record = c.outbox.readDestination(destination);
    const connection = c.connectionFor(first);
    const refresh = connection.canRefresh;
    if (!c.replay && !refresh && record.authFingerprint === connection.fingerprint()) {
      count.failure ??= 'unauthorized';
      return;
    }
    if (!c.replay && (record.retryAt ?? 0) > c.now()) {
      count.failure ??= 'unavailable';
      return;
    }
    let identity: ReturnType<ApiClient['me']> | undefined;
    const identify = () => identity ??= connection.clientFor(first, first.workspace ?? c.replay?.workspace ?? null, true)
      .me(timeoutFor(c, refresh ? 15_000 : 800));
    const blocked = new Set<string>();
    let failures = record.failures;
    for (const candidate of items) {
      if (remaining(c) <= 0) return;
      const queued = c.outbox.reload(candidate);
      if (queued === null) continue;
      const { entry } = queued;
      const key = JSON.stringify([entry.harness, entry.threadId ?? entry.nativeSessionId, entry.agentId]);
      const mutation = queued.delivery.stage.kind !== 'event' && queued.delivery.stage.kind !== 'ack';
      const root = JSON.stringify([entry.harness, entry.threadId ?? entry.nativeSessionId, null]);
      if (mutation && (blocked.has(key) || blocked.has(root))) continue;
      const retryAnonymous = queued.delivery.parked === 'scope' && firstSignIn(queued.delivery, connection);
      const outcome = queued.delivery.parked !== null && !c.replay && !retryAnonymous ? 'parked' : await send(queued, c, connection, count, identify);
      switch (outcome) {
        case 'sent':
          count.flushed += 1;
          if (failures > 0 || record.authFingerprint !== undefined) c.outbox.writeDestination(destination, { failures: 0 });
          failures = 0;
          break;
        case 'parked':
          if (queued.delivery.stage.kind !== 'event') blocked.add(key);
          break;
        case 'defer':
          c.outbox.writeDestination(destination, { authFingerprint: connection.fingerprint(), failures: 0 });
          return;
        case 'backoff':
          c.outbox.writeDestination(destination, { failures: failures + 1, retryAt: c.now() + Math.min(300_000, 2000 * 2 ** Math.min(failures, 16)) });
          return;
        case 'halt': return;
      }
    }
  } finally {
    release();
  }
};

export const flushHookOutbox = async (c: Context): Promise<FlushCount> => {
  const count: FlushCount = { flushed: 0, dropped: 0 };
  const prepared = await c.outbox.withMetadata(Math.min(c.deadline, c.monotonic() + 500), c.monotonic, () => {
    const snapshot = c.snapshot ?? c.outbox.recover();
    const groups = new Map<string, QueuedEntry[]>();
    for (const queued of snapshot.records) {
      const { entry, id } = queued;
      if (c.replay && (id !== c.replay.id || entry.origin !== c.replay.origin || (entry.workspace !== null && entry.workspace !== c.replay.workspace))) continue;
      if (c.outbox.blocked(entry, snapshot)) {
        count.failure ??= 'internal';
        continue;
      }
      const key = destinationOf(queued);
      const group = groups.get(key);
      if (group) group.push(queued);
      else groups.set(key, [queued]);
    }
    return { groups, destinations: c.outbox.rotate([...groups.keys()]) };
  }, c.signal);
  if (prepared === null) return { ...count, failure: 'unavailable' };
  const { groups, destinations } = prepared.value;
  if (c.replay && destinations.length === 0) count.failure ??= 'not_found';
  const iterator = destinations.values();
  const worker = async () => {
    for (const destination of iterator) {
      if (remaining(c) <= 0) {
        count.failure ??= 'unavailable';
        return;
      }
      try {
        await flushDestination(destination, groups.get(destination) ?? [], c, count);
      } catch {
        count.failure ??= 'internal';
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, destinations.length) }, worker));
  if (c.replay !== undefined && count.flushed === 0) count.failure ??= 'unavailable';
  return count;
};
