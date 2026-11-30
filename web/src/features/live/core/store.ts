import { createStore } from '@xstate/store';
import { type ChangeItem } from '@taskoid/contract';

import { type LiveIslandEvent } from './events.js';

export const FALLBACK_AFTER_FAILURES = 3;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
export const POLL_INTERVAL_MS = 15_000;
export const PAUSE_GRACE_MS = 30_000;
export const AGENT_WINDOW_MS = 60_000;
export const HIGHLIGHT_WINDOW_MS = 2_000;

export type LivePhase = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'polling' | 'paused' | 'stopped';

export interface LiveState {
  readonly phase: LivePhase;
  readonly cursor: string | null;
  readonly attempt: number;
  readonly failures: number;
  readonly retryAt: number | null;
  readonly pollAt: number | null;
  readonly hiddenAt: number | null;
  readonly resets: number;
  readonly touched: ReadonlyMap<string, number>;
  readonly agents: ReadonlyMap<string, number>;
}

export interface LiveStore {
  send(event: LiveIslandEvent): void;
  subscribe(listener: () => void): () => void;
  getState(): LiveState;
}

const initial: LiveState = {
  phase: 'idle', cursor: null, attempt: 0, failures: 0, retryAt: null, pollAt: null,
  hiddenAt: null, resets: 0, touched: new Map(), agents: new Map(),
};

const STREAMING: ReadonlySet<LivePhase> = new Set<LivePhase>(['connecting', 'live', 'reconnecting']);
const RUNNING: ReadonlySet<LivePhase> = new Set<LivePhase>(['connecting', 'live', 'reconnecting', 'polling']);

export const retryDelay = (failures: number): number => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, failures - 1));

const recent = (marks: ReadonlyMap<string, number>, windowMs: number, at: number): Map<string, number> =>
  new Map([...marks].filter(([, markedAt]) => at - markedAt < windowMs));

const mark = (marks: ReadonlyMap<string, number>, windowMs: number, ids: readonly (string | null)[], at: number, stamp = at): ReadonlyMap<string, number> => {
  const next = recent(marks, windowMs, at);
  for (const id of ids) if (id !== null) next.set(id, Math.max(next.get(id) ?? stamp, stamp));
  return next;
};

const expire = (ctx: LiveState, at: number): LiveState => {
  const touched = recent(ctx.touched, HIGHLIGHT_WINDOW_MS, at);
  const agents = recent(ctx.agents, AGENT_WINDOW_MS, at);
  return touched.size === ctx.touched.size && agents.size === ctx.agents.size ? ctx : { ...ctx, touched, agents };
};

const connect = (ctx: LiveState): LiveState => ({ ...ctx, phase: 'connecting', attempt: ctx.attempt + 1, retryAt: null, pollAt: null });

const adopt = (ctx: LiveState, seq: string): Pick<LiveState, 'cursor' | 'resets'> =>
  ({ cursor: seq, resets: ctx.cursor === null ? ctx.resets + 1 : ctx.resets });

const idsOf = (change: ChangeItem) => [change.entityId, ...change.taskIds];

const changeAdded = (ctx: LiveState, change: ChangeItem, at: number): LiveState => {
  const changedAt = Date.parse(change.at);
  const stamp = Number.isNaN(changedAt) ? at : Math.min(at, changedAt);
  const ids = idsOf(change);
  return {
    ...ctx,
    ...adopt(ctx, change.seq),
    agents: change.actorKind === 'agent' && at - stamp < AGENT_WINDOW_MS ? mark(ctx.agents, AGENT_WINDOW_MS, [...ids, change.projectId], at, stamp) : ctx.agents,
  };
};

