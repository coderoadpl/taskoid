import { describe, expect, it, vi } from 'vitest';
import type { LiveEvent } from '@taskoid/contract';

import { openLiveStream, type LiveEventSource } from './live.js';
import { changeInvalidates, liveInvalidates, liveResetInvalidates } from './queries.js';

class FakeSource implements LiveEventSource {
  readonly listeners = new Map<string, (event: MessageEvent) => void>();
  onerror: ((event: Event) => void) | null = null;
  readyState = 0;
  closed = false;
  constructor(readonly url: string) {}
  addEventListener(type: string, listener: (event: MessageEvent) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
  emit(type: string, data: string) {
    this.listeners.get(type)?.(new MessageEvent(type, { data }));
  }
  fail(readyState: number) {
    this.readyState = readyState;
    this.onerror?.(new Event('error'));
  }
}

const open = (since?: string) => {
  const sources: FakeSource[] = [];
  const events: LiveEvent[] = [];
  const errors: string[] = [];
  const stream = openLiveStream(
    { baseUrl: 'https://acme.example.test', since, create: (url) => {
      const source = new FakeSource(url);
      sources.push(source);
      return source;
    } },
    { onEvent: (event) => events.push(event), onError: (state) => errors.push(state) },
  );
  const source = sources[0];
  if (source === undefined) throw new Error('no source opened');
  return { stream, source, events, errors };
};

const change = { seq: '5', entityType: 'task', entityId: 'tsk_5', action: 'task.update', at: '2026-11-30T10:00:00.000Z', actorId: null, actorKind: 'agent', requestId: null, projectId: null, taskIds: [] };

describe('openLiveStream', () => {
  it('opens one stream on the events path, resuming after since', () => {
    expect(open().source.url).toBe('https://acme.example.test/api/v1/events/stream');
    expect(open('42').source.url).toBe('https://acme.example.test/api/v1/events/stream?since=42');
    expect([...open().source.listeners.keys()]).toEqual(['ready', 'change', 'reset', 'revoked']);
  });

  it('parses every named event against the contract', () => {
    const live = open();
    live.source.emit('ready', '{"seq":"4"}');
    live.source.emit('change', JSON.stringify(change));
    live.source.emit('reset', '{"seq":"2"}');
    expect(live.events).toEqual([
      { event: 'ready', data: { seq: '4' } },
      { event: 'change', data: change },
      { event: 'reset', data: { seq: '2' } },
    ]);
  });

  it('turns a frame that breaks the contract into a reset at the last good sequence', () => {
    const live = open('3');
    live.source.emit('change', 'not json');
    live.source.emit('ready', '{"seq":"7"}');
    live.source.emit('change', JSON.stringify({ ...change, seq: 'x' }));
    expect(live.events).toEqual([
      { event: 'reset', data: { seq: '3' } },
      { event: 'ready', data: { seq: '7' } },
      { event: 'reset', data: { seq: '7' } },
    ]);
    const fresh = open();
    fresh.source.emit('change', '{}');
    expect(fresh.events).toEqual([{ event: 'reset', data: { seq: '0' } }]);
  });

  it('closes on revoked and ignores anything after it', () => {
    const live = open();
    live.source.emit('revoked', '{"reason":"unauthorized"}');
    live.source.emit('change', JSON.stringify(change));
    live.source.fail(0);
    expect(live.source.closed).toBe(true);
    expect(live.events).toEqual([{ event: 'revoked', data: { reason: 'unauthorized' } }]);
    expect(live.errors).toEqual([]);
  });

  it('reports a browser retry as retrying and a refused stream as closed', () => {
    const live = open();
    live.source.fail(0);
    expect(live.errors).toEqual(['retrying']);
    expect(live.source.closed).toBe(false);
    live.source.fail(2);
    expect(live.errors).toEqual(['retrying', 'closed']);
    live.source.fail(2);
    expect(live.errors).toEqual(['retrying', 'closed']);
  });

  it('closes the source on request and drops late frames', () => {
    const live = open();
    live.stream.close();
    live.source.emit('ready', '{"seq":"1"}');
    expect(live.source.closed).toBe(true);
    expect(live.events).toEqual([]);
  });

  it('uses the browser EventSource with credentials by default', () => {
    const created = vi.fn();
    vi.stubGlobal('EventSource', class {
      readyState = 0;
      onerror = null;
      constructor(url: string, init: EventSourceInit) {
        created(url, init);
      }
      addEventListener() {}
      close() {}
    });
    openLiveStream({ baseUrl: '' }, { onEvent: () => {}, onError: () => {} });
    expect(created).toHaveBeenCalledExactlyOnceWith('/api/v1/events/stream', { withCredentials: true });
    vi.unstubAllGlobals();
  });
});

describe('changeInvalidates', () => {
  const keys = (entityType: string) => changeInvalidates(entityType).map((filter) => filter.queryKey);

  it('refreshes task reads, epic progress, project counts and the audit feeds for a task change', () => {
    expect(keys('task')).toEqual([['tasks'], ['epics'], ['projects', 'all'], ['overview'], ['portfolio'], ['audit']]);
  });

  it('maps every audited entity type to the reads it can stale', () => {
    expect(keys('comment')).toEqual([['tasks'], ['audit']]);
    expect(keys('task_relation')).toEqual([['tasks'], ['overview'], ['portfolio'], ['audit']]);
    expect(keys('epic')).toEqual([['epics'], ['tasks'], ['overview'], ['portfolio'], ['audit']]);
    expect(keys('label')).toEqual([['labels'], ['tasks'], ['audit']]);
    expect(keys('project')).toEqual([['projects', 'all'], ['statuses'], ['sections'], ['tasks'], ['epics'], ['overview'], ['portfolio'], ['audit']]);
    expect(keys('status')).toEqual([['statuses'], ['tasks'], ['projects', 'all'], ['epics'], ['overview'], ['portfolio'], ['audit']]);
    expect(keys('section')).toEqual([['sections'], ['tasks'], ['audit']]);
    expect(keys('work_log')).toEqual([['worklogs'], ['overview'], ['portfolio'], ['audit']]);
    expect(keys('actor')).toEqual([['workspace'], ['me'], ['tasks'], ['audit']]);
    expect(keys('workspace')).toEqual([['workspace'], ['me'], ['tenants'], ['audit']]);
  });

  it('refreshes everything for an entity type it does not know', () => {
    expect(changeInvalidates('constructor')).toEqual(liveResetInvalidates());
    expect(liveResetInvalidates()).toEqual([{ queryKey: [] }]);
  });

  it('merges a batch of entity types into one deduplicated filter list', () => {
    expect(liveInvalidates(['task', 'comment', 'task']).map((filter) => filter.queryKey)).toEqual([['tasks'], ['epics'], ['projects', 'all'], ['overview'], ['portfolio'], ['audit']]);
    expect(liveInvalidates(['task', 'constructor'])).toEqual(liveResetInvalidates());
    expect(liveInvalidates('all')).toEqual(liveResetInvalidates());
  });
});
