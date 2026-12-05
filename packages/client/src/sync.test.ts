import { describe, expect, it, vi } from 'vitest';
import type { SyncSnapshot } from '@taskoid/contract';
import { appError, err, ok } from '@taskoid/domain';
import { createSyncClient, createSyncTransport, type SyncCommand, type SyncScope, type SyncState, type SyncStore, type SyncTransport } from './sync.js';

const scope = { origin: 'https://sync.example.test', accountId: 'owner', workspaceId: 'one' };
const taskId = 'tsk_01j0000000e008000000000000';
const comment = (id: string): SyncCommand => ({ type: 'addComment', id, deviceId: 'device', taskId, input: { body: id } });
const edit: SyncCommand = { type: 'updateTask', id: 'edit', deviceId: 'device', taskId, ifMatch: '"3"', input: { title: ' Exact text ' } };
const snapshot = (seq = '1'): SyncSnapshot => ({ seq, snapshot: {
  workspace: null, projects: [], statuses: [], sections: [], labels: [], tasks: [], epics: [], comments: [], taskRelations: [],
} });

const broadSnapshot = (): SyncSnapshot => ({ ...snapshot(), snapshot: { ...snapshot().snapshot, workspace: {
  id: 'wsp_01j0000000e008000000000000', slug: 'one', name: 'One', locale: 'en', timezone: 'UTC', weekStart: 1,
  createdAt: '2026-12-01T10:00:00.000Z',
} } });

const memoryStore = (): SyncStore => {
  const state = new Map<string, SyncState>();
  const locks = new Map<string, Promise<void>>();
  const read = (key: string) => structuredClone(state.get(key) ?? { confirmed: null, pending: [] });
  return {
    read: async (key) => read(key),
    update: async (key, change) => { state.set(key, structuredClone(change(read(key)))); },
    withSyncLock: (key, run) => {
      const result = (locks.get(key) ?? Promise.resolve()).then(run);
      const completed = result.then(() => undefined, () => undefined);
      locks.set(key, completed);
      return result.finally(() => { if (locks.get(key) === completed) locks.delete(key); });
    },
  };
};

const transport = (boundScope: SyncScope = scope, receiptBinding = crypto.randomUUID()) => ({
  scope: boundScope,
  receiptBinding,
  verifyScope: vi.fn<SyncTransport['verifyScope']>(async () => ok(undefined)),
  snapshot: vi.fn<SyncTransport['snapshot']>(async () => ok(snapshot())),
  changes: vi.fn<SyncTransport['changes']>(async (since) => ok({ items: [], nextSeq: since, hasMore: false })),
  send: vi.fn<SyncTransport['send']>(async () => ok(undefined)),
});

const offline = appError('internal', 'Connection lost');
const key = JSON.stringify([scope.origin, scope.accountId, scope.workspaceId]);
const superseded = err({ phase: 'superseded' });
const rejectionIssue = (code: Parameters<typeof appError>[0]) => ({ kind: 'rejected' as const, error: appError(code, 'Sync command rejected') });
const rejectedEdit = (code: Parameters<typeof appError>[0]) => err({ phase: 'replay', commandId: edit.id, issue: rejectionIssue(code) });

const barrier = () => {
  let open: () => void = () => { throw new Error('Barrier was not initialized'); };
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
};

