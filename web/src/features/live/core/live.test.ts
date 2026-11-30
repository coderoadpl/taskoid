import { describe, expect, it } from 'vitest';
import { type ChangeItem, type LiveEvent } from '@taskoid/contract';

import {
  AGENT_WINDOW_MS, FALLBACK_AFTER_FAILURES, HIGHLIGHT_WINDOW_MS, INVALIDATE_BATCH_MS, PAUSE_GRACE_MS, POLL_INTERVAL_MS,
  createLiveCore, retryDelay, type LiveCoreDeps, type LiveGateway, type LivePoll,
} from './index.js';

const actor = 'act_01h00000000000000000000001';
const project = 'prj_01h00000000000000000000001';

const change = (seq: number, overrides: Partial<ChangeItem> = {}): ChangeItem => ({
  seq: String(seq), entityType: 'task', entityId: `tsk_${seq}`, action: 'task.update', at: '2026-11-30T10:00:00.000Z',
  actorId: actor, actorKind: 'human', requestId: null, projectId: project, taskIds: [], ...overrides,
});

interface OpenStream {
  readonly since: string | null;
  emit(event: LiveEvent): void;
  fail(state: 'retrying' | 'closed'): void;
  closed: boolean;
}

const harness = (polls: LivePoll[] = [], isOwn: LiveCoreDeps['isOwn'] = async (change) => change.actorId === 'act_01h0000000000000000000000m') => {
  let clock = 1_000_000;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const streams: OpenStream[] = [];
  const pollCalls: (string | null)[] = [];
  const invalidated: (readonly string[] | 'all')[] = [];
  const gateway: LiveGateway = {
    open: (since, handlers) => {
      const stream: OpenStream = {
        since, closed: false,
        emit: (event) => handlers.onEvent(event),
        fail: (state) => handlers.onError(state),
      };
      streams.push(stream);
      return { close: () => { stream.closed = true; } };
    },
    poll: (since) => {
      pollCalls.push(since);
      return Promise.resolve(polls.shift() ?? { kind: 'failed' });
    },
  };
  const core = createLiveCore({
    gateway,
    invalidate: (types) => invalidated.push(types),
    now: () => clock,
    setTimer: (ms, run) => {
      const timer = { at: clock + ms, run, live: true };
      timers.push(timer);
      return () => { timer.live = false; };
    },
    isOwn,
  });
  const advance = async (ms: number) => {
    const until = clock + ms;
    for (;;) {
      const next = timers.filter((timer) => timer.live && timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      clock = next.at;
      next.live = false;
      next.run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    clock = until;
  };
  const last = () => {
    const stream = streams.at(-1);
    if (stream === undefined) throw new Error('no stream opened');
    return stream;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  return { core, gateway, streams, pollCalls, invalidated, advance, last, settle, now: () => clock };
};

describe('live island core', () => {
  it('opens one stream on start and goes live on ready', () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.core.send({ type: 'startRequested' });
    expect(live.streams).toHaveLength(1);
    expect(live.last().since).toBeNull();
    expect(live.core.liveSelectors.phase()).toBe('connecting');
    live.last().emit({ event: 'ready', data: { seq: '7' } });
    expect(live.core.liveSelectors.phase()).toBe('live');
    expect(live.core.liveSelectors.cursor()).toBe('7');
  });

  it('batches the entity types of a burst into one invalidation and advances the cursor', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '1' } });
    await live.advance(INVALIDATE_BATCH_MS);
    live.last().emit({ event: 'change', data: change(2) });
    live.last().emit({ event: 'change', data: change(3, { entityType: 'label', entityId: 'lbl_3' }) });
    live.last().emit({ event: 'change', data: change(4) });
    expect(live.invalidated).toEqual(['all']);
    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual(['all', ['task', 'label']]);
    expect(live.core.liveSelectors.cursor()).toBe('4');
  });

  it('refetches everything on a reset and keeps streaming from the new cursor', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '9' } });
    live.last().emit({ event: 'change', data: change(10) });
    live.last().emit({ event: 'reset', data: { seq: '4' } });
    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual(['all']);
    expect(live.core.liveSelectors.cursor()).toBe('4');
    expect(live.streams).toHaveLength(1);
  });

  it('lets the browser retry a dropped stream, then reopens after the cursor with backoff when it is refused', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '5' } });
    live.last().fail('retrying');
    expect(live.core.liveSelectors.phase()).toBe('reconnecting');
    expect(live.streams).toHaveLength(1);
    live.last().emit({ event: 'ready', data: { seq: '6' } });
    expect(live.core.liveSelectors.phase()).toBe('live');

    live.last().fail('closed');
    expect(live.last().closed).toBe(true);
    expect(live.core.liveSelectors.phase()).toBe('reconnecting');
    await live.advance(retryDelay(1) - 1);
    expect(live.streams).toHaveLength(1);
    await live.advance(1);
    expect(live.streams).toHaveLength(2);
    expect(live.last().since).toBe('6');
    expect(live.core.liveSelectors.phase()).toBe('connecting');
  });

  it('doubles the backoff up to its cap', () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(retryDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
  });

  it('falls back to polling the change feed after repeated failures, every interval', async () => {
    const live = harness([
      { kind: 'ok', items: [], nextSeq: '3', hasMore: false },
      { kind: 'ok', items: [change(4)], nextSeq: '5', hasMore: true },
      { kind: 'ok', items: [change(6, { entityType: 'comment', entityId: 'cmt_6' })], nextSeq: '6', hasMore: false },
    ]);
    live.core.send({ type: 'startRequested' });
    for (let failure = 1; failure < FALLBACK_AFTER_FAILURES; failure += 1) {
      live.last().fail('closed');
      await live.advance(retryDelay(failure));
    }
    live.last().fail('closed');
    expect(live.core.liveSelectors.phase()).toBe('polling');
    expect(live.streams.every((stream) => stream.closed)).toBe(true);
    await live.advance(0);
    expect(live.pollCalls).toEqual([null]);
    expect(live.core.liveSelectors.cursor()).toBe('3');
    await live.advance(POLL_INTERVAL_MS - 1);
    expect(live.pollCalls).toEqual([null]);
    await live.advance(1);
    expect(live.pollCalls).toEqual([null, '3', '5']);
    expect(live.core.liveSelectors.cursor()).toBe('6');
    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual(['all', ['task', 'comment']]);
    expect(live.streams).toHaveLength(FALLBACK_AFTER_FAILURES);
  });

  it('keeps polling after a failed poll and refetches everything when the cursor expired', async () => {
    const live = harness([{ kind: 'failed' }, { kind: 'expired', seq: '2' }]);
    live.core.send({ type: 'startRequested' });
    for (let failure = 1; failure <= FALLBACK_AFTER_FAILURES; failure += 1) {
      live.last().fail('retrying');
    }
    await live.advance(0);
    expect(live.pollCalls).toHaveLength(1);
    await live.advance(POLL_INTERVAL_MS + INVALIDATE_BATCH_MS);
    expect(live.pollCalls).toHaveLength(2);
    expect(live.core.liveSelectors.cursor()).toBe('2');
    expect(live.invalidated).toEqual(['all']);
  });

  it('stops for good when access is revoked on the stream or the poll', async () => {
    const streamed = harness();
    streamed.core.send({ type: 'startRequested' });
    streamed.last().emit({ event: 'revoked', data: { reason: 'forbidden' } });
    expect(streamed.core.liveSelectors.phase()).toBe('stopped');
    expect(streamed.last().closed).toBe(true);
    await streamed.advance(AGENT_WINDOW_MS);
    expect(streamed.streams).toHaveLength(1);
    expect(streamed.invalidated).toEqual(['all']);

    const polled = harness([{ kind: 'denied' }]);
    polled.core.send({ type: 'startRequested' });
    for (let failure = 1; failure <= FALLBACK_AFTER_FAILURES; failure += 1) polled.last().fail('retrying');
    await polled.advance(POLL_INTERVAL_MS * 3);
    expect(polled.core.liveSelectors.phase()).toBe('stopped');
    expect(polled.pollCalls).toHaveLength(1);
  });

  it('pauses after the tab stays hidden past the grace period and resumes from the head with a full refetch', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '5' } });
    live.core.send({ type: 'visibilityChanged', visible: false, at: live.now() });
    live.core.send({ type: 'visibilityChanged', visible: true, at: live.now() + 10 });
    await live.advance(PAUSE_GRACE_MS);
    expect(live.core.liveSelectors.phase()).toBe('live');

    live.core.send({ type: 'visibilityChanged', visible: false, at: live.now() });
    await live.advance(PAUSE_GRACE_MS - 1);
    expect(live.core.liveSelectors.phase()).toBe('live');
    await live.advance(1);
    expect(live.core.liveSelectors.phase()).toBe('paused');
    expect(live.last().closed).toBe(true);

    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual(['all']);
    live.core.send({ type: 'visibilityChanged', visible: true, at: live.now() });
    expect(live.streams).toHaveLength(2);
    expect(live.last().since).toBeNull();
    live.last().emit({ event: 'ready', data: { seq: '12' } });
    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual(['all', 'all']);
  });

  it('gives the stream another chance when a polling tab becomes visible again', async () => {
    const live = harness([{ kind: 'ok', items: [], nextSeq: '8', hasMore: false }]);
    live.core.send({ type: 'startRequested' });
    for (let failure = 1; failure <= FALLBACK_AFTER_FAILURES; failure += 1) live.last().fail('retrying');
    await live.advance(0);
    live.core.send({ type: 'visibilityChanged', visible: true, at: live.now() });
    expect(live.core.liveSelectors.phase()).toBe('connecting');
    expect(live.last().since).toBe('8');
    expect(live.last().closed).toBe(false);
  });

  it('closes everything on stop and starts again on request', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().fail('closed');
    live.core.send({ type: 'stopRequested' });
    expect(live.last().closed).toBe(true);
    await live.advance(retryDelay(FALLBACK_AFTER_FAILURES * 10));
    expect(live.streams).toHaveLength(1);
    live.core.send({ type: 'startRequested' });
    expect(live.streams).toHaveLength(2);
  });

  it('ignores frames from a stream it already replaced', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    const first = live.last();
    first.fail('closed');
    await live.advance(retryDelay(1));
    first.emit({ event: 'change', data: change(3) });
    first.fail('closed');
    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual([]);
    expect(live.core.liveSelectors.phase()).toBe('connecting');
  });

  it('highlights changes by others for a moment and marks agent work on the entity and its project for a minute', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '1' } });
    const at = live.now();
    live.last().emit({ event: 'change', data: change(2, { actorKind: 'agent' }) });
    live.last().emit({ event: 'change', data: change(3, { actorId: 'act_01h0000000000000000000000m' }) });
    await live.settle();
    const selectors = live.core.liveSelectors;
    expect([selectors.touchedAt('tsk_2'), selectors.agentActive('tsk_2'), selectors.agentActive(project)]).toEqual([at, true, true]);
    expect([selectors.touchedAt(project), selectors.touchedAt('tsk_3'), selectors.agentActive('tsk_3')]).toEqual([null, null, false]);

    await live.advance(HIGHLIGHT_WINDOW_MS - 1);
    expect(selectors.touchedAt('tsk_2')).toBe(at);
    await live.advance(1);
    expect([selectors.touchedAt('tsk_2'), selectors.agentActive('tsk_2')]).toEqual([null, true]);

    await live.advance(AGENT_WINDOW_MS / 2);
    live.last().emit({ event: 'change', data: change(4, { actorKind: 'agent', entityId: 'tsk_4', projectId: null }) });
    await live.advance(AGENT_WINDOW_MS / 2 - HIGHLIGHT_WINDOW_MS);
    expect([selectors.agentActive('tsk_2'), selectors.agentActive(project), selectors.agentActive('tsk_4')]).toEqual([false, false, true]);
    await live.advance(AGENT_WINDOW_MS / 2 + HIGHLIGHT_WINDOW_MS - 1);
    expect(selectors.agentActive('tsk_4')).toBe(true);
    await live.advance(1);
    expect(selectors.agentActive('tsk_4')).toBe(false);
  });

  it('advances the cursor at once and flashes a change only after it is confirmed as not this tab\'s write', async () => {
    const answers: { resolve: (own: boolean) => void; reject: (error: Error) => void }[] = [];
    const live = harness([], () => new Promise<boolean>((resolve, reject) => {
      answers.push({ resolve, reject });
    }));
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '1' } });
    const at = live.now();
    live.last().emit({ event: 'change', data: change(2) });
    live.last().emit({ event: 'change', data: change(3) });
    live.last().emit({ event: 'change', data: change(4) });
    const selectors = live.core.liveSelectors;
    expect([selectors.cursor(), selectors.touchedAt('tsk_2'), selectors.touchedAt('tsk_3')]).toEqual(['4', null, null]);
    await live.advance(50);
    answers[0]?.resolve(true);
    answers[1]?.resolve(false);
    answers[2]?.reject(new Error('lookup failed'));
    await live.settle();
    expect([selectors.touchedAt('tsk_2'), selectors.touchedAt('tsk_3'), selectors.touchedAt('tsk_4')]).toEqual([null, at + 50, at + 50]);
  });

  it('refetches everything once when it adopts its first cursor, from the stream or the first poll, and never on a reconnect', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '5' } });
    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual(['all']);
    live.last().fail('closed');
    await live.advance(retryDelay(1));
    live.last().emit({ event: 'ready', data: { seq: '6' } });
    await live.advance(INVALIDATE_BATCH_MS);
    expect(live.invalidated).toEqual(['all']);

    const polled = harness([{ kind: 'ok', items: [], nextSeq: '3', hasMore: false }, { kind: 'ok', items: [], nextSeq: '3', hasMore: false }]);
    polled.core.send({ type: 'startRequested' });
    for (let failure = 1; failure <= FALLBACK_AFTER_FAILURES; failure += 1) polled.last().fail('retrying');
    await polled.advance(INVALIDATE_BATCH_MS);
    expect(polled.invalidated).toEqual(['all']);
    await polled.advance(POLL_INTERVAL_MS + INVALIDATE_BATCH_MS);
    expect(polled.pollCalls).toEqual([null, '3']);
    expect(polled.invalidated).toEqual(['all']);
  });

  it('marks the tasks behind a comment or relation change, flashing them and showing agent work on them', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '1' } });
    const at = live.now();
    live.last().emit({ event: 'change', data: change(2, { entityType: 'comment', entityId: 'cmt_2', taskIds: ['tsk_a'] }) });
    live.last().emit({ event: 'change', data: change(3, { entityType: 'task_relation', entityId: 'rel_3', actorKind: 'agent', taskIds: ['tsk_b', 'tsk_c'] }) });
    await live.settle();
    const selectors = live.core.liveSelectors;
    expect(['tsk_a', 'tsk_b', 'tsk_c', 'cmt_2'].map(selectors.touchedAt)).toEqual([at, at, at, at]);
    expect(['tsk_a', 'tsk_b', 'tsk_c', 'rel_3'].map(selectors.agentActive)).toEqual([false, true, true, true]);
  });

  it('dates agent work from the change itself and skips a change already older than the agent window', async () => {
    const live = harness();
    live.core.send({ type: 'startRequested' });
    live.last().emit({ event: 'ready', data: { seq: '1' } });
    const ago = (ms: number) => new Date(live.now() - ms).toISOString();
    live.last().emit({ event: 'change', data: change(2, { actorKind: 'agent', entityId: 'tsk_recent', projectId: null, at: ago(AGENT_WINDOW_MS - 10_000) }) });
    live.last().emit({ event: 'change', data: change(3, { actorKind: 'agent', entityId: 'tsk_stale', projectId: null, at: ago(AGENT_WINDOW_MS) }) });
    await live.settle();
    const selectors = live.core.liveSelectors;
    expect([selectors.agentActive('tsk_recent'), selectors.agentActive('tsk_stale'), selectors.touchedAt('tsk_stale')]).toEqual([true, false, live.now()]);
    await live.advance(10_000 - 1);
    expect(selectors.agentActive('tsk_recent')).toBe(true);
    await live.advance(1);
    expect(selectors.agentActive('tsk_recent')).toBe(false);
  });

  it('treats a stream that cannot even be opened as a refused one', async () => {
    const live = harness([{ kind: 'ok', items: [], nextSeq: '1', hasMore: false }]);
    const open = live.gateway.open;
    live.gateway.open = () => {
      throw new Error('EventSource is not defined');
    };
    live.core.send({ type: 'startRequested' });
    await live.advance(0);
    expect(live.core.liveSelectors.phase()).toBe('reconnecting');
    await live.advance(retryDelay(1) + retryDelay(2));
    expect(live.core.liveSelectors.phase()).toBe('polling');
    live.gateway.open = open;
  });

  it('notifies subscribers on every state change', () => {
    const live = harness();
    let calls = 0;
    const unsubscribe = live.core.subscribe(() => { calls += 1; });
    live.core.send({ type: 'startRequested' });
    unsubscribe();
    live.core.send({ type: 'stopRequested' });
    expect(calls).toBe(1);
  });
});
