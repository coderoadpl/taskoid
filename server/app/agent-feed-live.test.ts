import { expect, it, vi } from 'vitest';
import { API_PATHS, TENANT_HEADER, agentFeedPageSchema, envelopeSchema } from '@taskoid/contract';
import type { ChangeFeed, ChangeRecord } from '#core/index.js';
import { buildApp } from './app.js';
import type { AppDeps } from './composition.js';
import { baseDeps } from './testing.js';

const acme = { id: 't-acme', slug: 'acme', name: 'Acme Inc' };
const projectUuid = '018f1234-5678-7000-8000-0000000000aa';
const actorUuid = '018f1234-5678-7000-8000-000000000001';
const feedScopes = ['projects:read', 'changes:read', 'worklogs:read', 'audit:read'];

vi.mock(import('#core/index.js'), async (load) => {
  const core = await load();
  const resolveIdentity: typeof core.resolveIdentity = async (...args) => {
    const result = await core.resolveIdentity(...args);
    return result.ok ? { ok: true, value: { ...result.value, scopes: [...feedScopes] } } : result;
  };
  return { ...core, resolveIdentity };
});

const change = (seq: number, entityType: string, entityId: string, action: string): ChangeRecord => ({
  seq: String(seq), entityType, entityId, action, at: '2026-12-07T10:00:00.000Z', actorId: actorUuid, actorKind: 'agent',
  requestId: `req-${seq}`, projectIds: [projectUuid], projectMatch: 'any', taskIds: [],
});

it('streams work log and audit ticks to a feed token with changes:read and lets it refresh the agent feed', async () => {
  const rows: ChangeRecord[] = [change(1, 'task', 'tsk_1', 'task.update')];
  const changes: ChangeFeed = {
    head: async () => rows.at(-1)?.seq ?? '0',
    replay: async (_tenantId, after, limit) => ({
      head: rows.at(-1)?.seq ?? '0', expired: false, rows: rows.filter((row) => BigInt(row.seq) > BigInt(after)).slice(0, limit),
    }),
  };
  const base = baseDeps();
  const deps: AppDeps = {
    ...base, changes,
    liveStream: { pollMs: 5, heartbeatMs: 60_000, retryMs: 3000, maxPerIdentity: 6, recheckMs: 0, maxQueuedBytes: 1024 * 1024 },
    authPort: { getAuthenticatedUser: async () => ({ sessionId: 'session-1', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', emailVerified: true }) },
    tenants: { ...base.tenants, findBySlug: async (slug) => (slug === acme.slug ? acme : null) },
    tenantAccess: { ...base.tenantAccess, findStaffGrant: async () => ({ tenant: acme, staffRole: 'owner' }) },
  };
  const app = buildApp(deps);
  const get = (path: string) => app.request(path, { headers: { [TENANT_HEADER]: 'acme' } });

  const response = await get(API_PATHS.eventsStream);
  expect(response.status).toBe(200);
  const body = response.body;
  if (body === null) throw new Error('stream has no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const until = async (needle: string): Promise<boolean> => {
    while (!text.includes(needle)) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      text += decoder.decode(chunk.value);
    }
    return true;
  };
  expect(await until('event: ready'), text).toBe(true);
  rows.push(change(2, 'work_log', 'wl_2', 'work_log.update'), change(3, 'task', 'tsk_3', 'task.update'), change(4, 'project', 'prj_4', 'project.update'));
  expect(await until('id: 4\n'), text).toBe(true);
  await reader.cancel();
  expect(text).toMatch(/event: change\nid: 2\ndata: \{"seq":"2","entityType":"work_log","entityId":"wl_2","action":"work_log.update"/);
  expect(text).toMatch(/event: change\nid: 4\ndata: \{"seq":"4","entityType":"project","entityId":"prj_4","action":"project.update"/);
  expect(text).not.toContain('"entityType":"task"');

  const refreshed = await get(API_PATHS.agentFeed);
  expect(refreshed.status).toBe(200);
  expect(envelopeSchema(agentFeedPageSchema).parse(await refreshed.json())).toEqual({ ok: true, data: { items: [], nextCursor: null } });
});
