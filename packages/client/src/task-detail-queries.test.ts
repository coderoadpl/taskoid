import { decodeAuditCursor, taskToWire } from '@taskoid/contract';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/query-core';
import { describe, expect, it, vi } from 'vitest';

import { createApiClient } from './http.js';
import {
  addCommentMutation,
  auditInvalidates,
  auditScopes,
  completeTaskMutation,
  deleteCommentMutation,
  deleteTaskMutation,
  editCommentMutation,
  reopenTaskMutation,
  restoreTaskMutation,
  revertAuditMutation,
  taskAuditQuery,
  taskQuery,
  tasksQueries,
  updateTaskMutation,
  type MutationDescriptor,
} from './queries.js';

const task = taskToWire(taskFixture());
const comment = {
  id: 'cmt_01jd0000000000000000000000', taskId: task.id, kind: 'note', body: 'Hi', authorActorId: task.createdByActorId,
  createdAt: '2026-07-03T00:00:00.000Z', editedAt: null, deletedAt: null, version: 2,
};
const event = (seq: number, entityType: string, entityId: string) => ({
  id: `aud_01jd00000000000000000000${String(seq).padStart(2, '0')}`, tenantId: 't1', seq: String(seq), at: '2026-07-03T00:00:00.000Z',
  actorUserId: 'u1', actorId: null, tokenId: null, sessionId: null, host: null, source: 'web', requestId: 'r', idempotencyKey: null,
  planId: null, entityType, entityId, action: `${entityType}.update`, changes: [], revertedEventId: null, causeEventId: null,
});
const taskEvent = (seq: number) => ({ ...event(seq, 'task', task.id), id: `aud_01jd${String(seq).padStart(22, '0')}` });

interface Call { url: string; method: string; ifMatch: string | null; idempotencyKey: string | null; body: string | null }

