import { type ApiClient } from '@taskoid/client';
import { ok } from '@taskoid/domain';
import { expect, it, vi } from 'vitest';
import { TASK_ID, wireTask, clientFailure } from './fixtures.js';
import { loadOpenTasks } from './open-task.js';

it('requests every open page and shapes searchable entries without duplicate IDs', async () => {
  const nextId = `${TASK_ID.slice(0, -1)}2`;
  const first = wireTask();
  const next = { ...wireTask(nextId), title: 'Review plan', ref: 'ROAD-2', priority: 1 };
  const listTasks = vi.fn<ApiClient['listTasks']>()
    .mockResolvedValueOnce(ok({ items: [first], nextCursor: 'page-two' }))
    .mockResolvedValueOnce(ok({ items: [next, first], nextCursor: null }));
  const signal = new AbortController().signal;
  await expect(loadOpenTasks({ listTasks }, signal)).resolves.toEqual([
    { id: TASK_ID, title: 'Replace gasket', ref: 'INB-1', keywords: ['INB-1', 'INB', 'p2'], url: `taskoid://task/${TASK_ID}` },
    { id: nextId, title: 'Review plan', ref: 'ROAD-2', keywords: ['ROAD-2', 'ROAD', 'p1'], url: `taskoid://task/${nextId}` },
  ]);
  expect(listTasks.mock.calls).toEqual([
    [{ open: 'true', limit: 200, cursor: undefined }, signal],
    [{ open: 'true', limit: 200, cursor: 'page-two' }, signal],
  ]);
});

it('returns an empty list when there are no open tasks', async () => {
  const listTasks = vi.fn<ApiClient['listTasks']>().mockResolvedValue(ok({ items: [], nextCursor: null }));
  await expect(loadOpenTasks({ listTasks })).resolves.toEqual([]);
});

it('surfaces a failed later page instead of returning or caching only the first page', async () => {
  const listTasks = vi.fn<ApiClient['listTasks']>()
    .mockResolvedValueOnce(ok({ items: [wireTask()], nextCursor: 'page-two' }))
    .mockResolvedValueOnce(clientFailure('No further access'));
  await expect(loadOpenTasks({ listTasks })).rejects.toThrow('No further access');
});

it('rejects a repeated cursor rather than fetching it forever', async () => {
  const listTasks = vi.fn<ApiClient['listTasks']>().mockResolvedValue(ok({ items: [], nextCursor: 'repeat' }));
  await expect(loadOpenTasks({ listTasks })).rejects.toThrow('repeated task page cursor');
  expect(listTasks).toHaveBeenCalledTimes(2);
});

it('does not request new pages if the command closes', async () => {
  const controller = new AbortController();
  const listTasks = vi.fn<ApiClient['listTasks']>(async () => {
    controller.abort();
    return ok({ items: [], nextCursor: 'page-two' });
  });
  await expect(loadOpenTasks({ listTasks }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(listTasks).toHaveBeenCalledTimes(1);
});
