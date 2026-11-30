import { type ChangeItem, type LiveEvent } from '@taskoid/contract';

import { type LiveIslandEvent } from './events.js';
import { PAUSE_GRACE_MS, createLiveStore, isRunning, nextExpiryOf, streamKeyOf, type LivePhase, type LiveState } from './store.js';

export type { LiveIslandEvent } from './events.js';
export { AGENT_WINDOW_MS, FALLBACK_AFTER_FAILURES, HIGHLIGHT_WINDOW_MS, PAUSE_GRACE_MS, POLL_INTERVAL_MS, retryDelay, type LivePhase } from './store.js';

export const INVALIDATE_BATCH_MS = 100;
const POLL_PAGES_PER_TICK = 10;

export type LivePoll =
  | { readonly kind: 'ok'; readonly items: readonly ChangeItem[]; readonly nextSeq: string; readonly hasMore: boolean }
  | { readonly kind: 'expired'; readonly seq: string }
  | { readonly kind: 'denied' }
  | { readonly kind: 'failed' };

export interface LiveGateway {
  open(since: string | null, handlers: {
    onEvent(event: LiveEvent): void;
    onError(state: 'retrying' | 'closed'): void;
  }): { close(): void };
  poll(since: string | null): Promise<LivePoll>;
}

export interface LiveCoreDeps {
  readonly gateway: LiveGateway;
  invalidate(entityTypes: readonly string[] | 'all'): void;
  now(): number;
  setTimer(ms: number, run: () => void): () => void;
  isOwn(change: ChangeItem): Promise<boolean>;
}

export interface LiveSelectors {
  phase(): LivePhase;
  cursor(): string | null;
  touchedAt(id: string): number | null;
  agentActive(id: string): boolean;
}

export interface LiveCore {
  send(event: LiveIslandEvent): void;
  subscribe(listener: () => void): () => void;
  readonly liveSelectors: LiveSelectors;
}

interface Timer {
  readonly due: number;
  readonly cancel: () => void;
}

export const createLiveCore = (deps: LiveCoreDeps): LiveCore => {
  const store = createLiveStore();
  const timers = new Map<'retry' | 'poll' | 'pause' | 'expiry', Timer>();
  let stream: { readonly key: number; readonly close: () => void } | null = null;
  let polling = false;
  let pending: Set<string> | 'all' | null = null;
  let flushCancel: (() => void) | null = null;
  let resets = 0;

  const flush = () => {
    const batch = pending;
    pending = null;
    flushCancel = null;
    if (batch !== null) deps.invalidate(batch === 'all' ? 'all' : [...batch]);
  };

  const queue = (entityType: string | 'all') => {
    if (entityType === 'all') pending = 'all';
    else if (pending === null) pending = new Set([entityType]);
    else if (pending !== 'all') pending.add(entityType);
    flushCancel ??= deps.setTimer(INVALIDATE_BATCH_MS, flush);
  };

  const send = (event: LiveIslandEvent) => {
    store.send(event);
  };

  const added = (change: ChangeItem) => {
    queue(change.entityType);
    send({ type: 'changeAdded', change, at: deps.now() });
    void deps.isOwn(change).catch(() => false).then((own) => {
      if (!own) send({ type: 'remoteChangeConfirmed', change, at: deps.now() });
    });
  };

  const handleStreamEvent = (event: LiveEvent) => {
    if (event.event === 'ready') send({ type: 'streamOpened', seq: event.data.seq });
    else if (event.event === 'change') added(event.data);
    else if (event.event === 'reset') send({ type: 'cursorMoved', seq: event.data.seq });
    else {
      queue('all');
      send({ type: 'accessRemoved' });
    }
  };

  const syncStream = (state: LiveState) => {
    const key = streamKeyOf(state);
    if (stream?.key === key) return;
    stream?.close();
    stream = null;
    if (key === null) return;
    const fail = (closed: boolean) => {
      if (stream?.key === key) send({ type: 'streamFailed', closed, at: deps.now() });
    };
    stream = { key, close: () => undefined };
    try {
      const handle = deps.gateway.open(state.cursor, {
        onEvent: (event) => {
          if (stream?.key === key) handleStreamEvent(event);
        },
        onError: (failure) => {
          fail(failure === 'closed');
        },
      });
      stream = { key, close: handle.close };
    } catch {
      deps.setTimer(0, () => {
        fail(true);
      });
    }
  };

  const pollOnce = async () => {
    let cursor = store.getState().cursor;
    for (let page = 0; page < POLL_PAGES_PER_TICK; page += 1) {
      const result = await deps.gateway.poll(cursor);
      if (store.getState().phase !== 'polling') return;
      if (result.kind === 'denied') {
        queue('all');
        send({ type: 'accessRemoved' });
        return;
      }
      if (result.kind === 'failed') {
        send({ type: 'pollFailed', at: deps.now() });
        return;
      }
      if (result.kind === 'expired') {
        send({ type: 'cursorMoved', seq: result.seq });
        cursor = result.seq;
        break;
      }
      for (const change of result.items) added(change);
      cursor = result.nextSeq;
      if (!result.hasMore) break;
    }
    send({ type: 'pollSucceeded', seq: cursor ?? '0', at: deps.now() });
  };

  const syncTimer = (name: 'retry' | 'poll' | 'pause' | 'expiry', due: number | null, fire: () => void) => {
    const current = timers.get(name);
    if (current?.due === due) return;
    current?.cancel();
    timers.delete(name);
    if (due === null) return;
    timers.set(name, { due, cancel: deps.setTimer(Math.max(0, due - deps.now()), () => {
      timers.delete(name);
      fire();
    }) });
  };

  const reconcile = () => {
    const state = store.getState();
    if (state.resets !== resets) {
      resets = state.resets;
      queue('all');
    }
    syncStream(state);
    syncTimer('retry', state.phase === 'reconnecting' ? state.retryAt : null, () => {
      send({ type: 'retryRequested' });
    });
    syncTimer('poll', state.phase === 'polling' && !polling ? state.pollAt : null, () => {
      polling = true;
      void pollOnce().catch(() => {
        send({ type: 'pollFailed', at: deps.now() });
      }).finally(() => {
        polling = false;
        reconcile();
      });
    });
    syncTimer('pause', isRunning(state.phase) && state.hiddenAt !== null ? state.hiddenAt + PAUSE_GRACE_MS : null, () => {
      send({ type: 'pauseRequested', at: deps.now() });
    });
    syncTimer('expiry', nextExpiryOf(state), () => {
      send({ type: 'presenceExpiryRequested', at: deps.now() });
    });
  };

  store.subscribe(reconcile);

  return {
    send,
    subscribe: (listener) => store.subscribe(listener),
    liveSelectors: {
      phase: () => store.getState().phase,
      cursor: () => store.getState().cursor,
      touchedAt: (id) => store.getState().touched.get(id) ?? null,
      agentActive: (id) => store.getState().agents.has(id),
    },
  };
};
