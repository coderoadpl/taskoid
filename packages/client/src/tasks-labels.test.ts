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
      const data = url.pathname.includes('/tasks/') ? { task: { ...task, openBlockerCount: 0, openBlockerRef: null }, labels: [label], relations: [] }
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

it('forwards mutation fields, intent bodies, headers and If-Match through the shared client', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true, data: { task, auditEventId: 'aud_01kc000000e0080000000000a1' } }), { headers: { 'content-type': 'application/json', etag: '"1"' } }));
  const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl, headers: () => ({ 'x-tenant': 'tenant' }) });
  expect((await api.updateTask('INB-1', { title: 'Updated' }, '"1"')).ok).toBe(true);
  expect(fetchImpl.mock.calls.at(-1)?.[1]).toMatchObject({ method: 'PATCH', headers: { 'If-Match': '"1"', 'x-tenant': 'tenant' }, body: '{"title":"Updated"}' });
  for (const [intent, method] of [['complete', 'completeTask'], ['cancel', 'cancelTask'], ['reopen', 'reopenTask']] as const) {
    expect((await api[method](task.id, { cascade: 'cancel' }, '"2"')).ok).toBe(true);
    expect(fetchImpl.mock.calls.at(-1)?.[0]).toBe(`https://example.test/api/v1/tasks/${task.id}/${intent}`);
    expect(fetchImpl.mock.calls.at(-1)?.[1]).toMatchObject({ method: 'POST', headers: { 'If-Match': '"2"' } });
    expect((await api[method]('INB-1', {})).ok).toBe(true);
    expect(fetchImpl.mock.calls.at(-1)?.[1]?.headers).not.toHaveProperty('If-Match');
  }
  expect((await api.updateTask(task.id, {})).ok).toBe(true);
});

it('uses the registered relation paths and version-free writes', async () => {
  const relation = { id: 'rel_01j0000000e008000000000000', kind: 'blocks', fromTaskId: task.id, toTaskId: 'tsk_01j0000000e008000000000000',
    workspaceId: task.workspaceId, createdAt: task.createdAt, createdByActorId: task.createdByActorId };
  const fetchImpl = vi.fn<typeof fetch>(async (_, init) => new Response(JSON.stringify({ ok: true, data: init?.method === 'GET' ? { relations: [] } : { relation } }), { headers: { 'content-type': 'application/json' } }));
  const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl, headers: () => ({ 'Idempotency-Key': 'edge-write' }) });
  expect(await api.listTaskRelations(task.id)).toMatchObject({ ok: true, value: { relations: [] } });
  expect(await api.addTaskRelation('INB-1', { kind: 'blocks', taskId: relation.toTaskId })).toMatchObject({ ok: true, value: { relation } });
  expect(await api.deleteTaskRelation('INB-2', relation.id, true)).toMatchObject({ ok: true });
  expect(fetchImpl.mock.calls[1]).toMatchObject([`https://example.test/api/v1/tasks/INB-1/relations`, { method: 'POST', headers: { 'Idempotency-Key': 'edge-write' } }]);
  expect(fetchImpl.mock.calls[2]).toMatchObject([`https://example.test/api/v1/tasks/INB-2/relations/${relation.id}?dryRun=true`, { method: 'DELETE' }]);
});
