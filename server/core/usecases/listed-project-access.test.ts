import { describe, expect, it } from 'vitest';
import type { Identity } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { addTask } from './tasks.js';
import { writeTask } from './task-update.js';
import { trashTask } from './task-trash.js';
import { bulkTasks } from './task-bulk.js';
import { writeProject } from './projects.js';
import { writeStatus } from './statuses.js';
import { writeSection } from './sections.js';
import { listLabels, writeLabel } from './labels.js';
import { getProjectChild, listProjectChildren } from './project-children.js';

const setup = async () => {
  const f = taskCatalogFixture();
  const newProject = async (input: Record<string, unknown>) => {
    expect(await writeProject(f.ctx, 'create', null, input, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const created = f.state.projects.at(-1);
    if (!created) throw new Error('Missing project');
    return { uuid: created.id, id: f.publicId('prj', created.id) };
  };
  const other = await newProject({ name: 'Other', key: 'OTH' });
  const add = async (input: Record<string, unknown> = {}) => {
    const result = await addTask(f.ctx, { title: 'Task', ...input }, f.deps, writeRequest, serializeTestWrite);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const task = f.state.tasks.at(-1);
    if (!task) throw new Error('Missing task');
    return f.publicId('tsk', task.id);
  };
  const mine = await add({ title: 'Mine' });
  const theirs = await add({ title: 'Theirs', projectId: other.id });
  const as = (patch: Partial<Identity>): Ctx => ({ ...f.ctx, identity: { ...f.ctx.identity, ...patch } });
  const listed = as({ projectAccess: { mode: 'listed', projectIds: [f.project.id] } });
  const statusOf = (projectId: string) => f.publicId('sts', f.state.statuses.find((s) => s.projectId === projectId)?.id);
  return { ...f, newProject, other, add, mine, theirs, listed, statusOf, inbox: f.publicId('prj', f.project.id) };
};

const notFound = { ok: false, error: { code: 'not_found' } };
const forbidden = { ok: false, error: { code: 'forbidden' } };

describe('a listed-project token', () => {
  it('changes tasks in its projects and finds nothing outside them, even with a stale If-Match', async () => {
    const f = await setup();
    const write = (operation: 'update' | 'complete' | 'cancel' | 'reopen', id: string, input: unknown = {}, request = writeRequest) =>
      writeTask(f.listed, operation, id, input, f.deps, request, serializeTestWrite);
    expect(await write('update', f.mine, { title: 'Renamed' })).toMatchObject({ ok: true });
    expect(await write('complete', f.mine)).toMatchObject({ ok: true });
    expect(await write('reopen', f.mine)).toMatchObject({ ok: true });
    expect(await write('cancel', f.mine)).toMatchObject({ ok: true });
    const before = structuredClone(f.state);
    for (const operation of ['update', 'complete', 'cancel', 'reopen'] as const) {
      expect(await write(operation, f.theirs, operation === 'update' ? { title: 'Leak' } : {})).toMatchObject(notFound);
    }
    expect(await write('update', f.theirs, { title: 'Leak' }, { ...writeRequest, ifMatch: '"99"' })).toMatchObject(notFound);
    expect(await write('update', f.mine, { projectId: f.other.id })).toMatchObject(notFound);
    expect(f.state).toEqual(before);
  });

  it('cannot trash or restore a task outside its projects', async () => {
    const f = await setup();
    const trash = (ctx: Ctx, operation: 'delete' | 'restore', id: string) => trashTask(ctx, operation, id, {}, f.deps, writeRequest, serializeTestWrite);
    expect(await trash(f.listed, 'delete', f.theirs)).toMatchObject(notFound);
    expect(await trash(f.ctx, 'delete', f.theirs)).toMatchObject({ ok: true });
    expect(await trash(f.listed, 'restore', f.theirs)).toMatchObject(notFound);
    expect(await trash(f.listed, 'delete', f.mine)).toMatchObject({ ok: true });
    expect(await trash(f.listed, 'restore', f.mine)).toMatchObject({ ok: true });
  });

  it('rejects an atomic bulk that touches an unlisted task and applies only reachable ops in partial mode', async () => {
    const f = await setup();
    const bulk = (input: unknown) => bulkTasks(f.listed, input, f.deps, writeRequest, serializeTestWrite);
    const before = structuredClone(f.state);
    expect(await bulk({ ops: [
      { clientItemId: 'mine', op: 'update', id: f.mine, input: { title: 'Fine' } },
      { clientItemId: 'theirs', op: 'complete', id: f.theirs },
      { clientItemId: 'create', op: 'create', input: { title: 'Elsewhere', projectId: f.other.id } },
    ] })).toMatchObject({ ok: false, error: { code: 'not_found', details: { errors: [
      { clientItemId: 'theirs', problem: { code: 'not_found' } },
      { clientItemId: 'create', problem: { code: 'not_found' } },
    ] } } });
    expect(f.state).toEqual(before);
    const partial = await bulk({ mode: 'partial', ops: [
      { clientItemId: 'mine', op: 'update', id: f.mine, input: { title: 'Fine' } },
      { clientItemId: 'theirs', op: 'delete', id: f.theirs },
    ] });
    if (!partial.ok || 'dryRun' in partial.value) throw new Error('Expected an applied bulk');
    expect(JSON.parse(partial.value.response.body).data.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false]);
    expect(f.state.tasks.find((t) => f.publicId('tsk', t.id) === f.theirs)?.deletedAt).toBeNull();
  });

  it('reads and writes statuses and sections only in its projects', async () => {
    const f = await setup();
    expect(await listProjectChildren(f.listed, 'status', { projectId: f.inbox }, f.deps)).toMatchObject({ ok: true });
    expect(await listProjectChildren(f.listed, 'status', { projectId: f.other.id }, f.deps)).toMatchObject(notFound);
    expect(await listProjectChildren(f.listed, 'section', { projectId: f.other.id }, f.deps)).toMatchObject(notFound);
    expect(await getProjectChild(f.listed, 'status', f.statusOf(f.other.uuid), f.deps)).toMatchObject(notFound);
    expect(await getProjectChild(f.listed, 'status', f.statusOf(f.project.id), f.deps)).toMatchObject({ ok: true });
    const status = (ctx: Ctx, command: 'create' | 'update' | 'delete', id: string | null, input: unknown) => writeStatus(ctx, command, id, input, f.deps, writeRequest, serializeTestWrite);
    const section = (ctx: Ctx, command: 'create' | 'update' | 'delete' | 'archive', id: string | null, input: unknown) => writeSection(ctx, command, id, input, f.deps, writeRequest, serializeTestWrite);
    const before = structuredClone(f.state);
    expect(await status(f.listed, 'create', null, { projectId: f.other.id, name: 'Leak', category: 'started' })).toMatchObject(notFound);
    expect(await status(f.listed, 'update', f.statusOf(f.other.uuid), { name: 'Leak' })).toMatchObject(notFound);
    expect(await section(f.listed, 'create', null, { projectId: f.other.id, name: 'Leak' })).toMatchObject(notFound);
    expect(f.state).toEqual(before);
    expect(await section(f.ctx, 'create', null, { projectId: f.other.id, name: 'Theirs' })).toMatchObject({ ok: true });
    const theirs = f.publicId('sec', f.state.sections.at(-1)?.id);
    expect(await getProjectChild(f.listed, 'section', theirs, f.deps)).toMatchObject(notFound);
    for (const command of ['update', 'archive', 'delete'] as const) {
      expect(await section(f.listed, command, theirs, command === 'update' ? { name: 'Leak' } : {})).toMatchObject(notFound);
    }
    expect(await section(f.listed, 'create', null, { projectId: f.inbox, name: 'Mine' })).toMatchObject({ ok: true });
    expect(await status(f.listed, 'update', f.statusOf(f.project.id), { name: 'Queued' })).toMatchObject({ ok: true });
  });

  it('reads the workspace label set but never changes it', async () => {
    const f = await setup();
    expect(await listLabels(f.listed, {}, f.deps)).toMatchObject({ ok: true });
    expect(await writeLabel(f.listed, 'create', null, { name: 'Shared' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject(forbidden);
    expect(await writeLabel(f.ctx, 'create', null, { name: 'Shared' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const label = f.publicId('lbl', f.state.labels.at(-1)?.id);
    expect(await writeLabel(f.listed, 'update', label, { name: 'Renamed' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject(forbidden);
    expect(await writeLabel(f.listed, 'delete', label, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject(forbidden);
  });

  it('edits its projects, never creates one and never moves a tree across the boundary', async () => {
    const f = await setup();
    const write = (ctx: Ctx, command: 'create' | 'update' | 'archive' | 'unarchive', id: string | null, input: unknown = {}) =>
      writeProject(ctx, command, id, input, f.deps, writeRequest, serializeTestWrite);
    expect(await write(f.listed, 'create', null, { name: 'New', key: 'NEW' })).toMatchObject(forbidden);
    expect(await write(f.listed, 'update', f.other.id, { name: 'Leak' })).toMatchObject(notFound);
    expect(await write(f.listed, 'archive', f.other.id)).toMatchObject(notFound);
    const alpha = await f.newProject({ name: 'Alpha', key: 'ALP' });
    const child = await f.newProject({ name: 'Child', key: 'CHL', parentId: alpha.id });
    const scoped = { ...f.listed, identity: { ...f.listed.identity, projectAccess: { mode: 'listed' as const, projectIds: [f.project.id, alpha.uuid] } } };
    expect(await write(scoped, 'update', alpha.id, { name: 'Alpha renamed' })).toMatchObject({ ok: true });
    expect(await write(scoped, 'update', alpha.id, { parentId: f.other.id })).toMatchObject(notFound);
    expect(await write(scoped, 'archive', alpha.id)).toMatchObject(forbidden);
    expect(f.state.projects.find((p) => p.id === alpha.uuid)?.archivedAt).toBeNull();
    const all = { ...scoped, identity: { ...scoped.identity, projectAccess: { mode: 'listed' as const, projectIds: [f.project.id, alpha.uuid, child.uuid] } } };
    expect(await write(all, 'archive', alpha.id)).toMatchObject({ ok: true });
  });
});
