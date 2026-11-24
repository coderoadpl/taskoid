import { describe, expect, it, vi } from 'vitest';
import { labelToWire, taskToWire } from '@taskoid/contract';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { createApiClient } from './http.js';

const task = taskToWire(taskFixture());
const label = labelToWire({ id: '018f1234-5678-7000-8000-000000000006', tenantId: 'tenant', workspaceId: '018f1234-5678-7000-8000-000000000002', name: 'Label', color: 'gray', rank: 'V0V', createdAt: task.createdAt, updatedAt: task.updatedAt, deletedAt: null, version: 1 });
describe('task and label client contract', () => {
  it('uses registered paths, encoded refs, filters and label write previews', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const data = url.pathname.includes('/tasks/') ? { task, labels: [label] }
        : url.pathname === '/api/v1/tasks' ? { items: [task], nextCursor: null }
        : url.pathname === '/api/v1/labels' && init?.method === 'GET' ? { items: [label], nextCursor: null }
        : url.searchParams.has('dryRun') ? { dryRun: true, result: label, changes: [], warnings: [] } : label;
      return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
    });
    const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl });
    const signal = new AbortController().signal;
    expect(await api.getTask('INB-1', signal)).toMatchObject({ ok: true, value: { task, labels: [label] } });
    expect(await api.listTasks({ projectId: task.projectId, statusId: task.statusId, labelId: label.id })).toMatchObject({ ok: true });
    expect(fetchImpl.mock.calls[1]?.[0]).toBe(`https://example.test/api/v1/tasks?projectId=${task.projectId}&statusId=${task.statusId}&labelId=${label.id}`);
    for (const result of [await api.listLabels(), await api.getLabel(label.id), await api.addLabel({ name: 'Label' }), await api.addLabel({ name: 'Label' }, true), await api.updateLabel(label.id, { name: 'Renamed' }), await api.updateLabel(label.id, { color: 'red' }, true), await api.deleteLabel(label.id), await api.deleteLabel(label.id, true)]) expect(result.ok).toBe(true);
    expect(fetchImpl.mock.calls[0]?.[1]?.signal).toBe(signal);
    expect(fetchImpl.mock.calls.at(-1)?.[0]).toBe(`https://example.test/api/v1/labels/${label.id}?dryRun=true`);
    expect(fetchImpl.mock.calls.at(-1)?.[1]?.method).toBe('DELETE');
  });
});