describe('sync replay', () => {
  it('partitions a shared store by canonical origin, account and workspace and rejects duplicate pending ids', async () => {
    const store = memoryStore();
    const primary = createSyncClient(store, transport());
    await primary.enqueue(comment('same'));
    await expect(primary.enqueue(comment('same'))).rejects.toThrow('already queued');
    for (const otherScope of [
      { ...scope, origin: 'https://other.example.test' }, { ...scope, accountId: 'other' }, { ...scope, workspaceId: 'other' },
    ]) {
      const other = createSyncClient(store, transport(otherScope));
      expect(await other.read()).toEqual({ confirmed: null, pending: [] });
      await other.enqueue(comment('same'));
      expect(await other.sync()).toEqual(ok('1'));
    }
    const canonical = createSyncClient(store, transport({ ...scope, origin: 'https://SYNC.example.test:443/' }));
    expect(await canonical.read()).toEqual({ confirmed: null, pending: [{ state: 'queued', command: comment('same') }] });
  });

  it('hides stored data until the new credential binding installs its own projection', async () => {
    const store = memoryStore();
    const broad = transport();
    const first = createSyncClient(store, broad);
    broad.snapshot.mockResolvedValue(ok(broadSnapshot()));
    expect(await first.sync()).toEqual(ok('1'));
    await first.enqueue(edit);

    const narrow = transport();
    const second = createSyncClient(store, narrow);
    const entered = barrier();
    const release = barrier();
    narrow.snapshot.mockImplementationOnce(async () => { entered.open(); await release.wait; return ok(snapshot()); });
    expect(await second.read()).toEqual({ confirmed: null, pending: [{ state: 'queued', command: edit }] });
    narrow.verifyScope.mockResolvedValueOnce(err(offline));
    expect((await second.sync()).ok).toBe(false);
    expect((await second.read()).confirmed).toBeNull();
    const opening = second.sync();
    await entered.wait;
    expect(narrow.verifyScope).toHaveBeenCalledTimes(2);
    expect((await second.read()).confirmed).toBeNull();
    release.open();
    expect(await opening).toEqual(ok('1'));
    expect((await second.read()).confirmed).toEqual(snapshot());
    expect((await first.read()).confirmed).toBeNull();
  });

  it('replaces an established projection at the same sequence and keeps it through a transient disconnect', async () => {
    const net = transport();
    const client = createSyncClient(memoryStore(), net);
    net.snapshot.mockResolvedValueOnce(ok(broadSnapshot()));
    expect(await client.sync()).toEqual(ok('1'));
    expect((await client.read()).confirmed).toEqual(broadSnapshot());
    net.verifyScope.mockResolvedValueOnce(err(offline));
    expect((await client.sync()).ok).toBe(false);
    expect((await client.read()).confirmed).toEqual(broadSnapshot());
    expect(await client.sync()).toEqual(ok('1'));
    expect((await client.read()).confirmed).toEqual(snapshot());
    expect(net.changes).not.toHaveBeenCalled();
  });

  it('keeps the previous projection visible until a routine commit and publishes the new marker at commit', async () => {
    const store = memoryStore();
    const net = transport();
    const client = createSyncClient(store, net);
    net.snapshot.mockResolvedValueOnce(ok(broadSnapshot())).mockResolvedValueOnce(ok(snapshot('2')));
    expect(await client.sync()).toEqual(ok('1'));
    const committing = barrier();
    const commit = barrier();
    const committed = barrier();
    const finish = barrier();
    const update = store.update;
    vi.spyOn(store, 'update').mockImplementationOnce(async (scopeKey, change) => {
      committing.open();
      await commit.wait;
      await update(scopeKey, change);
      committed.open();
      await finish.wait;
    });
    const refreshing = client.sync();
    await committing.wait;
    expect((await client.read()).confirmed).toEqual(broadSnapshot());

    const captured = barrier();
    const releaseRead = barrier();
    const read = store.read;
    vi.spyOn(store, 'read').mockImplementationOnce(async (scopeKey) => {
      const previous = await read(scopeKey);
      captured.open();
      await releaseRead.wait;
      return previous;
    });
    const reading = client.read();
    await captured.wait;
    commit.open();
    await committed.wait;
    expect((await client.read()).confirmed).toEqual(snapshot('2'));
    releaseRead.open();
    expect((await reading).confirmed).toBeNull();
    finish.open();
    expect(await refreshing).toEqual(ok('2'));
  });

  it.each(['unauthorized', 'workspace_not_found', 'insufficient_scope'] as const)('clears the confirmed projection on %s and keeps pending work', async (code) => {
    const net = transport();
    const client = createSyncClient(memoryStore(), net);
    net.snapshot.mockResolvedValueOnce(ok(broadSnapshot()));
    expect(await client.sync()).toEqual(ok('1'));
    await client.enqueue(edit);
    const denied = appError(code, 'Access removed');
    const deniedOperation = code === 'insufficient_scope' ? net.snapshot : net.verifyScope;
    deniedOperation.mockResolvedValueOnce(err(denied));
    expect(await client.sync()).toEqual(err({ phase: 'read', error: denied }));
    expect(await client.read()).toEqual({ confirmed: null, pending: [{ state: 'queued', command: edit }] });
    expect(net.send).not.toHaveBeenCalled();
  });

  it.each(['verifyScope', 'snapshot'] as const)('physically clears a previous runtime’s projection on cold %s denial', async (step) => {
    const store = memoryStore();
    const original = transport();
    const first = createSyncClient(store, original);
    original.snapshot.mockResolvedValueOnce(ok(broadSnapshot()));
    expect(await first.sync()).toEqual(ok('1'));
    await first.enqueue(edit);

    const reconnect = transport(scope, original.receiptBinding);
    const cold = createSyncClient(store, reconnect);
    expect((await store.read(key)).confirmed).toEqual(broadSnapshot());
    expect((await cold.read()).confirmed).toBeNull();
    const denied = appError('forbidden', 'Workspace access ended');
    reconnect[step].mockResolvedValueOnce(err(denied));
    expect(await cold.sync()).toEqual(err({ phase: 'read', error: denied }));
    expect(await store.read(key)).toEqual({ confirmed: null, pending: [{ state: 'queued', command: edit }] });
    expect((await first.read()).confirmed).toBeNull();
    expect(reconnect.send).not.toHaveBeenCalled();
  });

  it.each([
    ['verifyScope', 'workspace_not_found', true], ['snapshot', 'insufficient_scope', true], ['snapshot', 'internal', false],
  ] as const)('settles an older %s result (%s) before the newest reset authorizes', async (step, code, clearsProjection) => {
    const store = memoryStore();
    const original = transport();
    const first = createSyncClient(store, original);
    original.snapshot.mockResolvedValueOnce(ok(broadSnapshot()));
    expect(await first.sync()).toEqual(ok('1'));
    await first.enqueue(edit);

    const entered = barrier();
    const release = barrier();
    original[step].mockImplementationOnce(async () => {
      entered.open();
      await release.wait;
      return err(appError(code, 'Fixture read failure'));
    });
    const reading = first.sync();
    await entered.wait;
    const next = transport();
    const latest = createSyncClient(store, next);
    const skipped = latest.sync(true);
    next.verifyScope.mockImplementationOnce(async () => {
      expect(await store.read(key)).toMatchObject({
        confirmed: clearsProjection ? null : broadSnapshot(), pending: [{ state: 'queued', command: edit }],
      });
      return ok(undefined);
    });
    next.snapshot.mockResolvedValue(ok(snapshot('2')));
    const resetting = latest.sync(true);
    expect((await first.read()).confirmed).toBeNull();
    expect(next.verifyScope).not.toHaveBeenCalled();
    release.open();
    expect(await reading).toEqual(superseded);
    expect(await skipped).toEqual(superseded);
    expect(await resetting).toEqual(ok('2'));
    expect(next.verifyScope).toHaveBeenCalledTimes(1);
    expect(original.send).not.toHaveBeenCalled();
    expect(next.send).toHaveBeenCalledExactlyOnceWith(edit);
    expect(await latest.read()).toEqual({ confirmed: snapshot('2'), pending: [] });
  });

  it.each(['forbidden', 'not_found', 'insufficient_scope'] as const)('keeps the projection and outbox after a task write returns %s but snapshot access remains', async (code) => {
    const net = transport();
    const store = memoryStore();
    const client = createSyncClient(store, net, () => 100);
    net.snapshot.mockResolvedValue(ok(broadSnapshot()));
    await client.enqueue(edit);
    await client.enqueue(comment('later'));
    const denied = appError(code, 'Task write not allowed');
    net.send.mockResolvedValueOnce(err(denied));
    const issue = rejectionIssue(code);
    expect(await client.sync()).toEqual(err({ phase: 'replay', commandId: edit.id, issue }));
    expect(net.snapshot).toHaveBeenCalledTimes(2);
    expect(net.send).toHaveBeenCalledExactlyOnceWith(edit);
    expect(await client.read()).toEqual({ confirmed: broadSnapshot(), pending: [
      { state: 'blocked', command: edit, firstAttemptAt: 100, issue }, { state: 'queued', command: comment('later') },
    ] });
    expect((await store.read(key)).confirmed).toEqual(broadSnapshot());
  });

  it('clears the projection if access ends during replay without discarding the attempted write', async () => {
    const net = transport();
    const client = createSyncClient(memoryStore(), net);
    net.snapshot.mockResolvedValue(ok(broadSnapshot()));
    await client.enqueue(edit);
    await client.enqueue(comment('later'));
    const denied = appError('unauthorized', 'Session ended');
    net.send.mockResolvedValueOnce(err(denied));
    expect(await client.sync()).toEqual(err({ phase: 'replay', commandId: edit.id, issue: { kind: 'retry', error: denied } }));
    const state = await client.read();
    expect(state.confirmed).toBeNull();
    expect(state.pending).toMatchObject([{ state: 'attempted', command: edit }, { state: 'queued', command: comment('later') }]);
    expect(net.send).toHaveBeenCalledExactlyOnceWith(edit);
  });

  it.each([
    ['workspace_not_found', true, true], ['unauthorized', true, false], ['auth_required', true, false],
    ['forbidden', false, true], ['precondition_failed', false, true], ['internal', false, false],
  ] as const)('settles a dispatched write returning %s after reset without sending later commands', async (code, clearsProjection, terminal) => {
    const store = memoryStore();
    const net = transport();
    const first = createSyncClient(store, net, () => 100);
    net.snapshot.mockResolvedValue(ok(broadSnapshot()));
    await first.enqueue(edit);
    await first.enqueue(comment('later'));
    const sending = barrier();
    const finishSend = barrier();
    net.send.mockImplementationOnce(async () => {
      sending.open();
      await finishSend.wait;
      return err({ ...appError(code, 'Fixture response prose', { diagnostic: 'sample metadata' }), transportInfo: 'sample context' });
    });
    const flushing = first.sync();
    await sending.wait;
    expect((await first.read()).confirmed).toEqual(broadSnapshot());

    const next = transport(scope, net.receiptBinding);
    const latest = createSyncClient(store, next, () => 101);
    next.verifyScope.mockResolvedValueOnce(err(offline));
    const resetting = latest.sync(true);
    expect((await first.read()).confirmed).toBeNull();
    finishSend.open();
    expect(await flushing).toEqual(terminal ? rejectedEdit(code) : superseded);
    expect(await resetting).toEqual(err({ phase: 'read', error: offline }));
    const head = terminal
      ? { state: 'blocked', command: edit, firstAttemptAt: 100, issue: rejectionIssue(code) }
      : { state: 'attempted', command: edit, firstAttemptAt: 100, receiptBinding: net.receiptBinding };
    const pending = [head, { state: 'queued', command: comment('later') }];
    const stored = await store.read(key);
    expect(stored.confirmed).toEqual(clearsProjection ? null : broadSnapshot());
    expect(stored.pending).toEqual(pending);
    expect(JSON.stringify(stored.pending)).not.toMatch(/Fixture response prose|sample metadata|sample context/);
    expect(await latest.read()).toEqual({ confirmed: null, pending });
    expect(net.send).toHaveBeenCalledExactlyOnceWith(edit);
    expect(net.snapshot).toHaveBeenCalledTimes(1);
    expect(next.send).not.toHaveBeenCalled();
    if (terminal) {
      expect(await latest.sync()).toEqual(rejectedEdit(code));
      expect(next.send).not.toHaveBeenCalled();
    }
  });

  it('hides the old projection on a reset signal even when the server is temporarily unreachable', async () => {
    const net = transport();
    const client = createSyncClient(memoryStore(), net);
    net.snapshot.mockResolvedValueOnce(ok(broadSnapshot()));
    expect(await client.sync()).toEqual(ok('1'));
    net.verifyScope.mockResolvedValueOnce(err(offline));
    expect((await client.sync(true)).ok).toBe(false);
    expect((await client.read()).confirmed).toBeNull();
  });

  it('hides a shared projection before the lock is free, even for an in-flight read, and saves an in-flight acknowledgment', async () => {
    const store = memoryStore();
    const net = transport();
    const first = createSyncClient(store, net);
    expect(await first.sync()).toEqual(ok('1'));
    await first.enqueue(edit);
    await first.enqueue(comment('later'));
    const sending = barrier();
    const finishSend = barrier();
    net.send.mockImplementationOnce(async () => { sending.open(); await finishSend.wait; return ok(undefined); });
    const flushing = first.sync();
    await sending.wait;

    const captured = barrier();
    const finishRead = barrier();
    const storeRead = store.read;
    vi.spyOn(store, 'read').mockImplementationOnce(async (scopeKey) => {
      const previous = await storeRead(scopeKey);
      captured.open();
      await finishRead.wait;
      return previous;
    });
    const reading = first.read();
    await captured.wait;
    const resetNet = transport();
    const other = createSyncClient(store, resetNet);
    resetNet.verifyScope.mockResolvedValueOnce(err(offline));
    const resetting = other.sync(true);
    expect(resetNet.verifyScope).not.toHaveBeenCalled();
    finishRead.open();
    expect((await reading).confirmed).toBeNull();
    expect((await first.read()).confirmed).toBeNull();
    finishSend.open();
    expect(await flushing).toEqual(superseded);
    expect(await resetting).toEqual(err({ phase: 'read', error: offline }));
    expect(await first.read()).toEqual({ confirmed: null, pending: [
      { state: 'acknowledged', command: edit }, { state: 'queued', command: comment('later') },
    ] });
    expect(net.send).toHaveBeenCalledExactlyOnceWith(edit);
    expect(net.snapshot).toHaveBeenCalledTimes(2);
    resetNet.snapshot.mockResolvedValue(ok(snapshot('2')));
    expect(await other.sync()).toEqual(ok('2'));
    expect(resetNet.send).toHaveBeenCalledExactlyOnceWith(comment('later'));
    expect(await other.read()).toEqual({ confirmed: snapshot('2'), pending: [] });
  });

  it('does not install a snapshot or prune acknowledgments when reset arrives before the store commit', async () => {
    const store = memoryStore();
    const net = transport();
    const first = createSyncClient(store, net);
    await first.enqueue(edit);
    const committing = barrier();
    const commit = barrier();
    const update = store.update;
    net.snapshot.mockResolvedValueOnce(ok(snapshot('2'))).mockImplementationOnce(async () => {
      vi.spyOn(store, 'update').mockImplementationOnce(async (scopeKey, change) => {
        committing.open();
        await commit.wait;
        await update(scopeKey, change);
      });
      return ok(snapshot('3'));
    });
    const flushing = first.sync();
    await committing.wait;
    const resetNet = transport();
    resetNet.verifyScope.mockResolvedValueOnce(err(offline));
    const other = createSyncClient(store, resetNet);
    const resetting = other.sync(true);
    expect((await first.read()).confirmed).toBeNull();
    commit.open();
    expect(await flushing).toEqual(superseded);
    expect(await resetting).toEqual(err({ phase: 'read', error: offline }));
    expect(await store.read(key)).toMatchObject({ confirmed: snapshot('2'), pending: [{ state: 'acknowledged', command: edit }] });
    resetNet.snapshot.mockResolvedValueOnce(ok(snapshot('4')));
    expect(await other.sync()).toEqual(ok('4'));
    expect(await other.read()).toEqual({ confirmed: snapshot('4'), pending: [] });
    expect(resetNet.send).not.toHaveBeenCalled();
  });

  it('does not dispatch a queued write if reset arrives after staging it but before the store resolves', async () => {
    const store = memoryStore();
    const net = transport();
    const first = createSyncClient(store, net);
    await first.enqueue(edit);
    const staged = barrier();
    const finishStage = barrier();
    const update = store.update;
    vi.spyOn(store, 'update').mockImplementation(async (scopeKey, change) => {
      await update(scopeKey, change);
      if ((await store.read(scopeKey)).pending[0]?.state === 'attempted') {
        staged.open();
        await finishStage.wait;
      }
    });
    const flushing = first.sync();
    await staged.wait;
    const resetNet = transport();
    resetNet.verifyScope.mockResolvedValueOnce(err(offline));
    const other = createSyncClient(store, resetNet);
    const resetting = other.sync(true);
    expect((await first.read()).confirmed).toBeNull();
    finishStage.open();
    expect(await flushing).toEqual(superseded);
    expect(await resetting).toEqual(err({ phase: 'read', error: offline }));
    expect(net.send).not.toHaveBeenCalled();
    expect(await other.read()).toEqual({ confirmed: null, pending: [{ state: 'queued', command: edit }] });
    expect(await other.sync()).toEqual(ok('1'));
    expect(resetNet.send).toHaveBeenCalledExactlyOnceWith(edit);
  });

  it('replays the exact attempted edit from a new runtime and transport with proven receipt continuity', async () => {
    const net = transport();
    const store = memoryStore();
    const client = createSyncClient(store, net, () => 100);
    await client.enqueue(edit);
    net.send.mockResolvedValueOnce(err(offline));
    expect(await client.sync()).toEqual(err({ phase: 'replay', commandId: edit.id, issue: { kind: 'retry', error: offline } }));
    const { pending } = await client.read();
    expect(pending).toEqual([{ state: 'attempted', command: edit, firstAttemptAt: 100, receiptBinding: net.receiptBinding }]);
    const reopenedNet = transport({ ...scope, origin: 'https://SYNC.example.test:443/' }, net.receiptBinding);
    const restarted = createSyncClient(store, reopenedNet, () => 101);
    expect(await restarted.read()).toEqual({ confirmed: null, pending });
    reopenedNet.send.mockImplementationOnce(async () => {
      expect((await restarted.read()).pending).toEqual(pending);
      return ok(undefined);
    });
    expect(await restarted.sync()).toEqual(ok('1'));
    expect(reopenedNet.send).toHaveBeenCalledExactlyOnceWith(edit);
    expect(await restarted.read()).toEqual({ confirmed: snapshot(), pending: [] });
  });

  it.each([['changed', 101, 'receipt_binding_changed'], ['expired and changed', 86_400_100, 'receipt_window_elapsed']] as const)
    ('blocks the recorded command when the binding is %s', async (_label, time, kind) => {
      const net = transport();
      const other = transport();
      const store = memoryStore();
      const client = createSyncClient(store, net, () => 100);
      await client.enqueue(edit);
      await client.enqueue(comment('later'));
      net.send.mockResolvedValueOnce(err(offline));
      expect((await client.sync()).ok).toBe(false);
      const rebound = createSyncClient(store, other, () => time);
      const issue = { kind };
      const blocked = err({ phase: 'replay', commandId: edit.id, issue });
      expect(await rebound.sync()).toEqual(blocked);
      expect(await client.sync()).toEqual(blocked);
      expect((await rebound.read()).pending).toEqual([
        { state: 'blocked', command: edit, firstAttemptAt: 100, issue }, { state: 'queued', command: comment('later') },
      ]);
      expect(other.send).not.toHaveBeenCalled();
      expect(net.send).toHaveBeenCalledExactlyOnceWith(edit);
    });

  it('does not assume a custom transport without an explicit binding has stable credentials', async () => {
    const { verifyScope, snapshot: getSnapshot, changes, send } = transport();
    const custom: SyncTransport = { scope, verifyScope, snapshot: getSnapshot, changes, send };
    const client = createSyncClient(memoryStore(), custom, () => 100);
    await client.enqueue(edit);
    send.mockResolvedValueOnce(err(offline));
    expect((await client.sync()).ok).toBe(false);
    const issue = { kind: 'receipt_binding_changed' };
    expect(await client.sync()).toEqual(err({ phase: 'replay', commandId: edit.id, issue }));
    expect((await client.read()).pending).toEqual([{ state: 'blocked', command: edit, firstAttemptAt: 100, issue }]);
    expect(send).toHaveBeenCalledExactlyOnceWith(edit);
  });

  it('keeps unsent work on refresh failure, never adopts a feed cursor, and preserves the exact original payload', async () => {
    const net = transport();
    const client = createSyncClient(memoryStore(), net);
    expect(await client.sync()).toEqual(ok('1'));
    const input = { ...edit, input: { title: ' Exact text ' } };
    await client.enqueue(input);
    input.input.title = 'Changed by caller';
    net.changes.mockResolvedValueOnce(ok({ items: [], nextSeq: '9', hasMore: true }));
    net.snapshot.mockResolvedValueOnce(err(offline));
    expect(await client.sync()).toEqual(err({ phase: 'read', error: offline }));
    expect(await client.read()).toEqual({ confirmed: snapshot(), pending: [{ state: 'queued', command: edit }] });
    expect(net.send).not.toHaveBeenCalled();
    net.changes.mockResolvedValueOnce(err(appError('cursor_expired', 'Reset', { nextSeq: '10' })));
    const entered = barrier();
    const release = barrier();
    net.snapshot.mockImplementationOnce(async () => { entered.open(); await release.wait; return ok(snapshot('11')); })
      .mockResolvedValueOnce(ok(snapshot('12')));
    net.send.mockImplementationOnce(async () => {
      expect(await client.read()).toMatchObject({ confirmed: snapshot('11'), pending: [{ state: 'attempted', command: edit }] });
      return ok(undefined);
    });
    const resetting = client.sync();
    await entered.wait;
    expect(await client.read()).toEqual({ confirmed: null, pending: [{ state: 'queued', command: edit }] });
    release.open();
    expect(await resetting).toEqual(ok('12'));
    expect(net.send).toHaveBeenCalledExactlyOnceWith(edit);
    expect(await client.read()).toEqual({ confirmed: snapshot('12'), pending: [] });
  });

  it.each(['cursor_expired', 'unauthorized'] as const)('runs an ordinary queued sync after the preceding sync handles %s', async (code) => {
    const store = memoryStore();
    const net = transport();
    const client = createSyncClient(store, net);
    expect(await client.sync()).toEqual(ok('1'));
    await client.enqueue(edit);
    const entered = barrier();
    const release = barrier();
    const failure = appError(code, 'Fixture feed failure');
    net.changes.mockImplementationOnce(async () => { entered.open(); await release.wait; return err(failure); });
    net.snapshot.mockResolvedValue(ok(snapshot('2')));
    const first = client.sync();
    await entered.wait;
    const queued = client.sync();
    release.open();
    expect(await first).toEqual(code === 'cursor_expired' ? ok('2') : err({ phase: 'read', error: failure }));
    expect(await queued).toEqual(ok('2'));
    expect(net.verifyScope).toHaveBeenCalledTimes(3);
    expect(net.send).toHaveBeenCalledExactlyOnceWith(edit);
    expect(await client.read()).toEqual({ confirmed: snapshot('2'), pending: [] });
  });

  it('serializes overlapping flushes of one store and allows enqueuing while a write is in flight', async () => {
    const net = transport();
    const store = memoryStore();
    const first = createSyncClient(store, net);
    const second = createSyncClient(store, net);
    const entered = barrier();
    const release = barrier();
    net.send.mockImplementationOnce(async () => { entered.open(); await release.wait; return ok(undefined); });
    await first.enqueue(comment('one'));
    const flushing = first.sync();
    await entered.wait;
    const overlapping = second.sync();
    await second.enqueue(comment('two'));
    expect(net.send).toHaveBeenCalledExactlyOnceWith(comment('one'));
    release.open();
    expect(await flushing).toEqual(ok('1'));
    expect(await overlapping).toEqual(ok('1'));
    expect(net.send.mock.calls).toEqual([[comment('one')], [comment('two')]]);
    expect((await second.read()).pending).toEqual([]);
  });

  it.each([86_400_000, -1])('blocks an ambiguous dispatch when the clock moves by %s ms', async (elapsed) => {
    const net = transport();
    const store = memoryStore();
    let now = 100;
    const first = createSyncClient(store, net, () => now);
    await first.enqueue(comment('ambiguous'));
    await first.enqueue(comment('untouched'));
    net.send.mockResolvedValueOnce(err(offline));
    expect(await first.sync()).toEqual(err({ phase: 'replay', commandId: 'ambiguous', issue: { kind: 'retry', error: offline } }));
    expect((await first.read()).pending).toMatchObject([{ state: 'attempted', firstAttemptAt: 100 }, { state: 'queued' }]);
    now += elapsed;
    const reopened = createSyncClient(store, net, () => now);
    expect(await reopened.sync()).toEqual(err({ phase: 'replay', commandId: 'ambiguous', issue: { kind: 'receipt_window_elapsed' } }));
    expect((await reopened.read()).pending).toMatchObject([{ state: 'blocked', command: comment('ambiguous') }, { state: 'queued', command: comment('untouched') }]);
    expect(net.send).toHaveBeenCalledExactlyOnceWith(comment('ambiguous'));
  });

  it.each([
    appError('precondition_failed', 'Version changed', { current: 4 }),
    appError('idempotency_key_reused', 'Key belongs to another request'),
    appError('conflict', 'Response expired', { reason: 'idempotency_receipt_retained' }),
  ])('stops at a rejected head and surfaces %j without changing the original inputs', async (rejection) => {
    const net = transport();
    const client = createSyncClient(memoryStore(), net);
    await client.enqueue(edit);
    await client.enqueue(comment('later'));
    net.send.mockResolvedValueOnce(err(appError('idempotency_in_progress', 'Busy'))).mockResolvedValueOnce(err(rejection));
    expect(await client.sync()).toMatchObject({ ok: false, error: { issue: { kind: 'retry' } } });
    const rejected = rejectedEdit(rejection.code);
    expect(await client.sync()).toEqual(rejected);
    expect(await client.sync()).toEqual(rejected);
    expect((await client.read()).pending).toMatchObject([{ state: 'blocked', command: edit }, { state: 'queued', command: comment('later') }]);
    expect(net.send.mock.calls).toEqual([[edit], [edit]]);
  });

  it('projects only local rejection diagnostics on cold read and normalizes storage on scope loss', async () => {
    const store = memoryStore();
    const error = { ...appError('precondition_failed', 'Legacy response prose', { diagnostic: 'sample metadata' }), extra: 'context' };
    await store.update(key, () => ({ confirmed: broadSnapshot(), pending: [
      { state: 'blocked', command: edit, firstAttemptAt: 100, issue: { kind: 'rejected', error } },
      { state: 'queued', command: comment('locally authored text') },
    ] }));
    const net = transport();
    const cold = createSyncClient(store, net);
    const expected = { confirmed: null, pending: [
      { state: 'blocked', command: edit, firstAttemptAt: 100, issue: rejectionIssue('precondition_failed') },
      { state: 'queued', command: comment('locally authored text') },
    ] };
    expect(await cold.read()).toEqual(expected);
    expect(net.verifyScope).not.toHaveBeenCalled();
    const denied = appError('unauthorized', 'Fixture scope loss');
    net.verifyScope.mockResolvedValueOnce(err(denied));
    expect(await cold.sync()).toEqual(err({ phase: 'read', error: denied }));
    expect(await store.read(key)).toEqual(expected);
    expect(await cold.read()).toEqual(expected);
    expect(net.send).not.toHaveBeenCalled();
  });

  it('keeps an acknowledged overlay until a replacement snapshot can commit', async () => {
    const net = transport();
    const store = memoryStore();
    const client = createSyncClient(store, net);
    await client.enqueue(comment('done'));
    net.snapshot.mockResolvedValueOnce(ok(snapshot())).mockResolvedValueOnce(err(offline));
    expect(await client.sync()).toEqual(err({ phase: 'read', error: offline }));
    expect(await client.read()).toEqual({ confirmed: snapshot(), pending: [{ state: 'acknowledged', command: comment('done') }] });
    const reopened = createSyncClient(store, net);
    net.snapshot.mockResolvedValueOnce(ok(snapshot('2')));
    expect(await reopened.sync()).toEqual(ok('2'));
    expect(await reopened.read()).toEqual({ confirmed: snapshot('2'), pending: [] });
    expect(net.send).toHaveBeenCalledExactlyOnceWith(comment('done'));
  });

  it('allows HTTP only on explicit loopback development origins', () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const options = { workspaceSlug: 'one', authorization: 'Bearer fixture-one', fetchImpl };
    for (const origin of ['http://localhost:9691', 'http://127.0.0.1:9691', 'http://[::1]:9691', scope.origin]) {
      expect(createSyncTransport({ ...scope, origin }, options).scope.origin).toBe(origin);
    }
    expect(() => createSyncTransport({ ...scope, origin: 'http://sync.example.test' }, options)).toThrow('requires HTTPS');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('binds immutable credentials to the selected origin and rejects a different resolved principal before replay', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => Response.json({ ok: true, data: {
      userId: 'other', email: 'other@example.test', name: 'Other', emailVerified: true, tenant: { id: 'one', slug: 'one', name: 'One', staffRole: 'owner', memberId: null },
    } }));
    const supplied = { workspaceSlug: 'one', authorization: 'Bearer fixture-one', fetchImpl };
    const mutableScope = { ...scope };
    const client = createSyncClient(memoryStore(), createSyncTransport(mutableScope, supplied));
    supplied.authorization = 'Bearer fixture-other';
    supplied.workspaceSlug = 'other';
    mutableScope.origin = 'https://other.example.test';
    await client.enqueue(comment('queued'));
    expect(await client.sync()).toMatchObject({ ok: false, error: { phase: 'read', error: { code: 'forbidden' } } });
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith('https://sync.example.test/api/me', expect.objectContaining({
      headers: { authorization: 'Bearer fixture-one', 'x-tenant': 'one' }, credentials: 'omit', redirect: 'error',
    }));
    expect((await client.read()).pending).toEqual([{ state: 'queued', command: comment('queued') }]);
  });
});
