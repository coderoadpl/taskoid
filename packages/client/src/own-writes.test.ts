import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ChangeItem } from '@taskoid/contract';

import { OWN_WRITE_SETTLE_MS, OWN_WRITE_WINDOW_MS, createOwnWrites } from './own-writes.js';

const ME = 'act_01kc000000e008000000000001';
const TASK = 'tsk_01kc000000e008000000000001';

const change = (requestId: string | null, overrides: Partial<ChangeItem> = {}): ChangeItem => ({
  seq: '1', entityType: 'task', entityId: TASK, action: 'task.update', at: '2026-11-30T10:00:00.000Z',
  actorId: ME, actorKind: 'human', requestId, projectId: null, taskIds: [], ...overrides,
});

const harness = () => {
  let clock = 1_000;
  let issued = 0;
  const requests: string[] = [];
  const held: (() => void)[] = [];
  const inner: typeof fetch = async (input, init) => {
    requests.push(`${init?.method ?? 'GET'} ${String(input)}`);
    issued += 1;
    const requestId = `req-${String(issued)}`;
    if (String(input).endsWith('/hold')) await new Promise<void>((resolve) => { held.push(resolve); });
    if (String(input).endsWith('/offline')) throw new TypeError('Failed to fetch');
    return new Response('{"ok":true}', { headers: { 'x-request-id': requestId } });
  };
  const own = createOwnWrites(() => clock, inner);
  return {
    own, requests,
    advance: (ms: number) => { clock += ms; },
    release: () => { for (const resolve of held.splice(0)) resolve(); },
  };
};

describe('own writes', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('claims only the change its own write request made, within the window', async () => {
    const tab = harness();
    await tab.own.fetch(`/api/v1/tasks/${TASK}`, { method: 'PATCH', body: JSON.stringify({ title: 'x' }) });
    expect(await tab.own.isOwn(change('req-1'))).toBe(true);
    expect(await tab.own.isOwn(change('req-from-another-tab'))).toBe(false);
    expect(await tab.own.isOwn(change(null))).toBe(false);
    tab.advance(OWN_WRITE_WINDOW_MS - 1);
    expect(await tab.own.isOwn(change('req-1'))).toBe(true);
    tab.advance(1);
    expect(await tab.own.isOwn(change('req-1'))).toBe(false);
  });

  it('treats the same account writing the same entity from elsewhere as remote', async () => {
    const tab = harness();
    await tab.own.fetch(`/api/v1/tasks/${TASK}`, { method: 'PATCH', body: '{}' });
    expect(await tab.own.isOwn(change('req-cli', { entityId: TASK, actorId: ME }))).toBe(false);
  });

  it('settles a change that arrives before its write answered once that write answers', async () => {
    const tab = harness();
    const pending = tab.own.fetch('/api/v1/hold', { method: 'POST', body: '{}' });
    const mine = tab.own.isOwn(change('req-1'));
    const remote = tab.own.isOwn(change('req-elsewhere'));
    tab.release();
    await pending;
    expect(await mine).toBe(true);
    expect(await remote).toBe(false);
  });

  it('gives up on a stalled unrelated write so a remote change is not held back', async () => {
    vi.useFakeTimers();
    const tab = harness();
    void tab.own.fetch('/api/v1/hold', { method: 'POST', body: '{}' });
    let verdict: boolean | undefined;
    void tab.own.isOwn(change('req-cli')).then((own) => { verdict = own; });
    await vi.advanceTimersByTimeAsync(OWN_WRITE_SETTLE_MS - 1);
    expect(verdict).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(verdict).toBe(false);
    tab.release();
  });

  it('stops waiting on a write that failed without an answer', async () => {
    const tab = harness();
    await expect(tab.own.fetch('/api/v1/offline', { method: 'POST' })).rejects.toThrow('Failed to fetch');
    expect(await tab.own.isOwn(change('req-1'))).toBe(false);
  });

  it('passes reads through without recording them', async () => {
    const tab = harness();
    await tab.own.fetch(`/api/v1/tasks/${TASK}`);
    await tab.own.fetch(new URL(`https://acme.example.test/api/v1/tasks/${TASK}`), { method: 'HEAD' });
    expect(tab.requests).toHaveLength(2);
    expect(await tab.own.isOwn(change('req-1'))).toBe(false);
    expect(await tab.own.isOwn(change('req-2'))).toBe(false);
  });
});
