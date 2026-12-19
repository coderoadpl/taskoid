import * as contract from '@taskoid/contract';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { appError, decodePublicId, err, taskTransition } from '@taskoid/domain';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { addTask } from './tasks.js';
import { writeTask } from './task-update.js';
import { writeProject } from './projects.js';
import { writeSection } from './sections.js';
import { writeLabel } from './labels.js';
import { writeStatus } from './statuses.js';

const setup = async () => {
  const f = taskCatalogFixture();
  const add = async (input: unknown = { title: 'Task' }) => {
    const result = await addTask(f.ctx, input, f.deps, writeRequest, serializeTestWrite);
    if (!result.ok) throw new Error(JSON.stringify(result));
    return f.publicId('tsk', f.state.tasks.at(-1)?.id);
  };
  const id = await add();
  const write = (input: unknown, operation: 'update' | 'complete' | 'cancel' | 'reopen' = 'update', target = id, request = writeRequest) => writeTask(f.ctx, operation, target, input, f.deps, request, serializeTestWrite);
  const section = async (name: string, projectId = f.project.id) => {
    expect(await writeSection(f.ctx, 'create', null, { name, projectId: f.publicId('prj', projectId) }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    return f.publicId('sec', f.state.sections.at(-1)?.id);
  };
  return { ...f, add, id, write, section };
};

describe('task update plan/apply', () => {
  it('one PATCH with statusId, sectionId, projectId, position applies all or nothing', async () => {
    const f = await setup();
    await writeProject(f.ctx, 'create', null, { name: 'Target', key: 'TGT' }, f.deps, writeRequest, serializeTestWrite);
    const project = f.state.projects.at(-1);
    if (!project) throw new Error('Missing project');
    const projectId = f.publicId('prj', project.id);
    const sectionId = await f.section('Target section', project.id);
    const anchor = await f.add({ title: 'Anchor', projectId });
    const statusId = f.publicId('sts', f.state.statuses.find((s) => s.projectId === project.id && s.name === 'Review')?.id);
    const patch = { projectId, sectionId, statusId, position: { before: anchor } };
    const before = structuredClone(f.state);
    expect(await f.write({ ...patch, position: { before: f.id } })).toMatchObject({ ok: false });
    expect(f.state).toEqual(before);
    expect(await f.write(patch)).toMatchObject({ ok: true });
    const moved = f.state.tasks.find((t) => f.publicId('tsk', t.id) === f.id);
    expect(moved).toMatchObject({ projectId: project.id, ref: 'TGT-2', statusCategory: 'started', version: 2, statusId: decodePublicId('sts', statusId), sectionId: decodePublicId('sec', sectionId) });
    expect((moved?.rank ?? '') < (f.state.tasks.find((t) => f.publicId('tsk', t.id) === anchor)?.rank ?? '')).toBe(true);
    expect(f.writes.at(-1)?.audit).toHaveLength(1);
    expect(f.state.refNumbers[project.id]).toBe(3);
  });
  it('a move past a status WIP limit is applied and answers wip_exceeded; a move within it answers no warning', async () => {
    const f = await setup();
    const review = f.state.statuses.find((s) => s.projectId === f.project.id && s.name === 'Review');
    if (!review) throw new Error('Missing Review');
    const statusId = f.publicId('sts', review.id);
    expect(await writeStatus(f.ctx, 'update', statusId, { wipLimit: 1 }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.state.statuses.find((s) => s.id === review.id)?.wipLimit).toBe(1);
    const second = await f.add({ title: 'Second' });
    const body = (result: Awaited<ReturnType<typeof f.write>>) => {
      if (!result.ok || 'dryRun' in result.value) throw new Error(JSON.stringify(result));
      return z.object({ data: z.object({ warnings: z.array(z.unknown()).optional() }) }).parse(JSON.parse(result.value.response.body)).data;
    };
    expect(body(await f.write({ statusId, position: {} }))).not.toHaveProperty('warnings');
    expect(body(await f.write({ statusId, position: { after: f.id } }, 'update', second))).toEqual(expect.objectContaining({ warnings: [{ code: 'wip_exceeded', statusId, count: 2, limit: 1 }] }));
    expect(f.state.tasks.find((t) => f.publicId('tsk', t.id) === second)?.statusId).toBe(review.id);
    expect(await writeStatus(f.ctx, 'update', statusId, { wipLimit: null }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.state.statuses.find((s) => s.id === review.id)?.wipLimit).toBeNull();
  });
  it('a project move without a statusId warns when the destination status the server picks is over its WIP limit', async () => {
    const f = await setup();
    await writeProject(f.ctx, 'create', null, { name: 'Target', key: 'TGT' }, f.deps, writeRequest, serializeTestWrite);
    const project = f.state.projects.at(-1);
    if (!project) throw new Error('Missing project');
    const projectId = f.publicId('prj', project.id);
    const landing = f.state.statuses.find((s) => s.projectId === project.id && s.isDefault);
    if (!landing) throw new Error('Missing default status');
    const statusId = f.publicId('sts', landing.id);
    expect(await writeStatus(f.ctx, 'update', statusId, { wipLimit: 2 }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    await f.add({ title: 'There 1', projectId });
    await f.add({ title: 'There 2', projectId });
    const result = await f.write({ projectId });
    if (!result.ok || 'dryRun' in result.value) throw new Error(JSON.stringify(result));
    expect(z.object({ data: z.object({ warnings: z.array(z.unknown()).optional() }) }).parse(JSON.parse(result.value.response.body)).data.warnings)
      .toEqual([{ code: 'wip_exceeded', statusId, count: 3, limit: 2 }]);
  });
  it('moving a task between sections does not change its status', async () => {
    const f = await setup(); const first = await f.section('First'); const second = await f.section('Second');
    const statusId = f.state.tasks[0]?.statusId;
    expect(await f.write({ sectionId: first })).toMatchObject({ ok: true });
    expect(await f.write({ sectionId: second })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusId, version: 3 });
  });
  it('merges supplied fields only, clears nullable fields and replaces or patches labels', async () => {
    const f = await setup();
    for (const name of ['A', 'B']) await writeLabel(f.ctx, 'create', null, { name }, f.deps, writeRequest, serializeTestWrite);
    const a = f.publicId('lbl', f.state.labels[0]?.id); const b = f.publicId('lbl', f.state.labels[1]?.id);
    expect(await f.write({ description: 'Keep me', priority: 1, due: { kind: 'date', date: '2027-01-01' }, labelIds: [a], blocked: true, blockedReason: 'Waiting' })).toMatchObject({ ok: true });
    expect(await f.write({ title: 'New title', due: null, labelIds: { add: [b], remove: [a] }, blockedReason: null })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ title: 'New title', description: 'Keep me', priority: 1, due: null, labelIds: [f.state.labels[1]?.id], blocked: true, blockedReason: null, version: 3, updatedByActorId: f.ctx.identity.actor?.id });
    expect(await f.write({ labelIds: [] })).toMatchObject({ ok: true });
    expect(f.state.tasks[0]?.labelIds).toEqual([]);
  });
  it('completing a parent with open children returns open_subtasks; with cascade complete all complete', async () => {
    const f = await setup(); const child = await f.add({ title: 'Child', parentId: f.id }); await f.add({ title: 'Grandchild', parentId: child });
    const before = structuredClone(f.state);
    expect(await f.write({}, 'complete')).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'open_subtasks' } } });
    expect(f.state).toEqual(before);
    expect(await f.write({ cascade: 'complete' }, 'complete')).toMatchObject({ ok: true });
    expect(f.state.tasks.every((t) => t.statusCategory === 'completed' && t.completedAt === f.deps.clock.nowIso())).toBe(true);
    expect(f.writes.at(-1)?.audit).toHaveLength(3);
    expect(f.writes.at(-1)?.audit.every((event) => event.action === 'task.completed')).toBe(true);
    expect(new Set(f.writes.at(-1)?.audit.map((e) => e.entityId)).size).toBe(3);
  });
  it('POST /tasks/{id}/complete sets completedAt and emits one audit event', async () => {
    const f = await setup();
    expect(await f.write({}, 'complete')).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusCategory: 'completed', completedAt: f.deps.clock.nowIso(), cancelledAt: null });
    expect(f.writes.at(-1)?.audit).toHaveLength(1);
    expect(await f.write({}, 'reopen')).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusCategory: 'unstarted', completedAt: null, cancelledAt: null });
    expect(await f.write({}, 'cancel')).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusCategory: 'cancelled', completedAt: null, cancelledAt: f.deps.clock.nowIso() });
    expect(await f.write({}, 'complete')).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const backlog = f.publicId('sts', f.state.statuses.find((s) => s.category === 'backlog')?.id);
    expect(await f.write({ statusId: backlog }, 'reopen')).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusCategory: 'backlog', completedAt: null, cancelledAt: null });
  });
  it('PATCH terminal transitions have intent timestamps and cascade checks', async () => {
    const f = await setup(); const child = await f.add({ title: 'Child', parentId: f.id });
    const completed = f.publicId('sts', f.state.statuses.find((s) => s.category === 'completed')?.id);
    const started = f.publicId('sts', f.state.statuses.find((s) => s.category === 'started')?.id);
    expect(await f.write({ statusId: completed })).toMatchObject({ ok: false, error: { details: { reason: 'open_subtasks' } } });
    expect(await f.write({ statusId: completed, cascade: 'cancel' })).toMatchObject({ ok: true });
    expect(f.state.tasks.find((t) => f.publicId('tsk', t.id) === child)).toMatchObject({ statusCategory: 'cancelled' });
    expect(await f.write({ statusId: started })).toMatchObject({ ok: true });
    expect(f.state.tasks.find((t) => f.publicId('tsk', t.id) === f.id)).toMatchObject({ statusCategory: 'started', completedAt: null, cancelledAt: null });
  });
  it('moves descendants with stable ids and target category statuses and new refs', async () => {
    const f = await setup(); const child = await f.add({ title: 'Child', parentId: f.id });
    await writeProject(f.ctx, 'create', null, { name: 'Other', key: 'OTH' }, f.deps, writeRequest, serializeTestWrite);
    const projectId = f.publicId('prj', f.state.projects.at(-1)?.id);
    expect(await f.write({ projectId })).toMatchObject({ ok: true });
    expect(f.state.tasks.map((t) => t.ref).sort()).toEqual(['OTH-1', 'OTH-2']);
    expect(f.state.tasks.map((t) => f.publicId('tsk', t.id)).sort()).toEqual([f.id, child].sort());
    expect(f.writes.at(-1)?.audit).toHaveLength(2);
  });
  it('validates cycles, same project and maximum subtree depth', async () => {
    const f = await setup(); let parent = f.id;
    for (let depth = 1; depth <= 4; depth++) parent = await f.add({ title: `Depth ${depth}`, parentId: parent });
    expect(await addTask(f.ctx, { title: 'Too deep', parentId: parent }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write({ parentId: parent })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write({ parentId: f.id })).toMatchObject({ ok: false, error: { code: 'validation' } });
    const other = await f.add();
    expect(await f.write({ parentId: other })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write({ parentId: null }, 'update', parent)).toMatchObject({ ok: true });
  });
  it('stale If-Match returns 412 with details.current', async () => {
    const f = await setup();
    expect(await f.write({ title: 'Fresh' }, 'update', f.id, { ...writeRequest, ifMatch: '"1"' })).toMatchObject({ ok: true });
    const before = structuredClone(f.state);
    expect(await f.write({ title: 'Stale' }, 'update', f.id, { ...writeRequest, ifMatch: '"1"' })).toMatchObject({ ok: false, error: { code: 'precondition_failed', details: { current: { title: 'Fresh', version: 2 } } } });
    expect(f.state).toEqual(before);
  });
  it.each(['*', 'W/"1"', '"1", "2"', '1', '"0"', '"9007199254740992"'])('rejects malformed If-Match %s', async (ifMatch) => {
    const f = await setup(); expect(await f.write({ title: 'Updated' }, 'update', f.id, { ...writeRequest, ifMatch })).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('unknown fields have details.unknownFields and no mutation', async () => {
    const f = await setup(); const before = structuredClone(f.state);
    expect(await f.write({ version: 99 })).toMatchObject({ ok: false, error: { code: 'validation', details: { unknownFields: ['version'] } } });
    expect(f.state).toEqual(before);
  });
  it('dryRun and stored replay do not mutate or audit', async () => {
    const f = await setup(); const before = structuredClone(f.state);
    expect(await f.write({ title: 'Preview' }, 'update', f.id, { ...writeRequest, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.state).toEqual(before);
    const request = { ...writeRequest, idempotencyKey: 'update-1', requestHash: 'hash', ifMatch: '"1"' };
    const first = await f.write({ title: 'Stored' }, 'update', f.id, request);
    const replay = await f.write({ title: 'Stored' }, 'update', f.id, request);
    expect(replay).toMatchObject({ ok: true, value: { replayed: true } });
    if (!first.ok || !replay.ok || 'dryRun' in first.value || 'dryRun' in replay.value) throw new Error('Expected writes');
    expect(replay.value.response).toEqual(first.value.response); expect(f.writes).toHaveLength(2);
    expect(await f.write({ title: 'Updated' }, 'update', f.id, { ...request, requestHash: 'other' })).toMatchObject({ ok: false, error: { code: 'idempotency_key_reused' } });
  });
  it('redacts both sides of sensitive fields in a PATCH preview for a token without sensitive:read', async () => {
    const f = await setup();
    const id = await f.add({ title: 'Secret', description: 'Old body', blocked: true, blockedReason: 'Old reason', externalRefs: [{ source: 'gh', id: 'old-ref' }] });
    f.project.sensitivity = 'sensitive';
    const token = (scopes: string[]) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'all_including_future' as const } } });
    const input = { description: 'New body', blockedReason: 'New reason', externalRefs: [{ source: 'gh', id: 'new-ref' }] };
    const preview = (ctx: typeof f.ctx) => writeTask(ctx, 'update', id, input, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
    const secrets = ['Old body', 'Old reason', 'old-ref', 'New body', 'New reason', 'new-ref'];
    const blind = await preview(token(['tasks:update']));
    expect(blind).toMatchObject({ ok: true, value: { dryRun: true, changes: expect.arrayContaining([
      expect.objectContaining({ field: 'description', before: '[sensitive]', after: '[sensitive]' }),
      expect.objectContaining({ field: 'blockedReason', before: '[sensitive]', after: '[sensitive]' }),
      expect.objectContaining({ field: 'externalRefs', before: [], after: [] })]) } });
    for (const secret of secrets) expect(JSON.stringify(blind)).not.toContain(secret);
    for (const ctx of [token(['tasks:update', 'sensitive:read']), f.ctx]) {
      const seen = JSON.stringify(await preview(ctx));
      for (const secret of secrets) expect(seen).toContain(secret);
    }
    expect(f.state.tasks.find((task) => task.title === 'Secret')?.description).toBe('Old body');
  });
  it('refuses a token without sensitive:read to move a sensitive task and its subtasks to a normal project, and lets readers move it', async () => {
    const f = await setup();
    const id = await f.add({ title: 'Secret', description: 'Old body', blocked: true, blockedReason: 'Old reason', externalRefs: [{ source: 'gh', id: 'old-ref' }] });
    await f.add({ title: 'Child', description: 'Child body', parentId: id });
    await writeProject(f.ctx, 'create', null, { name: 'Open', key: 'OPN' }, f.deps, writeRequest, serializeTestWrite);
    const open = f.state.projects.at(-1)?.id ?? '';
    f.project.sensitivity = 'sensitive';
    const token = (scopes: string[]) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'all_including_future' as const } } });
    const move = (ctx: typeof f.ctx, dryRun: boolean) => writeTask(ctx, 'update', id, { projectId: f.publicId('prj', open) }, f.deps, { ...writeRequest, dryRun }, serializeTestWrite);
    const before = structuredClone(f.state);
    for (const dryRun of [true, false]) {
      const blind = await move(token(['tasks:read', 'tasks:update']), dryRun);
      expect(blind).toMatchObject({ ok: false, error: { code: 'insufficient_scope', details: { required: 'sensitive:read' } } });
      expect(JSON.stringify(blind)).not.toContain('Old body');
    }
    expect(f.state).toEqual(before);
    for (const ctx of [token(['tasks:update', 'sensitive:read']), f.ctx]) expect(JSON.stringify(await move(ctx, true))).toContain('Old body');
    expect(await move(token(['tasks:update', 'sensitive:read']), false)).toMatchObject({ ok: true });
    expect(f.state.tasks.filter((task) => task.title === 'Secret' || task.title === 'Child').map((task) => task.projectId)).toEqual([open, open]);
  });
  it('lets a token without sensitive:read move tasks that stay sensitive or start normal', async () => {
    const f = await setup();
    const id = await f.add({ title: 'Task' });
    await writeProject(f.ctx, 'create', null, { name: 'Vault', key: 'VLT' }, f.deps, writeRequest, serializeTestWrite);
    const vault = f.state.projects.at(-1);
    if (!vault) throw new Error('Missing project');
    const token = { ...f.ctx, identity: { ...f.ctx.identity, scopes: ['tasks:update'], projectAccess: { mode: 'all_including_future' as const } } };
    const move = (projectId: string) => writeTask(token, 'update', id, { projectId: f.publicId('prj', projectId) }, f.deps, writeRequest, serializeTestWrite);
    vault.sensitivity = 'sensitive';
    expect(await move(vault.id)).toMatchObject({ ok: true });
    f.project.sensitivity = 'sensitive';
    expect(await move(f.project.id)).toMatchObject({ ok: true });
    expect(await writeTask(token, 'update', id, { title: 'Renamed', position: {} }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
  });
  it('replans collisions and stale snapshots but propagates other failures', async () => {
    const f = await setup(); const apply = vi.spyOn(f.deps.catalog, 'apply');
    apply.mockResolvedValueOnce(err(appError('conflict', 'collision', { reason: 'rank_collision' })));
    expect(await f.write({ position: {} })).toMatchObject({ ok: true });
    apply.mockResolvedValueOnce(err(appError('internal', 'Failure')));
    expect(await f.write({ title: 'No' })).toMatchObject({ ok: false, error: { code: 'internal' } });
    apply.mockResolvedValue(err(appError('conflict', 'Stale', { reason: 'workspace_changed' })));
    expect(await f.write({ title: 'Updated' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('authorizes before reads and validates actors and task identifiers', async () => {
    const f = await setup(); const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
    const denied = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    expect(await writeTask(denied, 'update', f.id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false }); expect(snapshot).not.toHaveBeenCalled();
    expect(await writeTask({ ...f.ctx, identity: { ...f.ctx.identity, actor: null } }, 'complete', f.id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false });
    expect(await f.write({ title: 'Updated' }, 'update', 'bad')).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.write({ title: 'Updated' }, 'update', 'INB-999')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await f.write({ title: 'Ref' }, 'update', 'inb-1')).toMatchObject({ ok: true });
  });
  it('a token needs tasks:complete to enter or leave a terminal status and reaches only its listed projects', async () => {
    const f = await setup();
    const token = (scopes: string[], projectIds = [f.project.id]) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'listed' as const, projectIds } } });
    const as = (ctx: ReturnType<typeof token>, input: unknown, operation: 'update' | 'complete' | 'reopen' = 'update') => writeTask(ctx, operation, f.id, input, f.deps, writeRequest, serializeTestWrite);
    const statusOf = (category: string) => f.publicId('sts', f.state.statuses.find((s) => s.projectId === f.project.id && s.category === category)?.id);
    const updater = token(['tasks:read', 'tasks:update']);
    const missingComplete = { ok: false, error: { code: 'insufficient_scope', details: { required: 'tasks:complete' } } };
    expect(await as(updater, { statusId: statusOf('completed') })).toMatchObject(missingComplete);
    expect(await as(updater, {}, 'complete')).toMatchObject(missingComplete);
    expect(await as(token(['tasks:complete']), { title: 'Renamed' })).toMatchObject({ ok: false, error: { code: 'insufficient_scope', details: { required: 'tasks:update' } } });
    expect(await as(token(['tasks:complete']), {}, 'complete')).toMatchObject({ ok: true });
    expect(await as(updater, { statusId: statusOf('unstarted') })).toMatchObject(missingComplete);
    expect(await as(updater, {}, 'reopen')).toMatchObject(missingComplete);
    expect(await as(token(['tasks:update', 'tasks:complete']), { statusId: statusOf('unstarted') })).toMatchObject({ ok: true });
    expect(await as(updater, { title: 'Renamed' })).toMatchObject({ ok: true });
    expect(await writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const away = f.state.projects.at(-1)?.id ?? '';
    expect(await as(token(['tasks:update'], [away]), { title: 'Outside' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await as(updater, { projectId: f.publicId('prj', away) })).toMatchObject({ ok: false, error: { code: 'not_found', message: 'Project not found' } });
  });
  it('rejects invalid project, status, section, label, parent and assignee references', async () => {
    const f = await setup(); const unknown = f.deps.ids.nextId();
    for (const input of [{ projectId: f.publicId('prj', unknown) }, { statusId: f.publicId('sts', unknown) }, { sectionId: f.publicId('sec', unknown) }, { labelIds: [f.publicId('lbl', unknown)] }, { assigneeActorId: f.publicId('act', unknown) }, { parentId: f.publicId('tsk', unknown) }]) expect((await f.write(input)).ok).toBe(false);
    const started = f.publicId('sts', f.state.statuses.find((s) => s.category === 'started')?.id);
    expect((await f.write({ statusId: started }, 'complete')).ok).toBe(false);
    expect((await f.write({ statusId: started }, 'cancel')).ok).toBe(false);
    expect((await f.write({ statusId: f.publicId('sts', f.state.statuses.find((s) => s.category === 'completed')?.id) }, 'reopen')).ok).toBe(false);
    const other = await f.add({ title: 'External', externalRefs: [{ source: 'x', id: 'one' }] });
    expect(other).not.toBe(f.id);
    expect(await f.write({ externalRefs: [{ source: 'x', id: 'one' }] })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});

it.each(['update', 'reopen'] as const)('rejects cascade on %s without descendant writes', async (operation) => {
  const f = await setup();
  if (operation === 'reopen') expect((await f.write({}, 'complete')).ok).toBe(true);
  await f.add({ title: 'Child', parentId: f.id });
  const before = structuredClone(f.state); const writes = f.writes.length;
  expect(await f.write({ ...(operation === 'update' ? { title: 'Rename' } : {}), cascade: 'cancel' }, operation)).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(f.state).toEqual(before); expect(f.writes).toHaveLength(writes);
});
it('edits and completes a task retaining its archived section but rejects assigning that section', async () => {
  const f = await setup(); const section = await f.section('Archive');
  expect((await f.write({ sectionId: section })).ok).toBe(true);
  expect((await writeSection(f.ctx, 'archive', section, {}, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  expect((await f.write({ title: 'Renamed' })).ok).toBe(true);
  expect((await f.write({}, 'complete')).ok).toBe(true);
  expect(await f.write({ sectionId: section })).toMatchObject({ ok: false, error: { code: 'not_found' } });
  expect(f.state.tasks[0]?.sectionId).toBe(decodePublicId('sec', section));
});
it.each(['backlog', 'completed'] as const)('reopens without unstarted with %s default', async (category) => {
  const f = await setup(); expect((await f.write({}, 'complete')).ok).toBe(true);
  f.state.statuses = f.state.statuses.filter((s) => s.category !== 'unstarted').map((s) => ({ ...s, isDefault: s.category === category }));
  expect((await f.write({}, 'reopen')).ok).toBe(true);
  expect(f.state.tasks[0]).toMatchObject({ statusCategory: 'backlog', completedAt: null, cancelledAt: null });
});
it.each(['update', 'reopen'] as const)('domain target matches %s to explicit Started', async (operation) => {
  const f = await setup(); expect((await f.write({}, 'complete')).ok).toBe(true);
  const status = f.state.statuses.find((s) => s.name === 'Review'); if (!status) throw new Error('Missing status');
  const transition = taskTransition('completed', 'reopen', f.deps.clock.nowIso(), 'started');
  expect((await f.write({ statusId: f.publicId('sts', status.id) }, operation)).ok).toBe(true);
  if (!transition.ok) throw new Error('Missing transition');
  expect(f.state.tasks[0]).toMatchObject({ ...transition.value, statusId: status.id });
});
it.each([{}, { title: undefined }, { labelIds: {} }, { labelIds: { add: [], remove: [] } }])('rejects an empty PATCH %j without changing version or audit', async (patch) => {
  const f = await setup(); const before = structuredClone(f.state); const writes = f.writes.length;
  expect(await f.write(patch)).toMatchObject({ ok: false, error: { code: 'validation' } });
  expect(f.state).toEqual(before); expect(f.writes).toHaveLength(writes);
});
it('empty position explicitly moves to the end', async () => {
  const f = await setup(); await f.add(); expect((await f.write({ position: {} })).ok).toBe(true);
  const root = f.state.tasks.find((t) => f.publicId('tsk', t.id) === f.id);
  expect(root?.rank).toBe(f.state.tasks.map((t) => t.rank).sort().at(-1));
});
it('reads snapshot before replay when another request commits during snapshot acquisition', async () => {
  const f = await setup(); const read = f.deps.catalog.snapshot; let committed: unknown;
  const request = { ...writeRequest, ifMatch: '"1"', idempotencyKey: 'racing-replay' };
  const serialize = (data: Parameters<typeof serializeTestWrite>[0]) => ({ ...serializeTestWrite(data), headers: { ETag: '"2"' } });
  vi.spyOn(f.deps.catalog, 'snapshot').mockImplementationOnce(async (...args) => {
    committed = await writeTask(f.ctx, 'update', f.id, { title: 'Raced' }, f.deps, request, serialize);
    return read(...args);
  });
  const result = await writeTask(f.ctx, 'update', f.id, { title: 'Raced' }, f.deps, request, serialize);
  expect(result).toMatchObject({ ok: true, value: { replayed: true, response: { headers: { ETag: '"2"' } } } });
  if (!result.ok || 'dryRun' in result.value) throw new Error('Missing replay');
  expect(committed).toMatchObject({ ok: true, value: { response: result.value.response } });
  expect(f.writes.flatMap((w) => w.audit).filter((a) => a.action === 'task.update')).toHaveLength(1);
});
it.each([10, 1000])('plans %i descendants with bounded task serialization', async (count) => {
  const f = await setup(); const root = f.state.tasks[0]; if (!root) throw new Error('Missing root');
  const serialize = vi.spyOn(contract, 'taskToWire');
  let descriptionReads = 0;
  for (let i = 0; i < count; i++) f.state.tasks.push({ ...root, id: f.deps.ids.nextId(), parentId: root.id, ref: 'INB-' + (i + 2), get description() { descriptionReads++; return 'body'; } });
  expect((await f.write({ cascade: 'complete' }, 'complete')).ok).toBe(true);
  expect(descriptionReads).toBeLessThanOrEqual(count * 4);
  expect(serialize.mock.calls.length).toBeLessThanOrEqual(count * 5 + 10);
  serialize.mockRestore();
  expect(f.writes.at(-1)?.audit.filter((a) => a.action === 'task.completed')).toHaveLength(count + 1);
  expect(f.writes.at(-1)?.rows.filter((r) => r.kind === 'task')).toHaveLength(1);
});