export const createLiveStore = (): LiveStore => {
  const store = createStore({
    context: initial,
    on: {
      startRequested: (ctx) => (ctx.phase === 'idle' || ctx.phase === 'stopped' ? connect({ ...ctx, failures: 0 }) : ctx),

      stopRequested: (ctx) => ({ ...ctx, phase: 'idle' as const, retryAt: null, pollAt: null }),

      visibilityChanged: (ctx, event: { visible: boolean; at: number }) => {
        if (!event.visible) return { ...ctx, hiddenAt: ctx.hiddenAt ?? event.at };
        const shown = { ...ctx, hiddenAt: null };
        if (ctx.phase === 'paused') return connect({ ...shown, failures: 0, cursor: null });
        if (ctx.phase === 'polling') return connect({ ...shown, failures: 0 });
        return shown;
      },

      streamOpened: (ctx, event: { seq: string }) =>
        STREAMING.has(ctx.phase) ? { ...ctx, ...adopt(ctx, event.seq), phase: 'live' as const, failures: 0, retryAt: null } : ctx,

      streamFailed: (ctx, event: { closed: boolean; at: number }) => {
        if (!STREAMING.has(ctx.phase)) return ctx;
        const failures = ctx.failures + 1;
        if (failures >= FALLBACK_AFTER_FAILURES) return { ...ctx, phase: 'polling' as const, failures, retryAt: null, pollAt: event.at };
        return { ...ctx, phase: 'reconnecting' as const, failures, retryAt: event.closed ? event.at + retryDelay(failures) : null };
      },

      retryRequested: (ctx) => (ctx.phase === 'reconnecting' && ctx.retryAt !== null ? connect(ctx) : ctx),

      changeAdded: (ctx, event: { change: ChangeItem; at: number }) =>
        RUNNING.has(ctx.phase) ? changeAdded(ctx, event.change, event.at) : ctx,

      remoteChangeConfirmed: (ctx, event: { change: ChangeItem; at: number }) =>
        RUNNING.has(ctx.phase) ? { ...ctx, touched: mark(ctx.touched, HIGHLIGHT_WINDOW_MS, idsOf(event.change), event.at) } : ctx,

      cursorMoved: (ctx, event: { seq: string }) =>
        RUNNING.has(ctx.phase) ? { ...ctx, cursor: event.seq, resets: ctx.resets + 1 } : ctx,

      pollSucceeded: (ctx, event: { seq: string; at: number }) =>
        ctx.phase === 'polling' ? { ...ctx, ...adopt(ctx, event.seq), pollAt: event.at + POLL_INTERVAL_MS } : ctx,

      pollFailed: (ctx, event: { at: number }) =>
        ctx.phase === 'polling' ? { ...ctx, pollAt: event.at + POLL_INTERVAL_MS } : ctx,

      pauseRequested: (ctx, event: { at: number }) =>
        RUNNING.has(ctx.phase) && ctx.hiddenAt !== null && event.at - ctx.hiddenAt >= PAUSE_GRACE_MS
          ? { ...ctx, phase: 'paused' as const, retryAt: null, pollAt: null }
          : ctx,

      presenceExpiryRequested: (ctx, event: { at: number }) => expire(ctx, event.at),

      accessRemoved: (ctx) => ({ ...ctx, phase: 'stopped' as const, retryAt: null, pollAt: null }),
    },
  });

  return {
    send: (event) => {
      store.send(event);
    },
    subscribe: (listener) => {
      const subscription = store.subscribe(() => {
        listener();
      });
      return () => {
        subscription.unsubscribe();
      };
    },
    getState: () => store.getSnapshot().context,
  };
};

export const streamKeyOf = (state: LiveState): number | null =>
  state.phase === 'connecting' || state.phase === 'live' || (state.phase === 'reconnecting' && state.retryAt === null) ? state.attempt : null;

export const isRunning = (phase: LivePhase): boolean => RUNNING.has(phase);

export const nextExpiryOf = (state: LiveState): number | null => {
  const due = [
    ...[...state.touched.values()].map((at) => at + HIGHLIGHT_WINDOW_MS),
    ...[...state.agents.values()].map((at) => at + AGENT_WINDOW_MS),
  ];
  return due.length === 0 ? null : Math.min(...due);
};
