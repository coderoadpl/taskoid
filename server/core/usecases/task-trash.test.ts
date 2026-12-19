import { describe, expect, it } from 'vitest';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { addTask } from './tasks.js';
import { trashTask } from './task-trash.js';
import { writeProject } from './projects.js';
import { writeSection } from './sections.js';
import { writeLabel } from './labels.js';

const setup = async () => {
  const f = taskCatalogFixture();
  const add = async (input: Record<string, unknown> = {}) => {
    const result = await addTask(f.ctx, { title: 'Task', ...input }, f.deps, writeRequest, serializeTestWrite);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const task = f.state.tasks.at(-1);
    if (!task) throw new Error('Task was not written');
    return { id: f.publicId('tsk', task.id), uuid: task.id, ref: task.ref };
  };
  const run = (operation: 'delete' | 'restore', id: string, request = writeRequest, input: unknown = {}) => trashTask(f.ctx, operation, id, input, f.deps, request, serializeTestWrite);
  const row = (uuid: string) => {
    const task = f.state.tasks.find((t) => t.id === uuid);
    if (!task) throw new Error('Missing task');
    return task;
  };
  return { ...f, add, run, row };
};

describe('task trash', () => {
  it('soft-deletes the task and its live subtree in one plan with one event per task and a purge job', async () => {
    const f = await setup();
    const parent = await f.add();
    const child = await f.add({ parentId: parent.id });
    const grandchild = await f.add({ parentId: child.id });
    const other = await f.add();
    expect(await f.run('delete', parent.ref)).toMatchObject({ ok: true });
    const write = f.writes.at(-1);
    expect(write?.audit.map((event) => event.action)).toEqual(['task.delete', 'task.delete', 'task.delete']);
    expect(write?.jobs).toEqual([{ name: 'trash.purge', tenantId: null, payload: {}, runAt: '2026-12-25T00:05:00.000Z', dedupeKey: 'trash.purge:2026-12-25' }]);
    const group = f.row(parent.uuid).deletionId;
    expect(group).not.toBeNull();
    for (const task of [parent, child, grandchild]) expect(f.row(task.uuid)).toMatchObject({ deletedAt: '2026-11-24T00:00:00.000Z', deletionId: group, version: 2 });
    expect(f.row(other.uuid)).toMatchObject({ deletedAt: null, version: 1 });
    expect(await f.run('delete', parent.id)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('guards deletes by version, agents and malformed input', async () => {
    const f = await setup();
    const task = await f.add();
    expect(await f.run('delete', task.id, { ...writeRequest, ifMatch: '"7"' })).toMatchObject({ ok: false, error: { code: 'precondition_failed', details: { current: { id: task.id } } } });
    expect(await f.run('delete', task.id, { ...writeRequest, ifMatch: 'W/"1"' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.run('delete', 'nope')).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.run('delete', task.id, writeRequest, { extra: true })).toMatchObject({ ok: false, error: { code: 'validation' } });
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agent = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, kind: 'agent' as const } } };
    expect(await trashTask(agent, 'delete', task.id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    const visitor = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    expect(await trashTask(visitor, 'restore', task.id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await f.run('delete', task.id, { ...writeRequest, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.row(task.uuid).deletedAt).toBeNull();
  });

  it('a token needs tasks:delete and reaches only tasks in its listed projects', async () => {
    const f = await setup();
    const task = await f.add();
    const token = (scopes: string[], projectIds = [f.project.id]) => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'listed' as const, projectIds } } });
    const as = (ctx: ReturnType<typeof token>, operation: 'delete' | 'restore') => trashTask(ctx, operation, task.id, {}, f.deps, writeRequest, serializeTestWrite);
    expect(await as(token(['tasks:read', 'tasks:update']), 'delete')).toMatchObject({ ok: false, error: { code: 'insufficient_scope', details: { required: 'tasks:delete' } } });
    expect(await as(token(['tasks:delete'], []), 'delete')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(f.row(task.uuid).deletedAt).toBeNull();
    expect(await as(token(['tasks:delete']), 'delete')).toMatchObject({ ok: true });
    expect(await as(token(['tasks:read', 'tasks:update']), 'restore')).toMatchObject({ ok: false, error: { code: 'insufficient_scope' } });
    expect(await as(token(['tasks:delete'], []), 'restore')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await as(token(['tasks:delete']), 'restore')).toMatchObject({ ok: true });
  });

  it('restores exactly the deletion group and refuses live, orphaned or parentless restores', async () => {
    const f = await setup();
    const parent = await f.add();
    const child = await f.add({ parentId: parent.id });
    expect(await f.run('delete', child.id)).toMatchObject({ ok: true });
    expect(await f.run('delete', parent.id)).toMatchObject({ ok: true });
    expect(await f.run('restore', child.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'parent_trashed' } } });
    expect(await f.run('restore', parent.ref, { ...writeRequest, ifMatch: '"1"' })).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await f.run('restore', parent.ref)).toMatchObject({ ok: true });
    expect(f.writes.at(-1)?.audit.map((event) => event.action)).toEqual(['task.restore']);
    expect(f.row(parent.uuid)).toMatchObject({ deletedAt: null, deletionId: null, version: 3 });
    expect(f.row(child.uuid).deletedAt).not.toBeNull();
    expect(await f.run('restore', parent.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'not_trashed' } } });
    expect(await f.run('restore', 'INB-99')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await f.run('restore', child.id)).toMatchObject({ ok: true });

    await writeProject(f.ctx, 'create', null, { key: 'GONE', name: 'Gone' }, f.deps, writeRequest, serializeTestWrite);
    const project = f.state.projects.at(-1);
    if (!project) throw new Error('Missing project');
    const orphan = await f.add({ projectId: f.publicId('prj', project.id) });
    expect(await f.run('delete', orphan.id)).toMatchObject({ ok: true });
    f.state.projects = f.state.projects.map((p) => p.id === project.id ? { ...p, deletedAt: '2026-11-24T00:00:00.000Z' } : p);
    expect(await f.run('restore', orphan.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'project_deleted' } } });
  });

  it('repairs refs, ranks, statuses, sections and labels that changed while the task was trashed', async () => {
    const f = await setup();
    await writeSection(f.ctx, 'create', null, { projectId: f.publicId('prj', f.project.id), name: 'Lane' }, f.deps, writeRequest, serializeTestWrite);
    const section = f.state.sections.at(-1);
    await writeLabel(f.ctx, 'create', null, { name: 'Tag' }, f.deps, writeRequest, serializeTestWrite);
    const label = f.state.labels.at(-1);
    const review = f.state.statuses.find((s) => s.name === 'Review');
    if (!section || !label || !review) throw new Error('Missing catalog');
    const task = await f.add({ sectionId: f.publicId('sec', section.id), labelIds: [f.publicId('lbl', label.id)], statusId: f.publicId('sts', review.id) });
    expect(await f.run('delete', task.id)).toMatchObject({ ok: true });
    const trashed = f.row(task.uuid);
    const intruder = await f.add();
    f.state.tasks = f.state.tasks.map((t) => t.id === intruder.uuid ? { ...t, ref: trashed.ref, rank: trashed.rank } : t);
    f.state.sections = f.state.sections.filter((s) => s.id !== section.id);
    f.state.statuses = f.state.statuses.filter((s) => s.id !== review.id);
    f.state.labels = f.state.labels.map((l) => ({ ...l, deletedAt: '2026-11-24T00:00:00.000Z' }));
    expect(await f.run('restore', task.id)).toMatchObject({ ok: true });
    const restored = f.row(task.uuid);
    expect(restored).toMatchObject({ sectionId: null, labelIds: [], statusCategory: 'started', deletedAt: null });
    expect(restored.statusId).not.toBe(review.id);
    expect(restored.ref).not.toBe(trashed.ref);
    expect(restored.rank > trashed.rank).toBe(true);
    const done = f.state.statuses.find((s) => s.category === 'completed');
    const terminal = await f.add({ statusId: f.publicId('sts', done?.id), allowTerminal: true });
    expect(await f.run('delete', terminal.id)).toMatchObject({ ok: true });
    f.state.statuses = f.state.statuses.filter((s) => s.category !== 'completed');
    expect(await f.run('restore', terminal.id)).toMatchObject({ ok: true });
    expect(f.row(terminal.uuid)).toMatchObject({ statusCategory: 'unstarted', completedAt: null });
    const last = await f.add({ title: 'No statuses' });
    expect(await f.run('delete', last.id)).toMatchObject({ ok: true });
    f.state.statuses = [];
    expect(await f.run('restore', last.id)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'no_status' } } });
  });
});
