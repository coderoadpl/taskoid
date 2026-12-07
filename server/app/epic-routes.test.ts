import { describe, expect, it } from 'vitest';
import { encodePublicId, type AuditEvent } from '@taskoid/domain';
import { API_PATHS, TENANT_HEADER } from '@taskoid/contract';
import { taskCatalogFixture } from '#core/testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '#core/testing/write.js';
import { auditEntries } from '#core/write.js';
import { addTask, type AuthenticatedUser } from '#core/index.js';
import { buildApp } from './app.js';
import { baseDeps } from './testing.js';

const actorId = '018f1234-5678-7000-8000-000000000001';
const user: AuthenticatedUser = { sessionId: 'session-1', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', emailVerified: true };

const setup = () => {
  const f = taskCatalogFixture();
  f.state.actors = [{ id: actorId, disabledAt: null }];
  const events = new Map<string, AuditEvent>();
  const record = () => {
    for (const write of f.writes) for (const entry of auditEntries(write)) if (!events.has(entry.id)) events.set(entry.id, {
      id: entry.id, tenantId: 'tenant', seq: String(events.size + 1), at: f.deps.clock.nowIso(), actorUserId: user.userId, actorId,
      tokenId: null, sessionId: 'session-1', host: null, source: 'api', requestId: 'request', idempotencyKey: null, planId: null,
      revertedEventId: entry.revertedEventId ?? null, entityType: entry.entityType, entityId: entry.entityId, action: entry.action, changes: entry.changes,
      causeEventId: entry.causeEventId ?? null,
    });
  };
  const deps = baseDeps();
  deps.catalog = f.deps.catalog;
  deps.tasks = f.deps.tasks;
  deps.ids = f.deps.ids;
  deps.clock = f.deps.clock;
  deps.authPort = { getAuthenticatedUser: async () => user };
  deps.tenants = { ...deps.tenants, findBySlug: async () => ({ id: 'tenant', slug: 'acme', name: 'Acme' }) };
  deps.tenantAccess = { ...deps.tenantAccess, findStaffGrant: async () => ({ tenant: { id: 'tenant', slug: 'acme', name: 'Acme' }, staffRole: 'owner' }) };
  deps.audit = { ...deps.audit, find: async (_tenantId, id) => { record(); return events.get(id) ?? null; } };
  const app = buildApp(deps);
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) => app.request(path, {
    method: 'POST', headers: { [TENANT_HEADER]: 'acme', 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const task = async () => {
    const result = await addTask({ ...f.ctx, identity: { ...f.ctx.identity, actor: f.ctx.identity.actor ? { ...f.ctx.identity.actor, id: actorId } : null } },
      { title: 'Task' }, f.deps, writeRequest, serializeTestWrite);
    const created = f.state.tasks.at(-1);
    if (!result.ok || !created) throw new Error(JSON.stringify(result));
    return { uuid: created.id, id: f.publicId('tsk', created.id) };
  };
  const revertPath = (auditId: string) => API_PATHS.auditRevert.replace(':id', auditId);
  const row = (uuid: string) => f.state.tasks.find((t) => t.id === uuid);
  return { ...f, deps, post, task, revertPath, row };
};

describe('epic batch HTTP', () => {
  it('previews, commits and replays a batch, then reverts it whole through the audit route', async () => {
    const f = setup();
    const root = await f.task();
    const logId = f.deps.ids.nextId();
    f.state.workLogs.push({ id: logId, projectId: f.project.id, links: [] });
    const input = { proposals: [{ key: 'todoist:v1:epic:root', name: 'Root', rootTaskIds: [root.id] }, { key: 'todoist:v1:epic:empty', name: 'Empty' }],
      workLogLinks: [{ workLogId: f.publicId('wl', logId), taskId: root.id }] };
    const links = () => f.state.workLogs.find((log) => log.id === logId)?.links;
    const key = { 'Idempotency-Key': 'todoist:v1:epic-batch:abc' };
    const preview = await f.post(API_PATHS.epicBatch + '?dryRun=true', input, key);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ ok: true, data: { dryRun: true, result: { epics: [{ ref: 'E-1' }, { ref: 'E-2' }] } } });
    expect(f.state.epics).toEqual([]);

    const applied = await f.post(API_PATHS.epicBatch, input, key);
    const text = await applied.clone().text();
    expect(applied.status, text).toBe(200);
    expect(applied.headers.get('cache-control')).toBe('no-store');
    expect(applied.headers.get('Idempotent-Replayed')).toBeNull();
    const { data } = await applied.json();
    expect(data).toMatchObject({ epicIds: { 'todoist:v1:epic:root': expect.stringMatching(/^epc_/), 'todoist:v1:epic:empty': expect.stringMatching(/^epc_/) }, revertAuditId: expect.stringMatching(/^aud_/) });
    expect(f.row(root.uuid)?.epicId).toBe(f.state.epics[0]?.id);
    expect(links()).toEqual([{ taskId: root.uuid, relation: 'supporting' }]);

    const replay = await f.post(API_PATHS.epicBatch, input, key);
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await replay.text()).toBe(text);
    expect(f.state.epics).toHaveLength(2);

    const reverted = await f.post(f.revertPath(data.revertAuditId), {}, { 'Idempotency-Key': 'revert-1' });
    const revertText = await reverted.clone().text();
    expect(reverted.status, revertText).toBe(200);
    expect(await reverted.json()).toMatchObject({ ok: true, data: { entityType: 'epic_batch', revertedEventId: data.revertAuditId, entity: { id: data.revertAuditId, epicIds: Object.values(data.epicIds) }, tasks: [{ id: root.id }] } });
    expect(f.state.epics.every((e) => e.deletedAt !== null)).toBe(true);
    expect(f.row(root.uuid)?.epicId).toBeNull();
    expect(links()).toEqual([]);
    const again = await f.post(f.revertPath(data.revertAuditId), {}, { 'Idempotency-Key': 'revert-1' });
    expect(again.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await again.text()).toBe(revertText);
    const stale = await f.post(f.revertPath(data.revertAuditId), {}, { 'Idempotency-Key': 'revert-2' });
    expect(stale.status).toBe(409);
  });

  it('rejects malformed, unknown, If-Match and unavailable-target batches without writing', async () => {
    const f = setup();
    let writes = f.writes.length;
    expect((await f.post(API_PATHS.epicBatch, '{')).status).toBe(400);
    expect((await f.post(API_PATHS.epicBatch, { proposals: [] })).status).toBe(400);
    expect((await f.post(API_PATHS.epicBatch, { proposals: [{ key: 'a', name: 'A', extra: true }] })).status).toBe(400);
    expect((await f.post(API_PATHS.epicBatch, { proposals: [{ key: 'a', name: 'A' }] }, { 'If-Match': '"1"' })).status).toBe(400);
    const root = await f.task();
    writes = f.writes.length;
    const unknownLog = encodePublicId('wl', '019b0000-0000-7000-8000-00000000beef');
    expect((await f.post(API_PATHS.epicBatch, { proposals: [{ key: 'a', name: 'A' }], workLogLinks: [{ workLogId: unknownLog, taskId: root.id }] })).status).toBe(400);
    expect((await f.post(API_PATHS.epicBatch, { proposals: [{ key: 'a', name: 'A', rootTaskIds: [root.id] }], workLogLinks: [{ workLogId: unknownLog, taskId: root.id }] })).status).toBe(404);
    const missing = encodePublicId('tsk', '019b0000-0000-7000-8000-00000000dead');
    expect((await f.post(API_PATHS.epicBatch, { proposals: [{ key: 'a', name: 'A' }, { key: 'b', name: 'B', rootTaskIds: [missing] }] })).status).toBe(404);
    expect(f.writes).toHaveLength(writes);
    expect(f.state.epics).toEqual([]);
  });

  it('records imported history on a task once, and refuses to revert it', async () => {
    const f = setup();
    const target = await f.task();
    const path = API_PATHS.taskImportedAuditEvents.replace(':id', target.id);
    const input = { events: [{ sourceId: 'todoist:comment:1', at: '2025-02-01T09:30:00Z', text: '🤖 Plan ready', metadata: { postedUid: '42' } }] };
    const key = { 'Idempotency-Key': 'todoist:v1:audit:1' };
    const recorded = await f.post(path, input, key);
    const text = await recorded.clone().text();
    expect(recorded.status, text).toBe(200);
    const { data } = await recorded.json();
    expect(data).toEqual({ taskId: target.id, recorded: [{ sourceId: 'todoist:comment:1', auditId: expect.stringMatching(/^aud_/) }], skipped: [] });
    const replay = await f.post(path, input, key);
    expect(replay.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await replay.text()).toBe(text);
    expect(await (await f.post(path, input, { 'Idempotency-Key': 'todoist:v1:audit:2' })).json()).toMatchObject({ data: { recorded: [], skipped: ['todoist:comment:1'] } });
    const revert = await f.post(f.revertPath(data.recorded[0].auditId), {}, { 'Idempotency-Key': 'revert-imported' });
    expect(revert.status).toBe(409);
    expect(await revert.json()).toMatchObject({ code: 'conflict', details: { reason: 'revert_unsupported' } });
    expect((await f.post(path, { events: [] })).status).toBe(400);
  });
});
