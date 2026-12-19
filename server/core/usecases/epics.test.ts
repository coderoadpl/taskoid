import { describe, expect, it, vi } from 'vitest';
import { defaultStatuses, encodePublicId, epicProgress, ok, projectSchema, type AuditEvent, type Identity } from '@taskoid/domain';
import { auditRevertOutputSchema, envelopeSchema, epicBatchResultSchema, type EpicWriteResult } from '@taskoid/contract';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import type { Ctx } from '../context.js';
import { auditEntries, type WriteRequest } from '../write.js';
import type { EpicRepository } from '../ports.js';
import { commitEpicBatch, getEpic, listEpics, writeEpic, type EpicCommand } from './epics.js';
import { addTask } from './tasks.js';
import { writeTask } from './task-update.js';
import { bulkTasks } from './task-bulk.js';
import { trashTask } from './task-trash.js';
import { revertAudit } from './audit-revert.js';

const setup = () => {
  const f = taskCatalogFixture();
  const events = new Map<string, AuditEvent>();
  let recorded = 0;
  const record = () => {
    for (const write of f.writes.slice(recorded)) for (const entry of auditEntries(write)) events.set(entry.id, {
      id: entry.id, tenantId: 'tenant', seq: String(events.size + 1), at: '2026-11-23T00:00:00.000Z', actorUserId: 'user', actorId: f.ctx.identity.actor?.id ?? null,
      tokenId: null, sessionId: 'session-1', host: null, source: 'api', requestId: 'request', idempotencyKey: null, planId: null, revertedEventId: entry.revertedEventId ?? null,
      entityType: entry.entityType, entityId: entry.entityId, action: entry.action, changes: entry.changes, causeEventId: entry.causeEventId ?? null,
    });
    recorded = f.writes.length;
  };
  const epics: EpicRepository = {
    list: async (tenantId, page) => f.state.epics.filter((e) => e.tenantId === tenantId && e.deletedAt === null && (page.state === undefined || e.state === page.state)
      && (page.after === null || e.rank > page.after.rank)).sort((a, b) => a.rank < b.rank ? -1 : 1).slice(0, page.limit),
    find: async (tenantId, key) => f.state.epics.find((e) => e.tenantId === tenantId && e.deletedAt === null && ('id' in key ? e.id === key.id : e.ref === `E-${key.refNumber}`)) ?? null,
    progress: async (tenantId, ids, projects) => ids.flatMap((epicId) => f.state.tasks.filter((t) => t.tenantId === tenantId && t.epicId === epicId && t.deletedAt === null && f.state.projects.some((p) => p.id === t.projectId && p.deletedAt === null) && (projects === null || projects.includes(t.projectId)))
      .map((t) => ({ epicId, root: t.parentId === null, statusCategory: t.statusCategory, pointsScheme: false, count: 1, estimate: 0, unestimated: 1 }))),
  };
  const deps = { ...f.deps, epics, audit: { list: async () => [], find: async (_tenantId: string, id: string) => { record(); return events.get(id) ?? null; }, latestFor: async () => null, caused: async () => [] } };
  const write = (command: EpicCommand, id: string | null, input: unknown = {}, request = writeRequest, ctx: Ctx = f.ctx) => writeEpic(ctx, command, id, input, deps, request, serializeTestWrite);
  const epic = async (name = 'Launch') => {
    const result = await write('create', null, { name });
    if (!result.ok || 'dryRun' in result) throw new Error(JSON.stringify(result));
    const created = f.state.epics.at(-1);
    if (!created) throw new Error('Missing epic');
    return { uuid: created.id, id: f.publicId('epc', created.id), ref: created.ref };
  };
  const task = async (input: Record<string, unknown> = {}) => {
    const result = await addTask(f.ctx, { title: 'Task', ...input }, f.deps, writeRequest, serializeTestWrite);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const created = f.state.tasks.at(-1);
    if (!created) throw new Error('Missing task');
    return { uuid: created.id, id: f.publicId('tsk', created.id) };
  };
  const project = (key: string) => {
    const at = f.deps.clock.nowIso();
    const value = projectSchema.parse({ ...f.project, id: f.deps.ids.nextId(), name: key, key, isInbox: false, createdAt: at, updatedAt: at });
    f.state.projects.push(value);
    f.state.statuses.push(...defaultStatuses(value.id, 'tenant', at, f.deps.ids.nextId));
    f.state.refNumbers[value.id] = 1;
    return { uuid: value.id, id: f.publicId('prj', value.id), trash: () => { f.state.projects = f.state.projects.map((p) => p.id === value.id ? { ...p, deletedAt: at } : p); } };
  };
  const row = (uuid: string) => f.state.tasks.find((t) => t.id === uuid);
  const as = (patch: Partial<Identity>): Ctx => ({ ...f.ctx, identity: { ...f.ctx.identity, ...patch } });
  const body = (result: { ok: boolean }): EpicWriteResult => {
    if (!result.ok || !('value' in result) || typeof result.value !== 'object' || result.value === null || !('response' in result.value)) throw new Error(JSON.stringify(result));
    const response = result.value.response;
    if (typeof response !== 'object' || response === null || !('body' in response) || typeof response.body !== 'string') throw new Error('No response');
    return JSON.parse(response.body).data;
  };
  const eventOf = (entityId: string, action?: string) => {
    record();
    const found = [...events.values()].filter((e) => e.entityId === entityId && (action === undefined || e.action === action)).at(-1);
    if (!found) throw new Error('Missing event for ' + entityId);
    return found;
  };
  const revert = (event: AuditEvent, ctx: Ctx = f.ctx) => revertAudit(ctx, encodePublicId('aud', event.id) ?? '', {}, deps, writeRequest, serializeTestWrite);
  const batch = async (proposals: unknown[], ctx: Ctx = f.ctx, request: WriteRequest = writeRequest) => {
    const result = await commitEpicBatch(ctx, { proposals }, f.deps, request, serializeTestWrite);
    if (!result.ok || !('response' in result.value)) throw new Error(JSON.stringify(result));
    const receipt = envelopeSchema(epicBatchResultSchema).parse(JSON.parse(result.value.response.body));
    if (!receipt.ok) throw new Error(JSON.stringify(receipt));
    return receipt.data;
  };
  return { ...f, inboxId: f.project.id, deps, write, epic, task, project, row, as, body, eventOf, revert, batch };
};

