import { describe, expect, it } from 'vitest';
import { decodePublicId, encodePublicId, type AuditEvent } from '@taskoid/domain';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import type { Ctx } from '../context.js';
import { revertAudit } from './audit-revert.js';
import { addTask } from './tasks.js';
import { writeTask } from './task-update.js';
import { trashTask } from './task-trash.js';
import { writeProject } from './projects.js';
import { writeLabel } from './labels.js';
import { writeStatus } from './statuses.js';
import { writeSection } from './sections.js';

const setup = () => {
  const f = taskCatalogFixture();
  const events = new Map<string, AuditEvent>();
  const deps = { ...f.deps, audit: { list: async () => [], find: async (_tenantId: string, id: string) => events.get(id) ?? null } };
  const record = (at = '2026-11-23T00:00:00.000Z') => {
    const write = f.writes.at(-1);
    if (!write) throw new Error('Nothing was written');
    const recorded = write.audit.map((entry, i) => {
      const event: AuditEvent = {
        id: entry.id, tenantId: 'tenant', seq: String(events.size + i + 1), at, actorUserId: 'user', actorId: f.ctx.identity.actor?.id ?? null,
        tokenId: null, sessionId: 'session-1', host: null, source: 'api', requestId: 'request', idempotencyKey: null, planId: null, revertedEventId: null,
        entityType: entry.entityType, entityId: entry.entityId, action: entry.action, changes: entry.changes,
      };
      events.set(event.id, event);
      return encodePublicId('aud', event.id) ?? '';
    });
    return recorded;
  };
  const expectOk = async (result: Promise<{ ok: boolean }>) => {
    const value = await result;
    if (!value.ok) throw new Error(JSON.stringify(value));
  };
  const revert = (id: string | undefined, ctx: Ctx = f.ctx, input: unknown = {}) => revertAudit(ctx, id ?? '', input, deps, writeRequest, serializeTestWrite);
  const task = async (input: Record<string, unknown> = {}) => {
    await expectOk(addTask(f.ctx, { title: 'Task', ...input }, f.deps, writeRequest, serializeTestWrite));
    const created = f.state.tasks.at(-1);
    if (!created) throw new Error('Missing task');
    return { uuid: created.id, id: f.publicId('tsk', created.id), event: record()[0] };
  };
  const row = (uuid: string) => f.state.tasks.find((t) => t.id === uuid);
  const plant = (patch: Partial<AuditEvent>) => {
    const event: AuditEvent = {
      id: '019b0000-0000-7000-8000-0000000ccccc', tenantId: 'tenant', seq: '999', at: '2026-11-23T00:00:00.000Z', actorUserId: 'user', actorId: f.ctx.identity.actor?.id ?? null,
      tokenId: null, sessionId: null, host: null, source: 'api', requestId: 'request', idempotencyKey: null, planId: null, revertedEventId: null,
      entityType: 'task', entityId: 'tsk_00000000000000000000000000', action: 'task.update', changes: [], ...patch,
    };
    events.set(event.id, event);
    return encodePublicId('aud', event.id) ?? '';
  };
  return { ...f, deps, events, record, revert, task, row, expectOk, plant };
};

