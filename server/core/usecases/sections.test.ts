import { describe, expect, it, vi } from 'vitest';
import { appError, err } from '@taskoid/domain';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { addTask } from './tasks.js';
import { catalogFixture } from '../testing/project-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { writeProject } from './projects.js';
import { writeSection } from './sections.js';
import { getProjectChild, listProjectChildren } from './project-children.js';

const setup = async () => {
  const f = catalogFixture();
  await writeProject(f.ctx, 'create', null, { key: 'ONE', name: 'One' }, f.deps, writeRequest, serializeTestWrite);
  const projectId = f.publicId('prj', f.state.projects[0]?.id);
  const write = (command: Parameters<typeof writeSection>[1], id: string | null, input: unknown = {}, request = writeRequest) => writeSection(f.ctx, command, id, input, f.deps, request, serializeTestWrite);
  await write('create', null, { projectId, name: 'First' });
  const id = f.publicId('sec', f.state.sections[0]?.id);
  return { ...f, write, projectId, id };
};
describe('sections', () => {
  it('CRUD and archive never change status semantics', async () => {
    const f = await setup();
    const statuses = structuredClone(f.state.statuses);
    await f.write('update', f.id, { name: 'Renamed' });
    expect(await getProjectChild(f.ctx, 'section', f.id, f.deps)).toMatchObject({ ok: true, value: { name: 'Renamed' } });
    await f.write('archive', f.id);
    expect(await listProjectChildren(f.ctx, 'section', { projectId: f.projectId }, f.deps)).toMatchObject({ ok: true, value: { items: [] } });
    const all = await listProjectChildren(f.ctx, 'section', { projectId: f.projectId, includeArchived: 'true' }, f.deps);
    expect(all.ok && all.value.items.length).toBe(1);
    const previous = await getProjectChild(f.ctx, 'section', f.id, f.deps);
    const stored = f.state.sections[0];
    if (!previous.ok || !stored) throw new Error('Missing section');
    await f.write('delete', f.id);
    expect(f.writes.at(-1)?.audit).toEqual([expect.objectContaining({
      action: 'section.delete', changes: Object.entries({
        ...previous.value, deletedAt: null, createdAt: stored.createdAt, updatedAt: stored.updatedAt, version: stored.version,
      }).map(([field, before]) => ({ field, before, after: null })),
    })]);
    expect((await getProjectChild(f.ctx, 'section', f.id, f.deps)).ok).toBe(false);
    expect(f.state.statuses).toEqual(statuses);
    expect((await f.write('update', f.id, { status: 'completed' })).ok).toBe(false);
  });
  it('supports anchor ordering and retries unique-rank collisions', async () => {
    const f = await setup();
    await f.write('create', null, { projectId: f.projectId, name: 'Second' });
    const second = f.publicId('sec', f.state.sections[1]?.id);
    const apply = vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(err(appError('conflict', 'Collision', { reason: 'rank_collision' })));
    expect((await f.write('update', second, { after: f.id })).ok).toBe(true);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(String(f.state.sections.find((s) => s.name === 'Second')?.rank) < String(f.state.sections.find((s) => s.name === 'First')?.rank)).toBe(true);
    expect((await f.write('update', second, { before: f.id })).ok).toBe(true);
    expect((await f.write('update', second, { before: second })).ok).toBe(false);
    apply.mockResolvedValue(err(appError('conflict', 'Collision', { reason: 'rank_collision' })));
    expect((await f.write('update', second, { after: f.id })).ok).toBe(false);
  });
  it('validates boundaries, authorizes first, previews and replays', async () => {
    const f = await setup();
    for (const [command, id, input] of [['create', null, {}], ['update', 'bad', { name: 'Bad' }], ['delete', f.publicId('sec', f.deps.ids.nextId()), {}], ['create', null, { projectId: f.publicId('prj', f.deps.ids.nextId()), name: 'Bad' }], ['update', f.id, { name: 'x'.repeat(121) }], ['update', f.id, { position: 0 }]] as const) expect((await f.write(command, id, input)).ok).toBe(false);
    const request = { ...writeRequest, idempotencyKey: 'section-delete' };
    expect(await f.write('delete', f.id, {}, { ...request, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    await f.write('delete', f.id, {}, request);
    expect(await f.write('delete', f.id, {}, request)).toMatchObject({ ok: true, value: { replayed: true } });
    expect((await f.write('delete', f.id, {}, { ...request, requestHash: 'other' })).ok).toBe(false);
    f.ctx.identity.staffRole = null;
    const read = vi.spyOn(f.deps.catalog, 'snapshot');
    expect((await f.write('create', null, {})).ok).toBe(false); expect(read).not.toHaveBeenCalled();
  });
});

it('detaches section tasks in preview and commit, but never as an inactive actor', async () => {
  const f = taskCatalogFixture();
  await writeSection(f.ctx, 'create', null, { name: 'Section', projectId: f.publicId('prj', f.project.id) }, f.deps, writeRequest, serializeTestWrite);
  const sectionId = f.publicId('sec', f.state.sections[0]?.id);
  await addTask(f.ctx, { title: 'Attached', sectionId }, f.deps, writeRequest, serializeTestWrite);
  const before = structuredClone(f.state);
  expect(await writeSection(f.ctx, 'delete', sectionId, {}, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite)).toMatchObject({ ok: true, value: { dryRun: true, changes: expect.arrayContaining([expect.objectContaining({ entity: 'task', field: 'sectionId', after: null })]) } });
  expect(f.state).toEqual(before);
  const actor = f.ctx.identity.actor;
  if (!actor) throw new Error('Missing actor');
  for (const disabled of [null, { ...actor, disabledAt: f.deps.clock.nowIso() }, { ...actor, tenantId: 'foreign' }]) {
    f.ctx.identity.actor = disabled;
    expect(await writeSection(f.ctx, 'delete', sectionId, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.state).toEqual(before);
  }
  f.ctx.identity.actor = actor;
  expect(await writeSection(f.ctx, 'delete', sectionId, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
  expect(f.state.tasks[0]).toMatchObject({ sectionId: null, version: 2, updatedByActorId: actor.id });
  expect(f.writes.at(-1)?.audit.map((e) => e.action)).toEqual(['section.delete', 'task.update']);
});
