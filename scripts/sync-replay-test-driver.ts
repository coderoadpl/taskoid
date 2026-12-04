import assert from 'node:assert/strict';
import { createApiClient, createSyncClient, createSyncTransport, type SyncState, type SyncStore } from '@taskoid/client';
import { API_PATHS, type SyncSnapshot } from '@taskoid/contract';
import type { Result } from '@taskoid/domain';

const value = <T>(result: Result<T, unknown>): T => {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
};

const localStore = (): SyncStore => {
  let state: SyncState = { confirmed: null, pending: [] };
  let settled = Promise.resolve();
  return {
    read: async () => structuredClone(state),
    update: async (_key, change) => { state = structuredClone(change(structuredClone(state))); },
    withSyncLock: (_key, run) => {
      const result = settled.then(run);
      settled = result.then(() => undefined, () => undefined);
      return result;
    },
  };
};

export const exerciseSyncReplay = async ({ seed, workspace, taskId, taskVersion, ownerActorId, agentActorId, serve, expireCursor, authoritative }: {
  seed: number;
  workspace: string;
  taskId: string;
  taskVersion: number;
  ownerActorId: string;
  agentActorId: string;
  serve: typeof fetch;
  expireCursor(): Promise<void>;
  authoritative(): Promise<SyncSnapshot>;
}) => {
  let randomState = seed;
  const choose = (count: number) => {
    randomState ^= randomState << 13;
    randomState ^= randomState >>> 17;
    randomState ^= randomState << 5;
    return (randomState >>> 0) % count;
  };
  const origin = 'https://sync-fixture.example.test';
  const scope = { origin, workspaceId: workspace, accountId: 'owner' };
  const ownerAuthorization = 'Bearer fixture-owner';
  const agent = createApiClient({ baseUrl: origin, fetchImpl: serve, headers: () => ({ authorization: 'Bearer fixture-sync-agent', 'x-tenant': workspace, 'Taskoid-Source': 'mcp' }) });
  const expectedComments = new Map<string, string>();
  const keys: string[] = [];
  const unique = (suffix: string) => {
    const id = `sync-${seed}-${suffix}`;
    keys.push(id);
    return id;
  };

  const peer = (deviceId: string) => {
    let mode: 'connected' | 'offline' | 'lose_response' = 'connected';
    const expired: string[] = [];
    const lost: string[] = [];
    const recovered: string[] = [];
    let disconnects = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      if (mode === 'offline') {
        disconnects++;
        throw new TypeError('Fixture disconnected before sending');
      }
      const request = new Request(input, init);
      const response = await serve(request);
      const url = new URL(request.url);
      const key = request.headers.get('Idempotency-Key');
      if (url.pathname === API_PATHS.changes && response.status === 410) expired.push(url.searchParams.get('since') ?? '');
      if (key !== null && response.ok) {
        if (response.headers.get('Idempotent-Replayed') === 'true') recovered.push(key);
        if (mode === 'lose_response') {
          mode = 'offline';
          disconnects++;
          lost.push(key);
          throw new TypeError('Fixture disconnected after the server committed');
        }
      }
      return response;
    };
    const store = localStore();
    const receiptBinding = crypto.randomUUID();
    const openClient = () => createSyncClient(store, createSyncTransport(scope, {
      workspaceSlug: workspace, authorization: ownerAuthorization, fetchImpl, receiptBinding,
    }), () => 1_000);
    let client = openClient();
    return { get client() { return client; }, expired, lost, recovered, disconnects: () => disconnects,
      connect: (next: typeof mode) => { mode = next; },
      restart: () => { client = openClient(); },
      add: async (suffix: string) => {
        const id = unique(`${deviceId}-${suffix}`);
        expectedComments.set(id, ownerActorId);
        await client.enqueue({ id, type: 'addComment', deviceId, taskId, input: { body: id } });
        return id;
      },
    };
  };
  const addAgent = async (suffix: string) => {
    const id = unique(`agent-${suffix}`);
    expectedComments.set(id, agentActorId);
    value(await agent.addComment(taskId, { body: id }, false, undefined, id));
    return id;
  };

  const left = peer('left');
  const right = peer('right');
  const from = value(await left.client.sync());
  assert.equal(value(await right.client.sync()), from);
  await right.add('queued-before-reset');
  const lost = await left.add('queued-before-reset');
  left.connect('offline');
  assert.equal((await left.client.sync()).ok, false);
  assert.equal((await left.client.read()).pending[0]?.state, 'queued');
  const agentWhileOffline = await addAgent('while-disconnected');
  await expireCursor();
  left.connect('lose_response');
  assert.equal((await left.client.sync()).ok, false);
  assert.deepEqual(left.expired, [from]);
  assert.deepEqual(left.lost, [lost]);
  const interrupted = await left.client.read();
  assert.equal(interrupted.pending[0]?.state, 'attempted');
  assert.equal(interrupted.pending[0].firstAttemptAt, 1_000);
  assert.deepEqual(interrupted.pending[0].command, { id: lost, type: 'addComment', deviceId: 'left', taskId, input: { body: lost } });
  assert.equal(interrupted.confirmed?.seq, String(BigInt(from) + 2n));
  assert.deepEqual(interrupted.confirmed.snapshot.comments.map(({ body }) => body), [agentWhileOffline]);
  const previous = left.client;
  left.restart();
  assert.notEqual(left.client, previous);
  assert.deepEqual(await left.client.read(), { confirmed: null, pending: interrupted.pending });
  left.connect('connected');
  assert.equal(value(await left.client.sync()), String(BigInt(from) + 3n));
  assert.deepEqual(left.recovered, [lost]);
  value(await right.client.sync());
  assert.deepEqual(right.expired, [from]);

  const title = `Edited offline, seed ${seed}`;
  await left.client.enqueue({ id: unique('left-edit'), type: 'updateTask', deviceId: 'left', taskId, ifMatch: `"${taskVersion}"`, input: { title } });
  for (let step = 0; step < 8; step++) {
    for (const actor of [left, right]) if (choose(3) !== 0) await actor.add(`step-${step}`);
    if (choose(2) === 0) await addAgent(`step-${step}`);
    const actor = choose(2) === 0 ? left : right;
    const connection = choose(4);
    actor.connect(connection === 0 ? 'offline' : connection === 1 ? 'lose_response' : 'connected');
    const disconnects = actor.disconnects();
    const result = await actor.client.sync();
    assert.equal(result.ok, actor.disconnects() === disconnects, JSON.stringify(result));
    if (!result.ok && result.error.phase === 'replay') assert.equal(result.error.issue.kind, 'retry');
  }
  left.connect('connected');
  right.connect('connected');
  value(await left.client.sync());
  const rightSeq = value(await right.client.sync());
  const leftSeq = value(await left.client.sync());
  const settled = await authoritative();
  assert.equal(leftSeq, settled.seq);
  assert.equal(rightSeq, settled.seq);
  for (const actor of [left, right]) {
    assert.deepEqual(actor.lost, actor.recovered);
    assert.deepEqual(await actor.client.read(), { pending: [], confirmed: settled });
  }
  assert.equal(settled.snapshot.comments.length, expectedComments.size);
  assert.deepEqual(new Map(settled.snapshot.comments.map(({ body, authorActorId }) => [body, authorActorId])), expectedComments);
  const task = settled.snapshot.tasks.find(({ id }) => id === taskId);
  assert.ok(task);
  assert.equal(task.title, title);

  const editAfterRestart = { type: 'updateTask', id: unique('left-edit-restart'), deviceId: 'left', taskId,
    ifMatch: `"${task.version}"`, input: { title: `Restarted offline edit, seed ${seed}` } } as const;
  await left.client.enqueue(editAfterRestart);
  left.connect('lose_response');
  assert.equal((await left.client.sync()).ok, false);
  assert.equal(left.lost.at(-1), editAfterRestart.id);
  const uncertain = (await left.client.read()).pending;
  assert.equal(uncertain.length, 1);
  assert.equal(uncertain[0]?.state, 'attempted');
  assert.equal(uncertain[0].firstAttemptAt, 1_000);
  assert.deepEqual(uncertain[0].command, editAfterRestart);
  left.restart();
  assert.deepEqual(await left.client.read(), { confirmed: null, pending: uncertain });
  left.connect('connected');
  const editedSeq = String(BigInt(settled.seq) + 1n);
  assert.equal(value(await left.client.sync()), editedSeq);
  assert.equal(value(await right.client.sync()), editedSeq);
  assert.deepEqual(left.recovered, left.lost);
  const edited = await authoritative();
  for (const actor of [left, right]) assert.deepEqual(await actor.client.read(), { pending: [], confirmed: edited });
  const editedTask = edited.snapshot.tasks.find(({ id }) => id === taskId);
  assert.equal(editedTask?.title, editAfterRestart.input.title);
  assert.equal(editedTask.version, task.version + 1);
  return { start: from, keys };
};
