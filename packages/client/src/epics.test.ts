import { expect, it, vi } from 'vitest';
import { epicToWire } from '@taskoid/contract';
import { epicProgress, epicSchema } from '@taskoid/domain';
import { createApiClient } from './http.js';

const epic = epicToWire(epicSchema.parse({
  id: '018f1234-5678-7000-8000-000000000010', tenantId: 'tenant', workspaceId: '018f1234-5678-7000-8000-000000000002', ref: 'E-1', name: 'Launch', description: '', state: 'planned',
  ownerActorId: null, startOn: null, targetOn: null, color: 'gray', rank: 'V0V', startedAt: null, completedAt: null, cancelledAt: null,
  createdByActorId: '018f1234-5678-7000-8000-000000000005', updatedByActorId: '018f1234-5678-7000-8000-000000000005',
  createdAt: '2026-11-29T00:00:00.000Z', updatedAt: '2026-11-29T00:00:00.000Z', deletedAt: null, version: 1,
}), epicProgress([]));

it('reaches every epic route with ids or refs, If-Match, close options and dry runs', async () => {
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const data = init?.method === 'GET' ? url.pathname === '/api/v1/epics' ? { items: [epic], nextCursor: null } : epic
      : url.searchParams.has('dryRun') ? { dryRun: true, result: { epic, tasks: [] }, changes: [], warnings: [] } : { epic, tasks: [] };
    return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
  });
  const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl });
  const results = [
    await api.listEpics({ state: 'planned' }), await api.getEpic('E-1'), await api.createEpic({ name: 'Launch' }), await api.createEpic({ name: 'Launch' }, true),
    await api.updateEpic('E-1', { name: 'Renamed' }, '"1"'), await api.deleteEpic(epic.id, '"1"', true), await api.startEpic('E-1'), await api.completeEpic('E-1', { openTasks: 'detach' }, '"2"'),
    await api.cancelEpic('E-1'), await api.reopenEpic('E-1', undefined, true), await api.restoreEpic('E-1', '"3"'),
  ];
  expect(results.every((result) => result.ok)).toBe(true);
  const calls = fetchImpl.mock.calls.map(([input, init]) => [String(input), init?.method, new Headers(init?.headers).get('If-Match'), init?.body]);
  expect(calls).toEqual([
    ['https://example.test/api/v1/epics?state=planned', 'GET', null, null],
    ['https://example.test/api/v1/epics/E-1', 'GET', null, null],
    ['https://example.test/api/v1/epics', 'POST', null, '{"name":"Launch"}'],
    ['https://example.test/api/v1/epics?dryRun=true', 'POST', null, '{"name":"Launch"}'],
    ['https://example.test/api/v1/epics/E-1', 'PATCH', '"1"', '{"name":"Renamed"}'],
    [`https://example.test/api/v1/epics/${epic.id}?dryRun=true`, 'DELETE', '"1"', '{}'],
    ['https://example.test/api/v1/epics/E-1/start', 'POST', null, '{}'],
    ['https://example.test/api/v1/epics/E-1/complete', 'POST', '"2"', '{"openTasks":"detach"}'],
    ['https://example.test/api/v1/epics/E-1/cancel', 'POST', null, '{}'],
    ['https://example.test/api/v1/epics/E-1/reopen?dryRun=true', 'POST', null, '{}'],
    ['https://example.test/api/v1/epics/E-1/restore', 'POST', '"3"', '{}'],
  ]);
});