const recordingApi = () => {
  const calls: Call[] = [];
  const api = createApiClient({
    baseUrl: 'https://example.test',
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      calls.push({ url: url.pathname + url.search, method: init?.method ?? 'GET', ifMatch: headers.get('If-Match'), idempotencyKey: headers.get('Idempotency-Key'), body: typeof init?.body === 'string' ? init.body : null });
      const data = url.pathname === '/api/v1/audit'
        ? url.searchParams.get('cursor') === null
          ? { items: [event(1, 'task', task.id), event(2, 'project', task.projectId)], nextCursor: 'seq_2' }
          : { items: [event(3, 'task', 'tsk_01jd0000000000000000000000'), event(4, 'task', task.id)].filter((item) => BigInt(item.seq) > BigInt(decodeAuditCursor(url.searchParams.get('cursor') ?? undefined))), nextCursor: null }
        : url.pathname.startsWith('/api/v1/comments') || url.pathname.endsWith('/comments') ? { comment }
        : init?.method === 'GET' ? { task: { ...task, openBlockerCount: 0, openBlockerRef: null }, labels: [], relations: [] }
        : url.pathname.endsWith('/revert') ? { revertedEventId: 'aud_01jd0000000000000000000001', entityType: 'task', entity: task }
        : { task, auditEventId: 'aud_01jd0000000000000000000002' };
      return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { api, calls };
};

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('task detail descriptors', () => {
  it('reads one task by ref and keeps only that task\'s events from every audit page', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    expect(taskQuery(api, 'INB-1').queryKey).toEqual(['tasks', 'detail', 'INB-1']);
    expect(tasksQueries(api, ['INB-1', 'KAM-2']).queries.map((query) => query.queryKey)).toEqual([['tasks', 'detail', 'INB-1'], ['tasks', 'detail', 'KAM-2']]);
    expect(taskAuditQuery(api, task.id).queryKey).toEqual(['audit', 'task', task.id]);
    expect(auditInvalidates()).toEqual({ queryKey: ['audit'] });
    expect((await client.fetchQuery(taskQuery(api, 'INB-1'))).task.ref).toBe('INB-1');
    expect((await client.fetchQuery(taskAuditQuery(api, task.id))).items.map((item) => item.seq)).toEqual(['1', '4']);
    expect(calls.map((call) => call.url)).toEqual(['/api/v1/tasks/INB-1', '/api/v1/audit?limit=200', '/api/v1/audit?cursor=seq_2&limit=200']);
    client.clear();
  });

  it('shares one task audit feed across tasks and asks only for events after the last seq it holds', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    expect((await client.fetchQuery(taskAuditQuery(api, task.id))).items.map((item) => item.seq)).toEqual(['1', '4']);
    const other = await client.fetchQuery(taskAuditQuery(api, 'tsk_01jd0000000000000000000000'));
    expect(other.items.map((item) => item.seq)).toEqual(['3']);
    await client.invalidateQueries(auditInvalidates());
    await client.fetchQuery(taskAuditQuery(api, task.id));
    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/audit?limit=200', '/api/v1/audit?cursor=seq_2&limit=200',
      '/api/v1/audit?cursor=seq_4&limit=200',
      '/api/v1/audit?cursor=seq_4&limit=200',
    ]);
    client.clear();
  });

  it('reads at most ten audit pages at a time, says so, and continues from where it stopped', async () => {
    const calls: string[] = [];
    const total = 12 * 200 + 3;
    const api = createApiClient({
      baseUrl: 'https://example.test',
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        calls.push(url.search);
        const from = Number(decodeAuditCursor(url.searchParams.get('cursor') ?? undefined)) + 1;
        const to = Math.min(total, from + 199);
        const items = Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => taskEvent(from + index));
        const data = { items, nextCursor: to < total ? `seq_${to.toString(36)}` : null };
        return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const client = newClient();
    const first = await client.fetchQuery(taskAuditQuery(api, task.id));
    expect(calls).toHaveLength(10);
    expect(first.items).toHaveLength(2000);
    expect(first.items.at(-1)?.seq).toBe('2000');
    expect(first).toMatchObject({ hasMore: true, olderDropped: false });
    await client.invalidateQueries(auditInvalidates());
    const second = await client.fetchQuery(taskAuditQuery(api, task.id));
    expect(calls.slice(10)).toEqual([`?cursor=seq_${(2000).toString(36)}&limit=200`, `?cursor=seq_${(2200).toString(36)}&limit=200`, `?cursor=seq_${(2400).toString(36)}&limit=200`]);
    expect(second.items).toHaveLength(total);
    expect(second).toMatchObject({ hasMore: false, olderDropped: false });
    client.clear();
  });

  it('keeps only the newest 5000 task events and says older ones were dropped', async () => {
    let served = 0;
    const api = createApiClient({
      baseUrl: 'https://example.test',
      fetchImpl: async () => {
        const items = Array.from({ length: 200 }, (_, index) => taskEvent(served + index + 1));
        served += 200;
        return new Response(JSON.stringify({ ok: true, data: { items, nextCursor: `seq_${served.toString(36)}` } }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const client = newClient();
    await client.fetchQuery(taskAuditQuery(api, task.id));
    await client.fetchQuery(taskAuditQuery(api, task.id));
    const history = await client.fetchQuery(taskAuditQuery(api, task.id));
    expect(served).toBe(6000);
    expect(history.items).toHaveLength(5000);
    expect([history.items[0]?.seq, history.items.at(-1)?.seq]).toEqual(['1001', '6000']);
    expect(history).toMatchObject({ hasMore: true, olderDropped: true });
    client.clear();
  });

  it('holds no task history once nothing shows it, so the feed cap bounds every event held', async () => {
    const { api } = recordingApi();
    const client = newClient();
    const history = new QueryObserver(client, taskAuditQuery(api, task.id));
    const stop = history.subscribe(() => undefined);
    await vi.waitFor(() => expect(history.getCurrentResult().data?.items.map((item) => item.seq)).toEqual(['1', '4']));
    stop();
    await vi.waitFor(() => expect(client.getQueryCache().find({ queryKey: taskAuditQuery(api, task.id).queryKey })).toBeUndefined());
    expect(client.getQueryData(auditScopes.taskFeed())).toBeDefined();
    client.clear();
  });

  it('sends task and comment writes with their version and a create with its idempotency key', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    const run = <T, V>(descriptor: MutationDescriptor<T, V>, variables: V) => new MutationObserver(client, descriptor).mutate(variables);
    await run(updateTaskMutation(api), { id: task.id, version: 4, input: { priority: 1 } });
    await run(completeTaskMutation(api), { taskId: task.id, version: 5 });
    await run(reopenTaskMutation(api), { taskId: task.id, version: 6 });
    await run(deleteTaskMutation(api), { taskId: task.id, version: 7 });
    await run(restoreTaskMutation(api), { taskId: task.id });
    await run(restoreTaskMutation(api), { taskId: task.id, version: 8 });
    await run(revertAuditMutation(api), { eventId: 'aud_01jd0000000000000000000001' });
    await run(addCommentMutation(api), { taskId: task.id, input: { body: 'Hi' }, idempotencyKey: 'key-1' });
    await run(addCommentMutation(api), { taskId: task.id, input: { body: 'Hi' } });
    await run(editCommentMutation(api), { id: comment.id, version: 2, input: { body: 'Edited' } });
    await run(deleteCommentMutation(api), { id: comment.id, version: 3 });
    expect(calls.map(({ url, method, ifMatch, idempotencyKey }) => [method, url, ifMatch, idempotencyKey])).toEqual([
      ['PATCH', `/api/v1/tasks/${task.id}`, '"4"', null],
      ['POST', `/api/v1/tasks/${task.id}/complete`, '"5"', null],
      ['POST', `/api/v1/tasks/${task.id}/reopen`, '"6"', null],
      ['DELETE', `/api/v1/tasks/${task.id}`, '"7"', null],
      ['POST', `/api/v1/tasks/${task.id}/restore`, null, null],
      ['POST', `/api/v1/tasks/${task.id}/restore`, '"8"', null],
      ['POST', '/api/v1/audit/aud_01jd0000000000000000000001/revert', null, null],
      ['POST', `/api/v1/tasks/${task.id}/comments`, null, 'key-1'],
      ['POST', `/api/v1/tasks/${task.id}/comments`, null, null],
      ['PATCH', `/api/v1/comments/${comment.id}`, '"2"', null],
      ['DELETE', `/api/v1/comments/${comment.id}`, '"3"', null],
    ]);
    client.clear();
  });
});