describe('audit revert', () => {
  it('restores before values of an unchanged task, refuses a changed one and records the reverted event', async () => {
    const f = setup();
    const task = await f.task({ title: 'Before' });
    await f.expectOk(writeTask(f.ctx, 'update', task.id, { title: 'After', priority: 1 }, f.deps, writeRequest, serializeTestWrite));
    const [update] = f.record();
    expect(await f.revert(update, f.ctx, { extra: true })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.revert(update)).toMatchObject({ ok: true });
    expect(f.row(task.uuid)).toMatchObject({ title: 'Before', priority: 4, version: 3 });
    expect(f.writes.at(-1)?.audit).toEqual([expect.objectContaining({ action: 'task.revert', revertedEventId: decodePublicId('aud', update) })]);
    expect(await f.revert(update)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
  });

  it('checks age, authorship, entity type and ids before planning', async () => {
    const f = setup();
    const task = await f.task();
    const [old] = await (async () => {
      await f.expectOk(writeTask(f.ctx, 'update', task.id, { title: 'Aged' }, f.deps, writeRequest, serializeTestWrite));
      return f.record('2026-11-10T00:00:00.000Z');
    })();
    expect(await f.revert(old)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    expect(await f.revert('aud_nope')).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.revert(encodePublicId('aud', '019b0000-0000-7000-8000-0000000fffff') ?? '')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const admin = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: 'admin' as const, actor: { ...actor, id: '019b0000-0000-7000-8000-0000000eeeee' } } };
    f.state.actors.push({ id: '019b0000-0000-7000-8000-0000000eeeee', disabledAt: null });
    expect(await f.revert(task.event, admin)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const visitor = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    expect(await f.revert(task.event, visitor)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await f.revert(f.plant({ entityType: 'workspace' }))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.revert(f.plant({ entityId: 'prj_00000000000000000000000000' }))).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('turns task create and restore events into deletes and delete events into restores', async () => {
    const f = setup();
    const task = await f.task();
    await f.expectOk(trashTask(f.ctx, 'delete', task.id, {}, f.deps, writeRequest, serializeTestWrite));
    const [deletion] = f.record();
    await f.expectOk(f.revert(deletion));
    expect(f.row(task.uuid)).toMatchObject({ deletedAt: null, version: 3 });
    const [restore] = f.record();
    await f.expectOk(f.revert(restore));
    expect(f.row(task.uuid)?.deletedAt).not.toBeNull();
    expect(f.writes.at(-1)?.audit[0]?.action).toBe('task.revert');
    const fresh = await f.task();
    await f.expectOk(f.revert(fresh.event));
    expect(f.row(fresh.uuid)?.deletedAt).not.toBeNull();
  });

  it('refuses a task field revert whose old references are gone', async () => {
    const f = setup();
    await f.expectOk(writeLabel(f.ctx, 'create', null, { name: 'Gone' }, f.deps, writeRequest, serializeTestWrite));
    const label = f.state.labels.at(-1);
    const task = await f.task({ labelIds: [f.publicId('lbl', label?.id)] });
    await f.expectOk(writeTask(f.ctx, 'update', task.id, { labelIds: [], title: 'Edited' }, f.deps, writeRequest, serializeTestWrite));
    const [edit] = f.record();
    f.state.labels = f.state.labels.map((l) => ({ ...l, deletedAt: '2026-11-24T00:00:00.000Z' }));
    expect(await f.revert(edit)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });

  it('reverts project key changes with their task refs and project lifecycle events', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'OLD', name: 'Old' }, f.deps, writeRequest, serializeTestWrite));
    const project = f.state.projects.at(-1);
    if (!project) throw new Error('Missing project');
    const [created] = f.record();
    const projectId = f.publicId('prj', project.id);
    const task = await f.task({ projectId });
    await f.expectOk(writeProject(f.ctx, 'update', projectId, { key: 'NEW' }, f.deps, writeRequest, serializeTestWrite));
    const [rename] = f.record();
    await f.expectOk(f.revert(rename));
    expect(f.state.projects.find((p) => p.id === project.id)?.key).toBe('OLD');
    expect(f.row(task.uuid)?.ref).toBe('OLD-1');
    expect(await f.revert(created)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.expectOk(writeProject(f.ctx, 'delete', projectId, {}, f.deps, writeRequest, serializeTestWrite));
    const [deletion] = f.record();
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    expect(await revertAudit(f.ctx, deletion ?? '', {}, f.deps, { ...writeRequest, sessionId: null }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await f.expectOk(f.revert(deletion));
    expect(f.state.projects.find((p) => p.id === project.id)?.deletedAt).toBeNull();
    const inbox = f.state.projects.find((p) => p.isInbox);
    if (!inbox) throw new Error('Missing Inbox');
    const inboxCreate = f.plant({ entityType: 'project', entityId: f.publicId('prj', inbox.id), action: 'project.create', changes: [{ field: 'version', before: null, after: inbox.version }] });
    expect(await f.revert(inboxCreate)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });

  it('refuses to trash a project with live subprojects and to revert sensitivity without a session', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'TOP', name: 'Parent' }, f.deps, writeRequest, serializeTestWrite));
    const parent = f.state.projects.at(-1);
    if (!parent) throw new Error('Missing project');
    const [parentCreate] = f.record();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'SUB', name: 'Child', parentId: f.publicId('prj', parent.id) }, f.deps, writeRequest, serializeTestWrite));
    const writes = f.writes.length;
    expect(await f.revert(parentCreate)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
    expect(f.writes).toHaveLength(writes);
    expect(f.state.projects.find((p) => p.id === parent.id)?.deletedAt).toBeNull();
    await f.expectOk(writeProject(f.ctx, 'update', f.publicId('prj', parent.id), { sensitivity: 'sensitive' }, f.deps, writeRequest, serializeTestWrite));
    const [sensitivity] = f.record();
    expect(await revertAudit(f.ctx, sensitivity ?? '', {}, f.deps, { ...writeRequest, sessionId: null }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await f.expectOk(f.revert(sensitivity));
    expect(f.state.projects.find((p) => p.id === parent.id)?.sensitivity).toBe('normal');
  });

  it('reverts label creation with its task links and refuses a taken name', async () => {
    const f = setup();
    await f.expectOk(writeLabel(f.ctx, 'create', null, { name: 'Tag' }, f.deps, writeRequest, serializeTestWrite));
    const label = f.state.labels.at(-1);
    if (!label) throw new Error('Missing label');
    const [created] = f.record();
    const task = await f.task({ labelIds: [f.publicId('lbl', label.id)] });
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agent = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, kind: 'agent' as const } } };
    expect(await f.revert(created, agent)).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    await f.expectOk(f.revert(created));
    expect(f.row(task.uuid)?.labelIds).toEqual([]);
    expect(f.state.labels.find((l) => l.id === label.id)?.deletedAt).not.toBeNull();
    const [deletion] = f.record();
    await f.expectOk(writeLabel(f.ctx, 'create', null, { name: 'tag' }, f.deps, writeRequest, serializeTestWrite));
    expect(await f.revert(deletion)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.expectOk(writeLabel(f.ctx, 'update', f.publicId('lbl', f.state.labels.at(-1)?.id), { name: 'Other' }, f.deps, writeRequest, serializeTestWrite));
    const [rename] = f.record();
    await f.expectOk(f.revert(rename));
    expect(f.state.labels.at(-1)?.name).toBe('tag');
  });

  it('reinserts deleted statuses and sections and deletes unused created ones', async () => {
    const f = setup();
    const projectId = f.publicId('prj', f.project.id);
    await f.expectOk(writeStatus(f.ctx, 'create', null, { projectId, name: 'QA', category: 'started' }, f.deps, writeRequest, serializeTestWrite));
    const status = f.state.statuses.at(-1);
    if (!status) throw new Error('Missing status');
    const [statusCreate] = f.record();
    await f.expectOk(writeStatus(f.ctx, 'delete', f.publicId('sts', status.id), {}, f.deps, writeRequest, serializeTestWrite));
    const [statusDelete] = f.record();
    expect(await f.revert(statusCreate)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.expectOk(f.revert(statusDelete));
    const [statusRevert] = f.record();
    expect(f.state.statuses.find((s) => s.id === status.id)).toMatchObject({ name: 'QA', createdAt: status.createdAt, version: 3 });
    expect(await f.revert(statusDelete)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.task({ statusId: f.publicId('sts', status.id) });
    expect(await f.revert(statusRevert)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });

    await f.expectOk(writeSection(f.ctx, 'create', null, { projectId, name: 'Lane' }, f.deps, writeRequest, serializeTestWrite));
    const section = f.state.sections.at(-1);
    if (!section) throw new Error('Missing section');
    const [sectionCreate] = f.record();
    await f.expectOk(f.revert(sectionCreate));
    expect(f.state.sections.some((s) => s.id === section.id)).toBe(false);
    const [sectionRevert] = f.record();
    await f.expectOk(f.revert(sectionRevert));
    expect(f.state.sections.find((s) => s.id === section.id)).toMatchObject({ name: 'Lane' });
    const defaultStatus = f.state.statuses.find((s) => s.isDefault && s.projectId === f.project.id);
    const todo = f.state.statuses.find((s) => s.name === 'In progress' && s.projectId === f.project.id);
    if (!defaultStatus || !todo) throw new Error('Missing statuses');
    await f.expectOk(writeStatus(f.ctx, 'update', f.publicId('sts', todo.id), { isDefault: true }, f.deps, writeRequest, serializeTestWrite));
    const [promote] = f.record();
    expect(await f.revert(promote)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });
});