describe('epic batches', () => {
  it('creates sequential epics and cascades each root in a single audited write', async () => {
    const f = setup();
    const initial = await f.epic('Existing');
    const root = await f.task();
    const sub = await f.task({ parentId: root.id });
    const nested = await f.task({ parentId: sub.id });
    const writes = f.writes.length;
    const result = await commitEpicBatch(f.ctx, { proposals: [
      { key: 'root', name: 'Root', rootTaskIds: [root.id], state: 'active', summary: 'Notes' }, { key: 'empty', name: 'Empty' },
    ] }, f.deps, writeRequest, serializeTestWrite);
    if (!result.ok || !('response' in result.value)) throw new Error(JSON.stringify(result));
    const receipt = envelopeSchema(epicBatchResultSchema).parse(JSON.parse(result.value.response.body));
    if (!receipt.ok) throw new Error(JSON.stringify(receipt));
    const { epics, epicIds, revertAuditId } = receipt.data;
    expect(epics).toMatchObject([{ id: epicIds['root'], ref: 'E-2', state: 'active', startedAt: f.deps.clock.nowIso(), description: 'Notes', progress: { total: 1 } }, { id: epicIds['empty'], ref: 'E-3', progress: { total: 0 } }]);
    const [existingRank, rootRank, emptyRank] = f.state.epics.map((e) => e.rank);
    expect(existingRank).toBe(f.state.epics.find((e) => e.id === initial.uuid)?.rank);
    expect([existingRank, rootRank, emptyRank]).toEqual([existingRank, rootRank, emptyRank].toSorted());
    expect(f.state.nextEpicNumber).toBe(4);
    expect(f.writes).toHaveLength(writes + 1);
    const batch = f.writes.at(-1);
    expect(batch?.primaryAudit).toMatchObject({ entityType: 'epic_batch', action: 'epic_batch.create', entityId: revertAuditId });
    expect(batch?.audit).toHaveLength(5);
    expect(batch?.audit.every((entry) => entry.causeEventId === batch.primaryAudit?.id)).toBe(true);
    expect([root, sub, nested].map(({ uuid }) => f.publicId('epc', f.row(uuid)?.epicId ?? undefined))).toEqual(Array(3).fill(epicIds['root']));
  });

  it.each([[], ['epics:write'], ['epics:write', 'projects:read']])('denies a token with insufficient scopes before reading the catalog (%j)', async (...scopes) => {
    const f = setup();
    const root = await f.task();
    const deps = { ...f.deps, catalog: { ...f.deps.catalog, snapshot: () => { throw new Error('Unexpected catalog read'); } } };
    const r = await commitEpicBatch(f.as({ scopes }), { proposals: [{ key: 'root', name: 'Root', rootTaskIds: [root.id] }] }, deps, writeRequest, serializeTestWrite);
    expect(r).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('rejects inaccessible and archived projects without creating an epic', async () => {
    const f = setup();
    const project = f.project('OTHER');
    const input = { proposals: [{ key: 'one', name: 'One', projectId: project.id }] };
    const restricted = f.as({ projectAccess: { mode: 'listed', projectIds: [f.inboxId] } });
    await expect(commitEpicBatch(restricted, input, f.deps, writeRequest, serializeTestWrite)).resolves.toMatchObject({ ok: false, error: { code: 'not_found' } });
    f.state.projects = f.state.projects.map((p) => p.id === project.uuid ? { ...p, archivedAt: f.deps.clock.nowIso() } : p);
    await expect(commitEpicBatch(f.ctx, input, f.deps, writeRequest, serializeTestWrite)).resolves.toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(f.state.epics).toEqual([]);
  });

  it('previews a batch without writing anything and lists the batch event among the changes', async () => {
    const f = setup();
    const root = await f.task();
    const writes = f.writes.length;
    const preview = await commitEpicBatch(f.ctx, { proposals: [{ key: 'a', name: 'A', rootTaskIds: [root.id] }] }, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
    expect(preview).toMatchObject({ ok: true, value: { dryRun: true, result: { epics: [{ ref: 'E-1', progress: { total: 1 } }], revertAuditId: expect.stringMatching(/^aud_/) } } });
    const changes = preview.ok && 'dryRun' in preview.value ? preview.value.changes : [];
    expect(new Set(changes.map((c) => c.entity))).toEqual(new Set(['epic', 'task', 'epic_batch']));
    const epicId = preview.ok && 'dryRun' in preview.value ? preview.value.result.epicIds['a'] : undefined;
    expect(epicId).toMatch(/^epc_/);
    expect(changes.filter((c) => c.entity === 'epic_batch')).toMatchObject([
      { field: 'epicIds', before: null, after: [epicId] }, { field: 'epicByProposal', before: null, after: { a: epicId } },
    ]);
    expect(f.writes).toHaveLength(writes);
    expect(f.state.epics).toEqual([]);
    expect(f.row(root.uuid)?.epicId).toBeNull();
  });

  it('replays a stored batch under the same idempotency key and refuses the key for another caller scope', async () => {
    const f = setup();
    const root = await f.task();
    const input = { proposals: [{ key: 'a', name: 'A', rootTaskIds: [root.id] }] };
    const request = { ...writeRequest, idempotencyKey: 'todoist:v1:epic-batch:abc' };
    const first = await commitEpicBatch(f.ctx, input, f.deps, request, serializeTestWrite);
    if (!first.ok || !('response' in first.value)) throw new Error(JSON.stringify(first));
    const writes = f.writes.length;
    expect(await commitEpicBatch(f.ctx, input, f.deps, request, serializeTestWrite)).toEqual({ ok: true, value: { response: first.value.response, replayed: true } });
    expect(f.writes).toHaveLength(writes);
    expect(f.state.epics).toHaveLength(1);
    const narrowed = f.as({ projectAccess: { mode: 'listed', projectIds: [f.inboxId] } });
    expect(await commitEpicBatch(narrowed, input, f.deps, request, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'idempotency_key_reused' } });
    expect(await commitEpicBatch(f.ctx, input, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'epic_already_linked' } } });
    expect(f.state.epics).toHaveLength(1);
  });

  it('fails the whole batch when one target is missing, out of scope, a subtask or already linked', async () => {
    const f = setup();
    const root = await f.task();
    const sub = await f.task({ parentId: root.id });
    const ops = f.project('OPS');
    const hidden = await f.task({ projectId: ops.id });
    const writes = f.writes.length;
    const missing = encodePublicId('tsk', '019b0000-0000-7000-8000-00000000dead');
    const pair = (rootTaskIds: unknown[]) => ({ proposals: [{ key: 'ok', name: 'Fine', rootTaskIds: [root.id] }, { key: 'bad', name: 'Bad', rootTaskIds }] });
    const commit = (input: unknown, ctx: Ctx = f.ctx) => commitEpicBatch(ctx, input, f.deps, writeRequest, serializeTestWrite);
    const listed = f.as({ projectAccess: { mode: 'listed', projectIds: [f.inboxId] } });
    expect(await commit(pair([missing]))).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Task not found' } });
    expect(await commit(pair([missing]), listed)).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Task not found' } });
    expect(await commit(pair([hidden.id]), listed)).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Task not found' } });
    expect(await commit(pair([sub.id]))).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await commit(pair([root.id]))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await commit({ proposals: [{ key: 'x', name: 'X', projectId: encodePublicId('prj', '019b0000-0000-7000-8000-00000000dead') }] })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const e = await f.epic('Manual');
    const linked = await f.task({ epicId: e.id });
    expect(await commit(pair([linked.id]))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'epic_already_linked' } } });
    expect(f.writes).toHaveLength(writes + 2);
    expect(f.state.epics.map((epic) => epic.name)).toEqual(['Manual']);
    expect([f.row(root.uuid)?.epicId, f.row(sub.uuid)?.epicId, f.row(hidden.uuid)?.epicId]).toEqual([null, null, null]);
  });

  it('reverts the whole batch in one write, keeps tasks relinked by hand and refuses its child events', async () => {
    const f = setup();
    const a = await f.task();
    const aSub = await f.task({ parentId: a.id });
    const b = await f.task();
    const manual = await f.epic('Manual');
    const receipt = await f.batch([{ key: 'a', name: 'A', rootTaskIds: [a.id] }, { key: 'b', name: 'B', rootTaskIds: [b.id] }, { key: 'c', name: 'Empty' }]);
    const batchIds = Object.values(receipt.epicIds);
    expect(await writeTask(f.ctx, 'update', b.id, { epicId: manual.id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const event = f.eventOf(receipt.revertAuditId);
    expect(event).toMatchObject({ entityType: 'epic_batch', action: 'epic_batch.create', causeEventId: null });
    const child = f.eventOf(a.id);
    expect(child.causeEventId).toBe(event.id);
    expect(await f.revert(child)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'revert_unsupported', revertEventId: receipt.revertAuditId } } });
    const writes = f.writes.length;
    const reverted = await f.revert(event);
    if (!reverted.ok || !('response' in reverted.value)) throw new Error(JSON.stringify(reverted));
    const output = envelopeSchema(auditRevertOutputSchema).parse(JSON.parse(reverted.value.response.body));
    expect(output).toMatchObject({ ok: true, data: { revertedEventId: receipt.revertAuditId, entityType: 'epic_batch', entity: { id: receipt.revertAuditId, epicIds: batchIds } } });
    expect(output.ok ? (output.data.tasks ?? []).map((t) => t.id).sort() : []).toEqual([a.id, aSub.id].sort());
    expect(f.writes).toHaveLength(writes + 1);
    expect(f.writes.at(-1)?.primaryAudit).toMatchObject({ entityType: 'epic_batch', action: 'epic_batch.revert', entityId: receipt.revertAuditId, revertedEventId: event.id });
    expect(f.state.epics.filter((e) => e.deletedAt !== null).map((e) => f.publicId('epc', e.id)).sort()).toEqual([...batchIds].sort());
    expect([f.row(a.uuid)?.epicId, f.row(aSub.uuid)?.epicId, f.row(b.uuid)?.epicId]).toEqual([null, null, manual.uuid]);
    expect(await f.revert(event)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
    expect(await f.revert(f.eventOf(receipt.revertAuditId, 'epic_batch.revert'))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'revert_unsupported' } } });
  });

  it('re-authorizes a replayed batch revert against where each task lives now and redacts sensitive fields', async () => {
    const f = setup();
    const alpha = f.project('ALPHA');
    const beta = f.project('BETA');
    const kept = await f.task({ projectId: alpha.id, blocked: true, blockedReason: 'Waiting on the vendor', externalRefs: [{ source: 'todoist', id: 'kept' }] });
    const moved = await f.task({ projectId: alpha.id });
    const receipt = await f.batch([{ key: 'x', name: 'X', rootTaskIds: [kept.id, moved.id] }]);
    f.state.projects = f.state.projects.map((p) => p.id === alpha.uuid ? { ...p, sensitivity: 'sensitive' } : p);
    const scoped = f.as({ projectAccess: { mode: 'listed', projectIds: [alpha.uuid] }, scopes: ['epics:write', 'projects:read', 'tasks:read', 'tasks:update'] });
    const request = { ...writeRequest, idempotencyKey: 'batch-revert' };
    const revert = async () => {
      const result = await revertAudit(scoped, receipt.revertAuditId, {}, f.deps, request, serializeTestWrite);
      if (!result.ok || !('response' in result.value)) throw new Error(JSON.stringify(result));
      const output = envelopeSchema(auditRevertOutputSchema).parse(JSON.parse(result.value.response.body));
      if (!output.ok) throw new Error(JSON.stringify(output));
      return { replayed: result.value.replayed, tasks: output.data.tasks ?? [] };
    };
    const first = await revert();
    expect(first.tasks.map((t) => t.id).sort()).toEqual([kept.id, moved.id].sort());
    expect(first.tasks.find((t) => t.id === kept.id)).toMatchObject({ blockedReason: '[sensitive]', externalRefs: [] });
    expect(await writeTask(f.ctx, 'update', moved.id, { projectId: beta.id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const replay = await revert();
    expect(replay.replayed).toBe(true);
    expect(replay.tasks.map((t) => t.id)).toEqual([kept.id]);
    expect(replay.tasks[0]).toMatchObject({ blockedReason: '[sensitive]', externalRefs: [] });
    expect(JSON.stringify(replay)).not.toContain('Waiting on the vendor');
  });

  it('re-checks a replayed epic close against where each detached task lives now and its sensitivity', async () => {
    const f = setup();
    const alpha = f.project('ALPHA');
    const beta = f.project('BETA');
    const e = await f.epic();
    const kept = await f.task({ projectId: alpha.id, epicId: e.id, blocked: true, blockedReason: 'Waiting on the vendor', externalRefs: [{ source: 'todoist', id: 'kept' }] });
    const moved = await f.task({ projectId: alpha.id, epicId: e.id });
    const scoped = f.as({ projectAccess: { mode: 'listed', projectIds: [alpha.uuid] }, scopes: ['epics:write', 'tasks:read', 'tasks:update'] });
    const request = { ...writeRequest, idempotencyKey: 'epic-close' };
    const close = () => f.write('complete', e.id, { openTasks: 'detach' }, request, scoped);
    const first = f.body(await close());
    expect(first.tasks.map((t) => t.id).sort()).toEqual([kept.id, moved.id].sort());
    expect(first.tasks.find((t) => t.id === kept.id)).toMatchObject({ blockedReason: 'Waiting on the vendor' });
    f.state.projects = f.state.projects.map((p) => p.id === alpha.uuid ? { ...p, sensitivity: 'sensitive' } : p);
    const writes = f.writes.length;
    const replay = await close();
    expect(replay).toMatchObject({ ok: true, value: { replayed: true } });
    expect(f.body(replay).tasks.find((t) => t.id === kept.id)).toMatchObject({ blockedReason: '[sensitive]', externalRefs: [] });
    expect(JSON.stringify(replay)).not.toContain('Waiting on the vendor');
    expect(await writeTask(f.ctx, 'update', moved.id, { projectId: beta.id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await close()).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(f.writes).toHaveLength(writes + 1);
  });

  it('re-authorizes a batch revert that the apply step replays after a concurrent commit', async () => {
    const f = setup();
    const alpha = f.project('ALPHA');
    const beta = f.project('BETA');
    const kept = await f.task({ projectId: alpha.id });
    const moved = await f.task({ projectId: alpha.id });
    const receipt = await f.batch([{ key: 'x', name: 'X', rootTaskIds: [kept.id, moved.id] }]);
    const scoped = f.as({ projectAccess: { mode: 'listed', projectIds: [alpha.uuid] }, scopes: ['epics:write', 'projects:read', 'tasks:read', 'tasks:update'] });
    const request = { ...writeRequest, idempotencyKey: 'batch-revert-race' };
    const revert = () => revertAudit(scoped, receipt.revertAuditId, {}, f.deps, request, serializeTestWrite);
    const read = f.deps.catalog.snapshot;
    vi.spyOn(f.deps.catalog, 'snapshot').mockImplementationOnce(async (...args) => {
      const view = await read(...args);
      const committed = await revert();
      if (!committed.ok || !('response' in committed.value)) throw new Error(JSON.stringify(committed));
      const { response } = committed.value;
      expect(await writeTask(f.ctx, 'update', moved.id, { projectId: beta.id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
      vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
      vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(ok({ response, replayed: true }));
      return view;
    });
    const result = await revert();
    if (!result.ok || !('response' in result.value)) throw new Error(JSON.stringify(result));
    expect(result.value.replayed).toBe(true);
    const output = envelopeSchema(auditRevertOutputSchema).parse(JSON.parse(result.value.response.body));
    expect(output.ok ? (output.data.tasks ?? []).map((t) => t.id) : []).toEqual([kept.id]);
  });

  it('links project-level work logs to a proposal root and unlinks only the untouched batch links on revert', async () => {
    const f = setup();
    const alpha = f.project('ALPHA');
    const beta = f.project('BETA');
    const anchor = await f.task({ projectId: alpha.id });
    const other = await f.task({ projectId: alpha.id });
    const log = (projectId: string | null, links: { taskId: string; relation: 'primary' | 'supporting' | 'review' }[] = []) => {
      const id = f.deps.ids.nextId();
      f.state.workLogs.push({ id, projectId, links });
      return { uuid: id, id: f.publicId('wl', id) };
    };
    const session = log(alpha.uuid);
    const edited = log(alpha.uuid);
    const existing = log(alpha.uuid, [{ taskId: anchor.uuid, relation: 'review' }]);
    const hidden = log(beta.uuid);
    const unrouted = log(null);
    const links =(workLogLinks: { workLogId: string; taskId: string }[], ctx: Ctx = f.ctx) =>
      commitEpicBatch(ctx, { proposals: [{ key: 'x', name: 'X', rootTaskIds: [anchor.id] }], workLogLinks }, f.deps, writeRequest, serializeTestWrite);
    expect(await links([{ workLogId: session.id, taskId: other.id }])).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await links([{ workLogId: session.id, taskId: anchor.id }], f.as({ scopes: ['epics:write', 'projects:read', 'tasks:read', 'tasks:update'] }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const listed = f.as({ projectAccess: { mode: 'listed', projectIds: [alpha.uuid] } });
    expect(await links([{ workLogId: hidden.id, taskId: anchor.id }], listed)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await links([{ workLogId: unrouted.id, taskId: anchor.id }], listed)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await links([{ workLogId: f.publicId('wl', f.deps.ids.nextId()), taskId: anchor.id }])).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(f.state.epics).toHaveLength(0);
    const created = await links([session, edited, existing].map((l) => ({ workLogId: l.id, taskId: anchor.id })));
    if (!created.ok || !('response' in created.value)) throw new Error(JSON.stringify(created));
    const receipt = epicBatchResultSchema.parse(JSON.parse(created.value.response.body).data);
    const linksOf = (id: string) => f.state.workLogs.find((l) => l.id === id)?.links;
    expect(linksOf(session.uuid)).toEqual([{ taskId: anchor.uuid, relation: 'supporting' }]);
    expect(linksOf(existing.uuid)).toEqual([{ taskId: anchor.uuid, relation: 'review' }]);
    const event = f.eventOf(receipt.revertAuditId, 'epic_batch.create');
    expect(event.changes.find((c) => c.field === 'workLogLinks')?.after).toEqual([session, edited].map((l) => ({ workLogId: l.id, taskId: anchor.id })));
    f.state.workLogs = f.state.workLogs.map((l) => l.id === edited.uuid ? { ...l, links: [{ taskId: anchor.uuid, relation: 'primary' }] } : l);
    expect(await f.revert(event)).toMatchObject({ ok: true });
    expect(linksOf(session.uuid)).toEqual([]);
    expect(linksOf(edited.uuid)).toEqual([{ taskId: anchor.uuid, relation: 'primary' }]);
    expect(linksOf(existing.uuid)).toEqual([{ taskId: anchor.uuid, relation: 'review' }]);
    expect(f.eventOf(receipt.revertAuditId, 'epic_batch.revert').changes.find((c) => c.field === 'workLogLinks')?.before).toEqual([{ workLogId: session.id, taskId: anchor.id }]);
  });

  it('refuses a stale batch revert after a newer link or an epic edit, and an agent revert as a proposal', async () => {
    const f = setup();
    const linkedLater = await f.batch([{ key: 'a', name: 'A' }]);
    const late = await f.task({ epicId: linkedLater.epicIds['a'] });
    expect(await f.revert(f.eventOf(linkedLater.revertAuditId))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
    expect(f.row(late.uuid)?.epicId).not.toBeNull();
    const edited = await f.batch([{ key: 'b', name: 'B' }]);
    await f.write('update', edited.epicIds['b'] ?? '', { name: 'Renamed' });
    expect(await f.revert(f.eventOf(edited.revertAuditId))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
    const fresh = await f.batch([{ key: 'c', name: 'C' }]);
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    expect(await f.revert(f.eventOf(fresh.revertAuditId), f.as({ actor: { ...actor, kind: 'agent' } }))).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    expect(await f.revert(f.eventOf(fresh.revertAuditId), f.as({ scopes: ['tasks:update'] }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.state.epics.every((e) => e.deletedAt === null)).toBe(true);
  });
});

describe('epic use-cases', () => {
  it('authorizes first: a visitor is refused before any repository is read', async () => {
    const f = setup();
    const visitor: Ctx = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null, tenantId: null } };
    const exploding = { ...f.deps, epics: { list: () => { throw new Error('read'); }, find: () => { throw new Error('read'); }, progress: () => { throw new Error('read'); } },
      catalog: { ...f.deps.catalog, snapshot: () => { throw new Error('read'); } } };
    expect(await listEpics(visitor, {}, exploding)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await getEpic(visitor, 'E-1', exploding)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    for (const command of ['create', 'update', 'delete', 'restore', 'start', 'complete', 'cancel', 'reopen'] as const) {
      expect(await writeEpic(visitor, command, 'E-1', {}, exploding, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
  });

  it('creates, reads, lists, ranks and transitions an epic with its timestamps', async () => {
    const f = setup();
    const a = await f.epic('Alpha');
    const b = await f.epic('Beta');
    expect([a.ref, b.ref]).toEqual(['E-1', 'E-2']);
    expect(await getEpic(f.ctx, 'e-2', f.deps)).toMatchObject({ ok: true, value: { id: b.id, progress: { total: 0, percent: null } } });
    expect(await getEpic(f.ctx, 'nope', f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await getEpic(f.ctx, 'E-9', f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    for (const ref of ['E-2147483648', 'E-' + '9'.repeat(30)]) {
      expect(await getEpic(f.ctx, ref, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
      expect(await f.write('update', ref, { name: 'x' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    }
    expect(await f.write('update', b.id, { position: { before: a.id } })).toMatchObject({ ok: true });
    const listed = await listEpics(f.ctx, { limit: '1' }, f.deps);
    expect(listed).toMatchObject({ ok: true, value: { items: [{ ref: 'E-2' }], nextCursor: expect.any(String) } });
    const cursor = listed.ok ? listed.value.nextCursor ?? '' : '';
    expect(await listEpics(f.ctx, { cursor }, f.deps)).toMatchObject({ ok: true, value: { items: [{ ref: 'E-1' }], nextCursor: null } });
    expect(await listEpics(f.ctx, { cursor: 'bad' }, f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await listEpics(f.ctx, { state: 'bogus' }, f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(f.body(await f.write('start', a.id)).epic).toMatchObject({ state: 'active', startedAt: f.deps.clock.nowIso(), version: 2 });
    expect(await f.write('start', a.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'invalid_transition' } } });
    expect(await f.write('reopen', b.id)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(f.body(await f.write('complete', a.ref)).epic).toMatchObject({ state: 'completed', completedAt: f.deps.clock.nowIso() });
    expect(f.body(await f.write('reopen', a.ref)).epic).toMatchObject({ state: 'active', completedAt: null });
    expect(f.body(await f.write('cancel', b.ref)).epic).toMatchObject({ state: 'cancelled' });
    expect(f.body(await f.write('reopen', b.ref)).epic).toMatchObject({ state: 'planned' });
    expect(f.writes.flatMap((w) => w.audit.filter((e) => e.entityType === 'epic').map((e) => e.action))).toEqual([
      'epic.create', 'epic.create', 'epic.update', 'epic.started', 'epic.completed', 'epic.reopened', 'epic.cancelled', 'epic.reopened',
    ]);
  });

  it('validates input, owners, dates, If-Match and agent deletes', async () => {
    const f = setup();
    const a = await f.epic();
    const owner = f.publicId('act', f.ctx.identity.actor?.id);
    expect(await f.write('create', null, { name: '' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write('create', null, { name: 'Owned', ownerActorId: encodePublicId('act', '019b0000-0000-7000-8000-00000000beef') })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(f.body(await f.write('update', a.id, { ownerActorId: owner, targetOn: '2026-12-12' })).epic).toMatchObject({ ownerActorId: owner, targetOn: '2026-12-12' });
    expect(await f.write('update', a.id, { startOn: '2026-12-13' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write('update', a.id, { name: 'x' }, { ...writeRequest, ifMatch: '"1"' })).toMatchObject({ ok: false, error: { code: 'precondition_failed', details: { current: { id: a.id, version: 2 } } } });
    expect(await f.write('update', a.id, { name: 'x' }, { ...writeRequest, ifMatch: 'bad' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write('update', 'epc_bad', { name: 'x' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write('update', 'E-7', { name: 'x' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await f.write('restore', a.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'not_trashed' } } });
    expect(await f.write('restore', 'E-7')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    expect(await f.write('delete', a.id, {}, writeRequest, f.as({ actor: { ...actor, kind: 'agent' } }))).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    expect(await f.write('delete', a.id, {}, writeRequest, f.as({ actor: null }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const before = f.writes.length;
    expect(await f.write('create', null, { name: 'Preview' }, { ...writeRequest, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true, result: { epic: { ref: 'E-2' } } } });
    expect(f.writes).toHaveLength(before);
  });

  it('closes with open tasks only on request, detaching whole readable subtrees and keeping the rest', async () => {
    const f = setup();
    const e = await f.epic();
    const root = await f.task({ epicId: e.id });
    const child = await f.task({ parentId: root.id });
    const done = await f.task({ epicId: e.id });
    await writeTask(f.ctx, 'complete', child.id, {}, f.deps, writeRequest, serializeTestWrite);
    await writeTask(f.ctx, 'complete', done.id, {}, f.deps, writeRequest, serializeTestWrite);
    expect(await f.write('complete', e.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'open_epic_tasks', openCount: 1 } } });
    const preview = await f.write('complete', e.id, { openTasks: 'detach' }, { ...writeRequest, dryRun: true });
    expect(preview.ok && 'dryRun' in preview.value ? preview.value.changes.filter((c) => c.field === 'epicId').map((c) => c.id).sort() : []).toEqual([root.id, child.id].sort());
    const hidden = await f.write('complete', e.id, { openTasks: 'detach' }, { ...writeRequest, dryRun: true }, f.as({ scopes: ['tasks:update'] }));
    expect(hidden.ok && 'dryRun' in hidden.value ? [...new Set(hidden.value.changes.map((c) => c.entity))] : []).toEqual(['epic']);
    expect(hidden).toMatchObject({ ok: true, value: { result: { tasks: [], epic: { progress: { total: 0 } } } } });
    const kept = await f.write('complete', e.id, { openTasks: 'detach' }, { ...writeRequest, dryRun: true }, f.as({ projectAccess: { mode: 'listed', projectIds: [] } }));
    expect(kept).toMatchObject({ ok: true, value: { dryRun: true, warnings: [] } });
    const result = f.body(await f.write('complete', e.id, { openTasks: 'detach' }));
    expect(result.tasks.map((t) => t.id).sort()).toEqual([root.id, child.id].sort());
    expect(result.epic.progress).toMatchObject({ total: 1, completed: 1, percent: 100 });
    expect([f.row(root.uuid)?.epicId, f.row(child.uuid)?.epicId, f.row(done.uuid)?.epicId]).toEqual([null, null, e.uuid]);
    expect(f.state.epicDetachments.map((d) => d.taskId).sort()).toEqual([root.uuid, child.uuid].sort());
    const audit = f.writes.at(-1)?.audit ?? [];
    expect(audit.filter((a) => a.entityType === 'task').every((a) => a.causeEventId === audit[0]?.id)).toBe(true);
  });

  it('leaves roots in trashed projects out of the open-task check, as progress does, and still detaches them on delete', async () => {
    const f = setup();
    const e = await f.epic();
    const ops = f.project('OPS');
    const hidden = await f.task({ epicId: e.id, projectId: ops.id });
    await writeTask(f.ctx, 'complete', (await f.task({ epicId: e.id })).id, {}, f.deps, writeRequest, serializeTestWrite);
    ops.trash();
    expect(await getEpic(f.ctx, e.id, f.deps)).toMatchObject({ ok: true, value: { progress: { total: 1, percent: 100 } } });
    const preview = await f.write('complete', e.id, { openTasks: 'detach' }, { ...writeRequest, dryRun: true });
    expect(preview).toMatchObject({ ok: true, value: { dryRun: true, result: { tasks: [], epic: { progress: { total: 1, percent: 100 } } } } });
    expect(preview.ok && 'dryRun' in preview.value ? preview.value.changes.some((c) => c.id === hidden.id) : true).toBe(false);
    expect(f.body(await f.write('complete', e.id)).epic).toMatchObject({ state: 'completed', progress: { percent: 100 } });
    expect(f.row(hidden.uuid)?.epicId).toBe(e.uuid);
    await f.write('reopen', e.id);
    expect(f.body(await f.write('delete', e.id)).tasks.map((t) => t.id)).toContain(hidden.id);
    expect(f.row(hidden.uuid)?.epicId).toBeNull();
  });

  it('warns about readable open roots it keeps linked', async () => {
    const f = setup();
    const e = await f.epic();
    await f.task({ epicId: e.id });
    const result = await f.write('cancel', e.id, { openTasks: 'detach' }, { ...writeRequest, dryRun: true }, f.as({ scopes: ['tasks:read'] }));
    expect(result).toMatchObject({ ok: true, value: { dryRun: true, warnings: [expect.stringMatching(/^Keeps INB-1 \(tsk_/)] } });
  });

  it('deletes with update permission on every linked task, restores per subtree and refuses restore outside the permission', async () => {
    const f = setup();
    const e = await f.epic();
    const root = await f.task({ epicId: e.id });
    const child = await f.task({ parentId: root.id });
    expect(await f.write('delete', e.id, {}, writeRequest, f.as({ projectAccess: { mode: 'listed', projectIds: [] } }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const deleted = f.body(await f.write('delete', e.id));
    expect(deleted.tasks.map((t) => t.id).sort()).toEqual([root.id, child.id].sort());
    expect(await getEpic(f.ctx, e.id, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await f.write('restore', e.id, {}, writeRequest, f.as({ projectAccess: { mode: 'listed', projectIds: [] } }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const restored = f.body(await f.write('restore', e.ref));
    expect(restored.tasks.map((t) => t.id).sort()).toEqual([root.id, child.id].sort());
    expect([f.row(root.uuid)?.epicId, f.row(child.uuid)?.epicId]).toEqual([e.uuid, e.uuid]);
    const empty = await f.epic('Empty');
    expect(f.body(await f.write('delete', empty.id)).tasks).toEqual([]);
    expect(f.body(await f.write('restore', empty.id)).epic).toMatchObject({ ref: empty.ref });
  });

  it('counts a move under a detached root as a link change, but not the epic a restored subtask takes from its root', async () => {
    const f = setup();
    const e = await f.epic();
    const root = await f.task({ epicId: e.id });
    const loose = await f.task();
    await f.write('delete', e.id);
    await writeTask(f.ctx, 'update', loose.id, { parentId: root.id }, f.deps, writeRequest, serializeTestWrite);
    expect(f.body(await f.write('restore', e.id)).tasks).toEqual([]);
    expect([f.row(root.uuid)?.epicId, f.row(loose.uuid)?.epicId]).toEqual([null, null]);

    const g = setup();
    const epic = await g.epic();
    const parent = await g.task({ epicId: epic.id });
    const kept = await g.task({ parentId: parent.id });
    const trashed = await g.task({ parentId: parent.id });
    await trashTask(g.ctx, 'delete', trashed.id, {}, g.deps, writeRequest, serializeTestWrite);
    await g.write('delete', epic.id);
    await trashTask(g.ctx, 'restore', trashed.id, {}, g.deps, writeRequest, serializeTestWrite);
    expect(g.row(trashed.uuid)?.epicId).toBeNull();
    expect(g.body(await g.write('restore', epic.id)).tasks.map((t) => t.id).sort()).toEqual([parent.id, kept.id, trashed.id].sort());
  });

  it('counts explicit relinks folded into a bulk restore as link changes, but not the restore itself', async () => {
    const f = setup();
    const a = await f.epic();
    const b = await f.epic('Other');
    const root = await f.task({ epicId: a.id });
    const sub = await f.task({ parentId: root.id });
    await f.write('delete', a.id);
    const trash = () => trashTask(f.ctx, 'delete', root.id, {}, f.deps, writeRequest, serializeTestWrite);
    const bulk = (ops: unknown[]) => bulkTasks(f.ctx, { mode: 'atomic', ops }, f.deps, writeRequest, serializeTestWrite);
    await trash();
    expect(await bulk([{ clientItemId: 'r', op: 'restore', id: root.id }, { clientItemId: 'u', op: 'update', id: root.id, input: { epicId: b.id } }])).toMatchObject({ ok: true });
    expect([f.row(root.uuid)?.epicId, f.row(sub.uuid)?.epicId]).toEqual([b.uuid, b.uuid]);
    await trash();
    expect(await bulk([{ clientItemId: 'r', op: 'restore', id: root.id }, { clientItemId: 'u', op: 'update', id: root.id, input: { epicId: null } }])).toMatchObject({ ok: true });
    expect(f.body(await f.write('restore', a.id)).tasks).toEqual([]);
    expect([f.row(root.uuid)?.epicId, f.row(sub.uuid)?.epicId]).toEqual([null, null]);

    const g = setup();
    const epic = await g.epic();
    const parent = await g.task({ epicId: epic.id });
    const child = await g.task({ parentId: parent.id });
    await trashTask(g.ctx, 'delete', child.id, {}, g.deps, writeRequest, serializeTestWrite);
    await g.write('delete', epic.id);
    expect(await bulkTasks(g.ctx, { mode: 'atomic', ops: [{ clientItemId: 'r', op: 'restore', id: child.id }, { clientItemId: 'u', op: 'update', id: child.id, input: { title: 'Renamed' } }] }, g.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(g.row(child.uuid)?.epicId).toBeNull();
    expect(g.body(await g.write('restore', epic.id)).tasks.map((t) => t.id).sort()).toEqual([parent.id, child.id].sort());
  });

  it('counts a relink a bulk changes back as a link change, for a restored and for a live root', async () => {
    const f = setup();
    const a = await f.epic();
    const b = await f.epic('Other');
    const root = await f.task({ epicId: a.id });
    const sub = await f.task({ parentId: root.id });
    const live = await f.task({ epicId: a.id });
    await f.write('delete', a.id);
    const detached = [f.row(root.uuid)?.epicLinkSeq, f.row(sub.uuid)?.epicLinkSeq, f.row(live.uuid)?.epicLinkSeq];
    await trashTask(f.ctx, 'delete', root.id, {}, f.deps, writeRequest, serializeTestWrite);
    const relinkAndBack = (id: string) => [{ clientItemId: `${id}-b`, op: 'update', id, input: { epicId: b.id } }, { clientItemId: `${id}-n`, op: 'update', id, input: { epicId: null } }];
    const ops = [{ clientItemId: 'r', op: 'restore', id: root.id }, ...relinkAndBack(root.id), ...relinkAndBack(live.id)];
    expect(await bulkTasks(f.ctx, { mode: 'atomic', ops }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect([f.row(root.uuid)?.epicId, f.row(sub.uuid)?.epicId, f.row(live.uuid)?.epicId]).toEqual([null, null, null]);
    const after = [f.row(root.uuid)?.epicLinkSeq, f.row(sub.uuid)?.epicLinkSeq, f.row(live.uuid)?.epicLinkSeq];
    after.forEach((seq, i) => expect(BigInt(seq ?? '0')).toBeGreaterThan(BigInt(detached[i] ?? '0')));

    expect(f.body(await f.write('restore', a.id)).tasks).toEqual([]);
    expect([f.row(root.uuid)?.epicId, f.row(sub.uuid)?.epicId, f.row(live.uuid)?.epicId]).toEqual([null, null, null]);
  });

  it('links on task writes: subtasks inherit, closed and missing epics are refused, reparent and restore follow the root', async () => {
    const f = setup();
    const e = await f.epic();
    const other = await f.epic('Other');
    const root = await f.task({ epicId: e.id });
    const child = await f.task({ parentId: root.id });
    expect(f.row(child.uuid)?.epicId).toBe(e.uuid);
    expect(await addTask(f.ctx, { title: 'x', parentId: root.id, epicId: e.id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await addTask(f.ctx, { title: 'x', parentId: root.id, epicId: null }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation', details: { fieldErrors: { epicId: [expect.any(String)] } } } });
    expect(await bulkTasks(f.ctx, { mode: 'atomic', ops: [{ clientItemId: 'c', op: 'create', input: { title: 'x', parentId: root.id, epicId: null } }] }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(f.row((await f.task({ epicId: null })).uuid)?.epicId).toBeNull();
    expect(await writeTask(f.ctx, 'update', child.id, { epicId: null }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await writeTask(f.ctx, 'update', root.id, { epicId: encodePublicId('epc', '019b0000-0000-7000-8000-00000000dead') }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    await f.write('cancel', other.id);
    expect(await writeTask(f.ctx, 'update', root.id, { epicId: other.id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'epic_closed' } } });
    const loose = await f.task();
    expect(await writeTask(f.ctx, 'update', loose.id, { parentId: child.id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.row(loose.uuid)?.epicId).toBe(e.uuid);
    expect(await writeTask(f.ctx, 'update', loose.id, { parentId: null, epicId: null }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.row(loose.uuid)?.epicId).toBeNull();
    await trashTask(f.ctx, 'delete', child.id, {}, f.deps, writeRequest, serializeTestWrite);
    await writeTask(f.ctx, 'update', root.id, { epicId: null }, f.deps, writeRequest, serializeTestWrite);
    expect(await trashTask(f.ctx, 'restore', child.id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.row(child.uuid)?.epicId).toBeNull();
    const orphan = await f.task({ epicId: e.id });
    await trashTask(f.ctx, 'delete', orphan.id, {}, f.deps, writeRequest, serializeTestWrite);
    await f.write('delete', e.id);
    expect(await trashTask(f.ctx, 'restore', orphan.id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.row(orphan.uuid)?.epicId).toBeNull();
  });

  it('refuses cascade-only reverts with the owning event and lets direct changes revert, also when a bulk folds both', async () => {
    const f = setup();
    const e = await f.epic();
    const other = await f.epic('Other');
    const root = await f.task({ epicId: e.id });
    const direct = await f.task({ parentId: root.id });
    const cascade = await f.task({ parentId: root.id });
    const result = await bulkTasks(f.ctx, { ops: [
      { clientItemId: 'a', op: 'update', id: root.id, input: { epicId: other.id } },
      { clientItemId: 'b', op: 'update', id: direct.id, input: { title: 'Renamed' } },
    ] }, f.deps, writeRequest, serializeTestWrite);
    expect(result.ok).toBe(true);
    const owner = f.eventOf(root.id);
    expect(f.eventOf(direct.id).causeEventId).toBeNull();
    expect(f.eventOf(cascade.id).causeEventId).toBe(owner.id);
    expect(await f.revert(f.eventOf(cascade.id))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'revert_unsupported', revertEventId: encodePublicId('aud', owner.id) } } });
    expect(await f.revert(f.eventOf(direct.id))).toMatchObject({ ok: true });
    expect(f.row(direct.uuid)).toMatchObject({ title: 'Task', epicId: other.uuid });
    expect(await f.revert(owner)).toMatchObject({ ok: true });
    expect([f.row(root.uuid)?.epicId, f.row(direct.uuid)?.epicId, f.row(cascade.uuid)?.epicId]).toEqual([e.uuid, e.uuid, e.uuid]);
    await writeTask(f.ctx, 'update', root.id, { epicId: other.id }, f.deps, writeRequest, serializeTestWrite);
    await f.write('cancel', e.id, { openTasks: 'keep' });
    expect(await f.revert(f.eventOf(root.id))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'epic_closed' } } });
    await f.write('reopen', e.id);
    await writeTask(f.ctx, 'update', root.id, { epicId: e.id }, f.deps, writeRequest, serializeTestWrite);
    await f.write('delete', other.id);
    expect(await f.revert(f.eventOf(root.id))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
  });

  it('points a cascade event at the last op of a bulk that rewrote the task', async () => {
    const f = setup();
    const e = await f.epic();
    const other = await f.epic('Other');
    const a = await f.task({ epicId: e.id });
    const sub = await f.task({ parentId: a.id });
    const grand = await f.task({ parentId: sub.id });
    const b = await f.task();
    expect(await bulkTasks(f.ctx, { ops: [
      { clientItemId: 'relink', op: 'update', id: a.id, input: { epicId: other.id } },
      { clientItemId: 'move', op: 'update', id: sub.id, input: { parentId: b.id } },
    ] }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect([f.row(a.uuid)?.epicId, f.row(sub.uuid)?.epicId, f.row(grand.uuid)?.epicId]).toEqual([other.uuid, null, null]);
    const move = f.eventOf(sub.id);
    expect(move.causeEventId).toBeNull();
    expect(f.eventOf(grand.id).causeEventId).toBe(move.id);
    expect(await f.revert(f.eventOf(grand.id))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'revert_unsupported', revertEventId: encodePublicId('aud', move.id) } } });
  });

  it('reverts epic events: update, delete and create, and Undo of a detaching close re-attaches its group', async () => {
    const f = setup();
    const e = await f.epic();
    const root = await f.task({ epicId: e.id });
    await f.write('update', e.id, { name: 'Renamed', color: 'red' });
    expect(await f.revert(f.eventOf(e.id, 'epic.update'))).toMatchObject({ ok: true, value: { response: expect.anything() } });
    expect(f.state.epics.find((x) => x.id === e.uuid)).toMatchObject({ name: 'Launch', color: 'gray' });
    expect(await f.revert(f.eventOf(e.id, 'epic.update'))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
    await f.write('complete', e.id, { openTasks: 'detach' });
    expect(f.row(root.uuid)?.epicId).toBeNull();
    const undo = await f.revert(f.eventOf(e.id, 'epic.completed'));
    expect(undo).toMatchObject({ ok: true });
    expect(f.state.epics.find((x) => x.id === e.uuid)).toMatchObject({ state: 'planned', completedAt: null });
    expect(f.row(root.uuid)?.epicId).toBe(e.uuid);
    await f.write('delete', e.id);
    expect(await f.revert(f.eventOf(e.id, 'epic.delete'))).toMatchObject({ ok: true });
    expect(f.state.epics.find((x) => x.id === e.uuid)?.deletedAt).toBeNull();
    expect(f.row(root.uuid)?.epicId).toBe(e.uuid);
    const fresh = await f.epic('Fresh');
    expect(await f.revert(f.eventOf(fresh.id, 'epic.create'))).toMatchObject({ ok: true });
    expect(f.state.epics.find((x) => x.id === fresh.uuid)?.deletedAt).not.toBeNull();
  });

  it('loads linked tasks only for the writes that change them and takes other progress from the aggregate', async () => {
    const f = setup();
    const e = await f.epic();
    await f.task({ epicId: e.id });
    const tasksLoaded: (boolean | undefined)[] = [];
    const snapshot = f.deps.catalog.snapshot;
    const deps = { ...f.deps, catalog: { ...f.deps.catalog, snapshot: (tenantId: string, selection?: Parameters<typeof snapshot>[1]) => {
      tasksLoaded.push(selection?.epicWrite?.tasks);
      return snapshot(tenantId, selection);
    } } };
    const commands: [EpicCommand, unknown][] = [['update', { name: 'Renamed' }], ['start', {}], ['complete', { openTasks: 'keep' }], ['reopen', {}]];
    for (const [command, input] of commands) expect(f.body(await writeEpic(f.ctx, command, e.id, input, deps, writeRequest, serializeTestWrite)).epic.progress).toMatchObject({ total: 1, notStarted: 1 });
    expect(tasksLoaded).toEqual([false, false, true, false]);
    const hidden = await writeEpic(f.as({ projectAccess: { mode: 'listed', projectIds: [] } }), 'update', e.id, { name: 'Again' }, deps, writeRequest, serializeTestWrite);
    expect(f.body(hidden).epic.progress.total).toBe(0);
  });

  it('computes progress over readable root tasks only', async () => {
    const f = setup();
    const e = await f.epic();
    const root = await f.task({ epicId: e.id });
    await f.task({ parentId: root.id });
    await writeTask(f.ctx, 'complete', (await f.task({ epicId: e.id })).id, {}, f.deps, writeRequest, serializeTestWrite);
    expect(await getEpic(f.ctx, e.id, f.deps)).toMatchObject({ ok: true, value: { progress: epicProgress([{ root: true, statusCategory: 'unstarted', pointsScheme: false, count: 1, estimate: 0, unestimated: 1 }, { root: true, statusCategory: 'completed', pointsScheme: false, count: 1, estimate: 0, unestimated: 1 }]) } });
    expect(await getEpic(f.as({ scopes: ['epics:read'] }), e.id, f.deps)).toMatchObject({ ok: true, value: { progress: { total: 0 } } });
    expect(await listEpics(f.as({ projectAccess: { mode: 'listed', projectIds: [] } }), {}, f.deps)).toMatchObject({ ok: true, value: { items: [{ progress: { total: 0 } }] } });
  });
});
