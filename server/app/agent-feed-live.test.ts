import { expect, it, vi } from 'vitest';
import { API_PATHS, TENANT_HEADER, agentFeedPageSchema, envelopeSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import type { ChangeFeed, ChangeRecord } from '#core/index.js';
import type { AgentFeedAuditRecord, AgentFeedWorkLogRecord } from '#core/agent-feed-port.js';
import { buildApp } from './app.js';
import type { AppDeps } from './composition.js';
import { baseDeps } from './testing.js';

const acme = { id: 't-acme', slug: 'acme', name: 'Acme Inc' };
const projectUuid = '018f1234-5678-7000-8000-0000000000aa';
const actorUuid = '018f1234-5678-7000-8000-000000000001';
const workLogUuid = '018f1234-5678-7000-8000-000000000002';
const eventUuid = '018f1234-5678-7000-8000-000000000004';
const workLogId = encodePublicId('wl', workLogUuid) ?? '';
const projectId = encodePublicId('prj', projectUuid) ?? '';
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
  const workLogs: AgentFeedWorkLogRecord[] = [];
  const audits: AgentFeedAuditRecord[] = [];
  const changes: ChangeFeed = {
    head: async () => rows.at(-1)?.seq ?? '0',
    replay: async (_tenantId, after, limit) => ({
      head: rows.at(-1)?.seq ?? '0', expired: false, rows: rows.filter((row) => BigInt(row.seq) > BigInt(after)).slice(0, limit),
    }),
  };
  const base = baseDeps();
  const deps: AppDeps = {
    ...base, changes,
    agentFeed: { scanWorkLogs: async () => ({ items: [...workLogs], last: null }), scanAudit: async () => ({ items: [...audits], last: null }) },
    liveStream: { pollMs: 5, heartbeatMs: 60_000, retryMs: 3000, maxPerIdentity: 6, recheckMs: 0, maxQueuedBytes: 1024 * 1024 },
    authPort: { getAuthenticatedUser: async () => ({ sessionId: 'session-1', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', emailVerified: true }) },
    tenants: { ...base.tenants, findBySlug: async (slug) => (slug === acme.slug ? acme : null) },
    tenantAccess: { ...base.tenantAccess, findStaffGrant: async () => ({ tenant: acme, staffRole: 'owner' }) },
  };
  const app = buildApp(deps);
  const get = (path: string) => app.request(path, { headers: { [TENANT_HEADER]: 'acme' } });
  const feed = async () => {
    const response = await get(API_PATHS.agentFeed);
    expect(response.status).toBe(200);
    return envelopeSchema(agentFeedPageSchema).parse(await response.json());
  };
  expect(await feed()).toEqual({ ok: true, data: { items: [], nextCursor: null } });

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
  workLogs.push({
    kind: 'worklog', id: workLogUuid, at: '2026-12-07T10:00:00.500000Z', agentKind: 'codex', state: 'active', host: 'mac', projectId: projectUuid,
    title: 'Live session', summary: null, taskIds: [], open: { kind: 'copy', text: 'session-2', label: 'Codex session id' },
  });
  audits.push({
    kind: 'audit', id: eventUuid, at: '2026-12-07T10:00:00.250000Z', seq: '4', action: 'project.update', entityType: 'project', entityId: projectId,
    projectId: projectUuid, actorId: actorUuid, agentKind: 'codex', host: 'mac', source: 'hook', changes: [{ field: 'name', before: 'Old', after: 'New' }],
  });
  rows.push(change(2, 'work_log', workLogId, 'work_log.update'), change(3, 'task', 'tsk_3', 'task.update'), change(4, 'project', projectId, 'project.update'));
  expect(await until('id: 4\n'), text).toBe(true);
  await reader.cancel();
  expect(text).toContain(`event: change\nid: 2\ndata: {"seq":"2","entityType":"work_log","entityId":"${workLogId}","action":"work_log.update"`);
  expect(text).toContain(`event: change\nid: 4\ndata: {"seq":"4","entityType":"project","entityId":"${projectId}","action":"project.update"`);
  expect(text).not.toContain('"entityType":"task"');

  const refreshed = await feed();
  expect(refreshed.ok && refreshed.data.items.map((item) => [item.kind, item.id])).toEqual([
    ['worklog', workLogId], ['audit', encodePublicId('aud', eventUuid)],
  ]);
  expect(refreshed.ok && refreshed.data.items[0]).toMatchObject({ title: 'Live session', projectId, occurredAt: '2026-12-07T10:00:00.500Z' });
});
