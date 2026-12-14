import { epicToWire, taskListItem, toProblem } from '@taskoid/contract';
import { epicProgress, epicSchema, err, internal } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { MutationObserver, QueryClient } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';

import { createApiClient, type ApiClient } from './http.js';
import {
  completeTaskMutation,
  createEpicMutation,
  currentMeQuery,
  deleteEpicMutation,
  epicQuery,
  epicsInvalidates,
  epicsQuery,
  epicTasksQuery,
  epicWriteInvalidates,
  reopenTaskMutation,
  restoreEpicMutation,
  setTaskEpicMutation,
  tasksQuery,
  projectCountsInvalidates,
  taskWriteInvalidates,
  transitionEpicMutation,
  updateEpicMutation,
  type MutationDescriptor,
} from './queries.js';

const epic = epicToWire(epicSchema.parse({
  id: '018f1234-5678-7000-8000-000000000010', tenantId: 'tenant', workspaceId: '018f1234-5678-7000-8000-000000000002', ref: 'E-1', name: 'Launch', description: '', state: 'planned',
  ownerActorId: null, startOn: null, targetOn: null, color: 'gray', rank: 'V0V', startedAt: null, completedAt: null, cancelledAt: null,
  createdByActorId: '018f1234-5678-7000-8000-000000000005', updatedByActorId: '018f1234-5678-7000-8000-000000000005',
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z', deletedAt: null, version: 3,
}), epicProgress([]));
const task = taskListItem(taskFixture());

interface Call { url: string; method: string; ifMatch: string | null; body: string | null }

const recordingApi = () => {
  const calls: Call[] = [];
  const api = createApiClient({
    baseUrl: 'https://example.test',
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      calls.push({ url: url.pathname + url.search, method: init?.method ?? 'GET', ifMatch: headers.get('If-Match'), body: typeof init?.body === 'string' ? init.body : null });
      const cursor = url.searchParams.get('cursor');
      const data = url.pathname === '/api/v1/tasks' && init?.method === 'GET'
        ? cursor === null ? { items: [task], nextCursor: 'next' } : { items: [task], nextCursor: null }
        : url.pathname.startsWith('/api/v1/tasks/') ? { task, auditEventId: 'aud_01kc000000e0080000000000a1' }
        : url.pathname === '/api/v1/epics' && init?.method === 'GET' ? { items: [epic], nextCursor: null }
        : init?.method === 'GET' ? epic : { epic, tasks: [] };
      return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { api, calls };
};

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('epic descriptors', () => {
  it('keys epic reads under one scope that every epic write invalidates', () => {
    const { api } = recordingApi();
    expect(epicsQuery(api).queryKey).toEqual(['epics', 'list']);
    expect(epicQuery(api, 'E-1').queryKey).toEqual(['epics', 'detail', 'E-1']);
    expect(epicTasksQuery(api, epic.id).queryKey).toEqual(['tasks', 'list', 'epic', epic.id]);
    expect(tasksQuery(api, undefined, { epicId: epic.id }).queryKey).toEqual(['tasks', 'list', null, epic.id]);
    expect(currentMeQuery(api).queryKey).toEqual(['me', 'current']);
    expect(epicsInvalidates()).toEqual([{ queryKey: ['epics'] }, { queryKey: ['overview'] }, { queryKey: ['portfolio'] }]);
    expect(epicWriteInvalidates()).toEqual([{ queryKey: ['epics'] }, { queryKey: ['tasks', 'list'] }, { queryKey: ['overview'] }, { queryKey: ['portfolio'] }]);
    expect(taskWriteInvalidates()).toEqual([{ queryKey: ['tasks'] }, { queryKey: ['epics'] }, projectCountsInvalidates(), { queryKey: ['overview'] }, { queryKey: ['portfolio'] }]);
  });

  it('reads every page of an epic and its linked tasks, and filters the task list by epic', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    expect(await client.fetchQuery(epicsQuery(api))).toEqual({ items: [epic], nextCursor: null });
    expect(await client.fetchQuery(epicQuery(api, 'E-1'))).toEqual(epic);
    expect((await client.fetchQuery(epicTasksQuery(api, epic.id))).items).toHaveLength(2);
    await client.fetchQuery(tasksQuery(api, 'c1', { projectId: task.projectId, epicId: epic.id }));
    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/epics?limit=200',
      '/api/v1/epics/E-1',
      `/api/v1/tasks?epicId=${epic.id}&limit=200`,
      `/api/v1/tasks?epicId=${epic.id}&cursor=next&limit=200`,
      `/api/v1/tasks?cursor=c1&projectId=${task.projectId}&epicId=${epic.id}`,
    ]);
    client.clear();
  });

  it('sends each epic write with the version it was read at', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    const run = <T, V>(descriptor: MutationDescriptor<T, V>, variables: V) => new MutationObserver(client, descriptor).mutate(variables);
    await run(createEpicMutation(api), { name: 'Launch', color: 'blue' });
    await run(updateEpicMutation(api), { id: epic.id, version: 3, input: { description: 'Why' } });
    for (const intent of ['start', 'complete', 'cancel', 'reopen'] as const) await run(transitionEpicMutation(api), { id: 'E-1', version: 3, intent });
    await run(transitionEpicMutation(api), { id: 'E-1', version: 4, intent: 'complete', openTasks: 'detach' });
    await run(deleteEpicMutation(api), { id: epic.id, version: 5 });
    await run(restoreEpicMutation(api), { id: epic.id });
    await run(setTaskEpicMutation(api), { taskId: task.id, epicId: epic.id });
    await run(setTaskEpicMutation(api), { taskId: task.id, epicId: null });
    await run(completeTaskMutation(api), { taskId: task.id });
    await run(reopenTaskMutation(api), { taskId: task.id });
    expect(calls.map(({ url, method, ifMatch, body }) => [method, url, ifMatch, body])).toEqual([
      ['POST', '/api/v1/epics', null, '{"name":"Launch","color":"blue"}'],
      ['PATCH', `/api/v1/epics/${epic.id}`, '"3"', '{"description":"Why"}'],
      ['POST', '/api/v1/epics/E-1/start', '"3"', '{}'],
      ['POST', '/api/v1/epics/E-1/complete', '"3"', '{}'],
      ['POST', '/api/v1/epics/E-1/cancel', '"3"', '{}'],
      ['POST', '/api/v1/epics/E-1/reopen', '"3"', '{}'],
      ['POST', '/api/v1/epics/E-1/complete', '"4"', '{"openTasks":"detach"}'],
      ['DELETE', `/api/v1/epics/${epic.id}`, '"5"', '{}'],
      ['POST', `/api/v1/epics/${epic.id}/restore`, null, '{}'],
      ['PATCH', `/api/v1/tasks/${task.id}`, null, `{"epicId":"${epic.id}"}`],
      ['PATCH', `/api/v1/tasks/${task.id}`, null, '{"epicId":null}'],
      ['POST', `/api/v1/tasks/${task.id}/complete`, null, '{}'],
      ['POST', `/api/v1/tasks/${task.id}/reopen`, null, '{}'],
    ]);
    client.clear();
  });

  it('stops collecting linked tasks at the first failed page', async () => {
    const failing: ApiClient = { ...recordingApi().api, listTasks: async () => err({ ...internal('boom'), ...toProblem(internal('boom'), { instance: '/api/test', requestId: 'test-request' }) }) };
    await expect(newClient().fetchQuery(epicTasksQuery(failing, epic.id))).rejects.toThrow('boom');
  });
});
