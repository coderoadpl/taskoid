import { quickAddPreviewToWire, taskListItem } from '@taskoid/contract';
import { parseQuickAdd, resolveQuickAdd } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { MutationObserver, QueryClient } from '@tanstack/query-core';
import { describe, expect, it } from 'vitest';

import { createApiClient } from './http.js';
import {
  addTaskInvalidates,
  boardTasksQuery,
  labelsQuery,
  projectStatusesQuery,
  projectsStatusesQueries,
  quickAddCreateMutation,
  quickAddPreviewMutation,
  sectionsQuery,
  tasksByDayQuery,
  type MutationDescriptor,
} from './queries.js';

const task = taskListItem(taskFixture());
const parse = parseQuickAdd('Kupić uszczelkę jutro o 10 p2', { referenceInstant: '2026-11-29T18:30:00+01:00', timezone: 'Europe/Warsaw', locale: 'pl' });
const preview = quickAddPreviewToWire(parse, resolveQuickAdd(parse, { projects: [], sections: [], labels: [], actors: [] }, '018f1234-5678-7000-8000-000000000005'));

interface Call { url: string; method: string; body: string | null }

const recordingApi = () => {
  const calls: Call[] = [];
  const api = createApiClient({
    baseUrl: 'https://example.test',
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url: url.pathname + url.search, method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? init.body : null });
      const cursor = url.searchParams.get('cursor');
      const data = url.pathname === '/api/v1/tasks'
        ? cursor === null ? { items: [task], nextCursor: 'next' } : { items: [task], nextCursor: null }
        : url.pathname === '/api/v1/sections' || url.pathname === '/api/v1/statuses' || url.pathname === '/api/v1/labels' ? { items: [], nextCursor: null }
        : { mode: 'preview', preview };
      return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  });
  return { api, calls };
};

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

describe('day view descriptors', () => {
  it('keys each day filter under the task lists every task add refreshes', () => {
    const { api } = recordingApi();
    const key = tasksByDayQuery(api, { dueTo: '2026-11-29', open: 'true' }).queryKey;
    expect(key).toEqual(['tasks', 'list', 'days', null, '2026-11-29', null, null, 'true']);
    expect(key.slice(0, 2)).toEqual(addTaskInvalidates()[0]?.queryKey);
    expect(sectionsQuery(api, task.projectId).queryKey).toEqual(['sections', task.projectId]);
  });

  it('reads every page of a day filter and the sections of one project', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    const today = await client.fetchQuery(tasksByDayQuery(api, { deadlineFrom: '2026-11-29', deadlineTo: '2026-11-29', open: 'true', dueFrom: undefined }));
    expect(today.items).toHaveLength(2);
    expect(await client.fetchQuery(sectionsQuery(api, task.projectId))).toEqual({ items: [], nextCursor: null });
    expect(calls.map((call) => call.url)).toEqual([
      '/api/v1/tasks?limit=200&deadlineFrom=2026-11-29&deadlineTo=2026-11-29&open=true',
      '/api/v1/tasks?limit=200&cursor=next&deadlineFrom=2026-11-29&deadlineTo=2026-11-29&open=true',
      `/api/v1/sections?projectId=${task.projectId}&limit=200`,
    ]);
    client.clear();
  });

  it('reads every page of a board, keyed under the task lists a task write refreshes, and the live and archived statuses of one project', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    expect(boardTasksQuery(api, undefined).queryKey).toEqual(['tasks', 'list', 'board', null]);
    expect(boardTasksQuery(api, task.projectId).queryKey.slice(0, 2)).toEqual(addTaskInvalidates()[0]?.queryKey);
    expect((await client.fetchQuery(boardTasksQuery(api, task.projectId))).items).toHaveLength(2);
    expect(await client.fetchQuery(projectStatusesQuery(api, task.projectId))).toEqual({ items: [], nextCursor: null });
    expect(await client.fetchQuery(labelsQuery(api))).toEqual({ items: [], nextCursor: null });
    expect(projectsStatusesQueries(api, [task.projectId, 'prj_other']).queries.map((query) => query.queryKey)).toEqual([['statuses', task.projectId], ['statuses', 'prj_other']]);
    expect(calls.map((call) => call.url)).toEqual([
      `/api/v1/tasks?limit=200&projectId=${task.projectId}`,
      `/api/v1/tasks?limit=200&cursor=next&projectId=${task.projectId}`,
      `/api/v1/statuses?projectId=${task.projectId}&includeArchived=true&limit=200`,
      '/api/v1/labels?limit=200',
    ]);
    client.clear();
  });

  it('posts a quick add preview and a create with the mode set by the descriptor', async () => {
    const { api, calls } = recordingApi();
    const client = newClient();
    const run = <T, V>(descriptor: MutationDescriptor<T, V>, variables: V) => new MutationObserver(client, descriptor).mutate(variables);
    expect(await run(quickAddPreviewMutation(api), { text: 'Kupić uszczelkę jutro o 10 p2', timezone: 'Europe/Warsaw' })).toMatchObject({ mode: 'preview', preview: { task: { priority: 2 } } });
    await run(quickAddCreateMutation(api), { text: 'Kupić', acceptOneOff: true, projectId: task.projectId });
    expect(calls.map(({ method, url, body }) => [method, url, body === null ? null : JSON.parse(body)])).toEqual([
      ['POST', '/api/v1/tasks/quick', { text: 'Kupić uszczelkę jutro o 10 p2', timezone: 'Europe/Warsaw', mode: 'preview' }],
      ['POST', '/api/v1/tasks/quick', { text: 'Kupić', acceptOneOff: true, projectId: task.projectId, mode: 'create' }],
    ]);
    client.clear();
  });
});
