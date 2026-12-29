import { describe, expect, it, vi } from 'vitest';
import { API_ROUTES, projectToWire, statusToWire, sectionToWire } from '@taskoid/contract';
import { defaultStatuses, newProjectSchema, type Project } from '@taskoid/domain';
import { createApiClient } from './http.js';

const id = '019b0000-0000-7000-8000-000000000001';
const at = '2026-11-24T00:00:00.000Z';
const project: Project = { ...newProjectSchema.parse({ key: 'ONE', name: 'One' }), id, tenantId: 'tenant', isInbox: false, archivedAt: null, deletedAt: null, createdAt: at, updatedAt: at, version: 1 };
const projectWire = projectToWire(project);
const status = defaultStatuses(id, 'tenant', at, () => id)[0];
if (!status) throw new Error('No status');
const statusWire = statusToWire(status);
const sectionWire = sectionToWire({ id, tenantId: 'tenant', projectId: id, name: 'Section', rank: 'V', archivedAt: null, deletedAt: null, createdAt: at, updatedAt: at, version: 1 });

describe('catalog client', () => {
  it('uses registered methods, item paths, pagination filters and preview query', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const item = url.pathname.includes('statuses') ? statusWire : url.pathname.includes('sections') ? sectionWire : projectWire;
      const data = init?.method === 'GET' && !url.pathname.includes('_') ? { items: [item], nextCursor: null } : item;
      return new Response(JSON.stringify({ ok: true, data }), { headers: { 'content-type': 'application/json' } });
    });
    const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl });
    const p = projectWire.id, s = statusWire.id, sec = sectionWire.id;
    for (const result of [await api.projects(), await api.projects({ includeArchived: 'true', limit: 2 }), await api.projectGet(p), await api.projectCreate({ key: 'ONE', name: 'One' }, true), await api.projectUpdate(p, { name: 'One' }), await api.projectDelete(p), await api.projectArchive(p), await api.projectUnarchive(p), await api.statuses({ projectId: p }), await api.statusGet(s), await api.statusCreate({ projectId: p, name: 'One', category: 'started' }), await api.statusUpdate(s, { name: 'One' }), await api.statusDelete(s), await api.sections({ projectId: p }), await api.sectionGet(sec), await api.sectionCreate({ projectId: p, name: 'One' }), await api.sectionUpdate(sec, { name: 'One' }), await api.sectionDelete(sec), await api.sectionArchive(sec)]) expect(result.ok).toBe(true);
    expect(fetchImpl.mock.calls[3]?.[0]).toBe('https://example.test' + API_ROUTES.projectCreate.path + '?dryRun=true');
    expect(fetchImpl.mock.calls[1]?.[0]).toContain('includeArchived=true&limit=2');
  });

  it('forwards If-Match on a project update and its preview', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true, data: projectWire }), { headers: { 'content-type': 'application/json' } }));
    const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl });
    expect((await api.projectUpdate(projectWire.id, { name: 'One' }, '"3"')).ok).toBe(true);
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get('If-Match')).toBe('"3"');
    await api.projectUpdate(projectWire.id, { name: 'One' }, undefined, true);
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://example.test' + API_ROUTES.projectUpdate.path.replace(':id', projectWire.id) + '?dryRun=true');
    expect(new Headers(fetchImpl.mock.calls[1]?.[1]?.headers).has('If-Match')).toBe(false);
  });

  it('sends optional projectId on overview requests', async () => {
    const emptyOverview = { projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [] };
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true, data: emptyOverview }), { headers: { 'content-type': 'application/json' } }));
    const api = createApiClient({ baseUrl: 'https://example.test', fetchImpl });
    expect((await api.overview()).ok).toBe(true);
    expect((await api.overview({ projectId: projectWire.id })).ok).toBe(true);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://example.test' + API_ROUTES.overview.path);
    expect(fetchImpl.mock.calls[1]?.[0]).toBe('https://example.test' + API_ROUTES.overview.path + '?projectId=' + encodeURIComponent(projectWire.id));
  });
});
