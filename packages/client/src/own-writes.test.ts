import { describe, expect, it } from 'vitest';
import { type ChangeItem } from '@taskoid/contract';

import { OWN_WRITE_WINDOW_MS, createOwnWrites } from './own-writes.js';

const ME = 'act_01kc000000e008000000000001';
const TASK = 'tsk_01kc000000e008000000000001';
const OTHER_TASK = 'tsk_01kc000000e008000000000002';
const NEW_TASK = 'tsk_01kc000000e008000000000003';
const COMMENT = 'cmt_01kc000000e008000000000001';

const change = (entityId: string, overrides: Partial<ChangeItem> = {}): ChangeItem => ({
  seq: '1', entityType: 'task', entityId, action: 'task.update', at: '2026-11-30T10:00:00.000Z',
  actorId: ME, actorKind: 'human', projectId: null, taskIds: [], ...overrides,
});

const harness = () => {
  let clock = 1_000;
  const requests: string[] = [];
  let release: (() => void) | null = null;
  const inner: typeof fetch = async (input, init) => {
    requests.push(`${init?.method ?? 'GET'} ${String(input)}`);
    if (String(input).endsWith('/hold')) await new Promise<void>((resolve) => { release = resolve; });
    return new Response(JSON.stringify({ ok: true, data: { task: { id: NEW_TASK } } }));
  };
  const own = createOwnWrites(() => clock, inner);
  return {
    own, requests,
    advance: (ms: number) => { clock += ms; },
    release: () => release?.(),
  };
};

describe('own writes', () => {
  it('claims a change only when this tab wrote the entity as the same actor, within the window', async () => {
    const tab = harness();
    await tab.own.fetch(`/api/v1/tasks/${TASK}`, { method: 'PATCH', body: JSON.stringify({ title: 'x' }) });
    expect(tab.own.isOwn(change(TASK), ME)).toBe(true);
    expect(tab.own.isOwn(change(OTHER_TASK), ME)).toBe(false);
    expect(tab.own.isOwn(change(TASK, { actorId: 'act_01kc000000e008000000000009' }), ME)).toBe(false);
    expect(tab.own.isOwn(change(TASK), null)).toBe(false);
    tab.advance(OWN_WRITE_WINDOW_MS - 1);
    expect(tab.own.isOwn(change(TASK), ME)).toBe(true);
    tab.advance(1);
    expect(tab.own.isOwn(change(TASK), ME)).toBe(false);
  });

  it('learns a created id from the response and a comment through its task', async () => {
    const tab = harness();
    await tab.own.fetch('/api/v1/tasks', { method: 'POST', body: JSON.stringify({ title: 'New' }) });
    expect(tab.own.isOwn(change(NEW_TASK), ME)).toBe(true);
    await tab.own.fetch(`/api/v1/tasks/${OTHER_TASK}/comments`, { method: 'POST', body: '{"body":"hi"}' });
    expect(tab.own.isOwn(change(COMMENT, { entityType: 'comment', taskIds: [OTHER_TASK] }), ME)).toBe(true);
  });

  it('claims a same-actor change while one of its writes is still in flight', async () => {
    const tab = harness();
    const pending = tab.own.fetch('/api/v1/hold', { method: 'POST', body: '{}' });
    await Promise.resolve();
    expect(tab.own.isOwn(change(OTHER_TASK), ME)).toBe(true);
    tab.release();
    await pending;
    expect(tab.own.isOwn(change(OTHER_TASK), ME)).toBe(false);
  });

  it('passes reads through without recording them', async () => {
    const tab = harness();
    await tab.own.fetch(`/api/v1/tasks/${TASK}`);
    await tab.own.fetch(new URL(`https://acme.example.test/api/v1/tasks/${TASK}`), { method: 'HEAD' });
    expect(tab.requests).toHaveLength(2);
    expect(tab.own.isOwn(change(TASK), ME)).toBe(false);
    expect(tab.own.isOwn(change(NEW_TASK), ME)).toBe(false);
  });
});
