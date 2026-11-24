import { describe, expect, it, vi } from 'vitest';
import { appError, err, validateStatusSet } from '@taskoid/domain';
import { catalogFixture } from '../testing/project-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { writeProject } from './projects.js';
import { writeStatus } from './statuses.js';
import { getProjectChild, listProjectChildren } from './project-children.js';

const setup = async () => {
  const f = catalogFixture();
  await writeProject(f.ctx, 'create', null, { key: 'ONE', name: 'One' }, f.deps, writeRequest, serializeTestWrite);
  const projectId = f.publicId('prj', f.state.projects[0]?.id);
  const write = (command: Parameters<typeof writeStatus>[1], id: string | null, input: unknown = {}, request = writeRequest) => writeStatus(f.ctx, command, id, input, f.deps, request, serializeTestWrite);
  const id = (name: string) => f.publicId('sts', f.state.statuses.find((s) => s.name === name)?.id);
  return { ...f, write, id, projectId };
};
describe('statuses', () => {
  it('deleting the only completed status returns conflict', async () => {
    const f = await setup();
    expect(await f.write('delete', f.id('Done'))).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.write('update', f.id('Done'), { archived: true })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.write('update', f.id('Todo'), { isDefault: false })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const terminal = f.state.statuses.filter((s) => ['completed', 'cancelled'].includes(s.category)).map((s) => ({ ...s, isDefault: s.category === 'completed' }));
    expect(validateStatusSet(terminal)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
  it('renaming a status keeps saved queries working', async () => {
    const f = await setup();
    const savedStatusId = f.id('Review');
    await f.write('update', savedStatusId, { name: 'Peer review', color: 'blue' });
    expect(await getProjectChild(f.ctx, 'status', savedStatusId, f.deps)).toMatchObject({ ok: true, value: { id: savedStatusId, name: 'Peer review', category: 'started' } });
    expect(await f.write('update', savedStatusId, { category: 'completed' })).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
  it('archives by explicit update and changes the default atomically with one event per changed entity', async () => {
    const f = await setup();
    await f.write('update', f.id('Review'), { archived: true });
    const result = await listProjectChildren(f.ctx, 'status', { projectId: f.projectId }, f.deps);
    expect(result.ok && result.value.items.length).toBe(5);
    const all = await listProjectChildren(f.ctx, 'status', { projectId: f.projectId, includeArchived: 'true' }, f.deps);
    expect(all.ok && all.value.items.length).toBe(6);
    await f.write('update', f.id('Review'), { archived: false, isDefault: true });
    expect(f.state.statuses.filter((s) => s.isDefault).map((s) => s.name)).toEqual(['Review']);
    expect(f.writes.at(-1)?.audit).toHaveLength(2);
    expect((await f.write('create', null, { projectId: f.projectId, name: 'Ready', category: 'unstarted', isDefault: true })).ok).toBe(true);
    expect(f.state.statuses.filter((s) => s.isDefault).map((s) => s.name)).toEqual(['Ready']);
  });
  it('validates in-use replacement mappings and wires the reference port for m1-07', async () => {
    const f = await setup();
    const count = vi.spyOn(f.deps.catalog, 'statusReferences').mockResolvedValue(1);
    expect(await f.write('delete', f.id('Review'))).toMatchObject({ ok: false, error: { code: 'conflict' } });
    for (const replacementStatusId of [f.id('Review'), f.publicId('sts', f.deps.ids.nextId())]) expect((await f.write('delete', f.id('Review'), { replacementStatusId })).ok).toBe(false);
    await f.write('update', f.id('Backlog'), { archived: true });
    expect((await f.write('delete', f.id('Review'), { replacementStatusId: f.id('Backlog') })).ok).toBe(false);
    const previous = await getProjectChild(f.ctx, 'status', f.id('Review'), f.deps);
    const stored = f.state.statuses.find((s) => s.name === 'Review');
    if (!previous.ok || !stored) throw new Error('Missing Review');
    const apply = vi.spyOn(f.deps.catalog, 'apply');
    expect((await f.write('delete', f.id('Review'), { replacementStatusId: f.id('In progress') })).ok).toBe(true);
    expect(apply).toHaveBeenLastCalledWith(expect.anything(), expect.any(Number), { from: expect.any(String), to: expect.any(String) });
    expect(count).toHaveBeenCalled();
    expect(f.writes.at(-1)?.audit).toEqual([expect.objectContaining({
      action: 'status.delete', changes: Object.entries({
        ...previous.value, deletedAt: null, createdAt: stored.createdAt, updatedAt: stored.updatedAt, version: stored.version,
      }).map(([field, before]) => ({ field, before, after: null })),
    })]);
  });
  it('reorders with public-id anchors, retries collisions and rejects numeric positions', async () => {
    const f = await setup();
    const apply = vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(err(appError('conflict', 'Collision', { reason: 'rank_collision' })));
    expect((await f.write('update', f.id('Review'), { before: f.id('Backlog'), after: f.id('Todo') })).ok).toBe(true);
    expect(apply).toHaveBeenCalledTimes(2);
    const ranks = Object.fromEntries(f.state.statuses.map((s) => [s.name, s.rank]));
    expect(String(ranks['Review']) > String(ranks['Backlog']) && String(ranks['Review']) < String(ranks['Todo'])).toBe(true);
    for (const input of [{ before: f.id('Review') }, { before: f.id('Done'), after: f.id('Backlog') }, { after: f.publicId('sts', f.deps.ids.nextId()) }, { position: 0 }, { index: 1 }]) expect((await f.write('update', f.id('Review'), input)).ok).toBe(false);
    expect((await f.write('update', f.id('Review'), { after: f.id('Backlog') })).ok).toBe(true);
    expect((await f.write('update', f.id('Review'), { before: f.id('Cancelled') })).ok).toBe(true);
    apply.mockResolvedValue(err(appError('conflict', 'Collision', { reason: 'rank_collision' })));
    expect((await f.write('update', f.id('Review'), { before: f.id('Backlog') })).ok).toBe(false);
  });
  it('paginates, validates boundaries, previews and replays', async () => {
    const f = await setup();
    const page = await listProjectChildren(f.ctx, 'status', { projectId: f.projectId, limit: 2 }, f.deps);
    if (!page.ok || !page.value.nextCursor) throw new Error('Missing cursor');
    const next = await listProjectChildren(f.ctx, 'status', { projectId: f.projectId, cursor: page.value.nextCursor }, f.deps);
    expect(next.ok && next.value.items.length).toBe(4);
    for (const [command, id, input] of [['create', null, {}], ['update', 'bad', { name: 'Bad' }], ['delete', f.publicId('sts', f.deps.ids.nextId()), {}], ['create', null, { projectId: f.publicId('prj', f.deps.ids.nextId()), name: 'Bad', category: 'started' }]] as const) expect((await f.write(command, id, input)).ok).toBe(false);
    const request = { ...writeRequest, idempotencyKey: 'status' };
    expect(await f.write('update', f.id('Review'), { name: 'Preview' }, { ...request, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    const id = f.id('Review');
    await f.write('update', id, { name: 'Updated' }, request);
    expect(await f.write('update', id, { name: 'Updated' }, request)).toMatchObject({ ok: true, value: { replayed: true } });
    expect((await f.write('update', id, { name: 'Changed' }, { ...request, requestHash: 'other' })).ok).toBe(false);
    expect((await getProjectChild(f.ctx, 'status', 'bad', f.deps)).ok).toBe(false);
    expect((await getProjectChild(f.ctx, 'status', f.publicId('sts', f.deps.ids.nextId()), f.deps)).ok).toBe(false);
    for (const query of [{ projectId: 'bad' }, { projectId: f.projectId, cursor: 'bad' }, { projectId: f.publicId('prj', f.deps.ids.nextId()) }]) expect((await listProjectChildren(f.ctx, 'status', query, f.deps)).ok).toBe(false);
    f.ctx.identity.staffRole = null;
    const read = vi.spyOn(f.deps.catalog, 'snapshot');
    expect((await f.write('create', null, {})).ok).toBe(false);
    expect((await listProjectChildren(f.ctx, 'status', {}, f.deps)).ok).toBe(false);
    expect((await getProjectChild(f.ctx, 'status', id, f.deps)).ok).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });
});

it('agent status deletion requires a proposal before any repository access; human deletion remains legal', async () => {
  const f = await setup();
  const id = f.id('Review');
  const human = f.ctx.identity.actor;
  if (!human) throw new Error('Missing actor');
  f.ctx.identity.actor = { ...human, kind: 'agent', userId: null, agentKind: 'other', hostLabel: 'test' };
  const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
  const replay = vi.spyOn(f.deps.catalog, 'replay');
  const refs = vi.spyOn(f.deps.catalog, 'statusReferences');
  const apply = vi.spyOn(f.deps.catalog, 'apply');
  expect(await f.write('delete', id)).toMatchObject({ ok: false, error: { code: 'proposal_required', details: { hint: expect.any(String) } } });
  for (const spy of [snapshot, replay, refs, apply]) expect(spy).not.toHaveBeenCalled();
  f.ctx.identity.actor = human;
  expect((await f.write('delete', id)).ok).toBe(true);
});

it('default reassignment audits the displaced status as an update, not create or unarchive', async () => {
  const f = await setup();
  const todo = f.id('Todo');
  await f.write('create', null, { projectId: f.projectId, name: 'Ready', category: 'unstarted', isDefault: true });
  const ready = f.id('Ready');
  expect(f.writes.at(-1)?.audit.map(({ entityId, action }) => [entityId, action])).toEqual([[ready, 'status.create'], [todo, 'status.update']]);
  expect(f.writes.at(-1)?.audit[1]?.changes).toContainEqual({ field: 'isDefault', before: true, after: false });
  const review = f.id('Review');
  await f.write('update', review, { archived: true });
  await f.write('update', review, { archived: false, isDefault: true });
  expect(f.writes.at(-1)?.audit.map(({ entityId, action }) => [entityId, action])).toEqual([[review, 'status.unarchive'], [ready, 'status.update']]);
  expect(f.writes.at(-1)?.audit[1]?.changes).toContainEqual({ field: 'isDefault', before: true, after: false });
});

it('child reads use tenant-scoped bounded repository methods rather than write snapshots', async () => {
  const f = await setup();
  const snapshot = vi.spyOn(f.deps.catalog, 'snapshot').mockRejectedValue(new Error('Read must not snapshot'));
  const list = vi.spyOn(f.deps.catalog, 'listChildren');
  const find = vi.spyOn(f.deps.catalog, 'findChild');
  expect((await getProjectChild(f.ctx, 'status', f.id('Review'), f.deps)).ok).toBe(true);
  expect((await listProjectChildren(f.ctx, 'status', { projectId: f.projectId, limit: 1 }, f.deps)).ok).toBe(true);
  expect(find).toHaveBeenCalledWith('tenant', 'status', expect.any(String));
  expect(list).toHaveBeenCalledWith('tenant', 'status', f.state.projects[0]?.id, { after: null, limit: 1, includeArchived: false });
  expect(snapshot).not.toHaveBeenCalled();
});
