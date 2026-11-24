import { expect, it } from 'vitest';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { writeProject } from './projects.js';
import { writeStatus } from './statuses.js';
import { writeSection } from './sections.js';
import { writeLabel } from './labels.js';
import { addTask } from './tasks.js';
import { writeTask } from './task-update.js';

it.each(['project', 'status', 'section', 'label'] as const)('%s compares current and stale If-Match on update and delete', async (kind) => {
  const f = taskCatalogFixture();
  const write = kind === 'project' ? writeProject : kind === 'status' ? writeStatus : kind === 'section' ? writeSection : writeLabel;
  const input = kind === 'project' ? { key: 'NEW', name: 'New' } : kind === 'status' ? { projectId: f.publicId('prj', f.project.id), name: 'New', category: 'started' }
    : kind === 'section' ? { projectId: f.publicId('prj', f.project.id), name: 'New' } : { name: 'New' };
  expect((await write(f.ctx, 'create', null, input, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const id = kind === 'project' ? f.publicId('prj', f.state.projects.at(-1)?.id) : kind === 'status' ? f.publicId('sts', f.state.statuses.at(-1)?.id)
    : kind === 'section' ? f.publicId('sec', f.state.sections.at(-1)?.id) : f.publicId('lbl', f.state.labels.at(-1)?.id);
  expect((await write(f.ctx, 'update', id, { name: 'Changed' }, f.deps, { ...writeRequest, ifMatch: '"1"' }, serializeTestWrite)).ok).toBe(true);
  const before = structuredClone(f.state); const audits = f.writes.length;
  for (const command of ['update', 'delete'] as const) {
    expect(await write(f.ctx, command, id, command === 'update' ? { name: 'Stale' } : {}, f.deps, { ...writeRequest, ifMatch: '"1"' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'precondition_failed', details: { current: { id } } } });
    expect(f.state).toEqual(before); expect(f.writes).toHaveLength(audits);
  }
  expect((await write(f.ctx, 'delete', id, {}, f.deps, { ...writeRequest, ifMatch: '"2"' }, serializeTestWrite)).ok).toBe(true);
});
it.each([false, true])('status replacement evaluates final descendant categories, same status=%s', async (sameStatus) => {
  const f = taskCatalogFixture();
  const started = f.state.statuses.find((s) => s.category === 'started'); const done = f.state.statuses.find((s) => s.category === 'completed');
  if (!started || !done) throw new Error('Missing statuses');
  const statusId = f.publicId('sts', started.id);
  expect((await addTask(f.ctx, { title: 'Parent', statusId }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const parentId = f.publicId('tsk', f.state.tasks[0]?.id);
  expect((await addTask(f.ctx, { title: 'Child', parentId, ...(sameStatus ? { statusId } : {}) }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const before = structuredClone(f.state); const writes = f.writes.length;
  const result = await writeStatus(f.ctx, 'delete', statusId, { replacementStatusId: f.publicId('sts', done.id) }, f.deps, writeRequest, serializeTestWrite);
  if (sameStatus) {
    expect(result.ok).toBe(true);
    expect(f.state.tasks.every((t) => t.statusCategory === 'completed' && t.completedAt !== null)).toBe(true);
    expect(f.writes.at(-1)?.audit.filter((a) => a.action === 'task.completed')).toHaveLength(2);
    expect(f.writes.at(-1)?.rows.filter((r) => r.kind === 'task')).toHaveLength(0);
  } else {
    expect(result).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'open_subtasks' } } });
    expect(f.state).toEqual(before); expect(f.writes).toHaveLength(writes);
  }
});
it.each(['status', 'section'] as const)('%s position anchors match task before and after while legacy bounds stay compatible', async (kind) => {
  const f = taskCatalogFixture(); const write = kind === 'status' ? writeStatus : writeSection;
  for (const name of ['A', 'B', 'C']) expect((await write(f.ctx, 'create', null, { projectId: f.publicId('prj', f.project.id), name, ...(kind === 'status' ? { category: 'started' } : {}) }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const rows = () => kind === 'status' ? f.state.statuses : f.state.sections;
  const a = rows().find((r) => r.name === 'A'); const b = rows().find((r) => r.name === 'B'); const c = rows().find((r) => r.name === 'C');
  if (!a || !b || !c) throw new Error('Missing anchors');
  const id = (value: string) => f.publicId(kind === 'status' ? 'sts' : 'sec', value);
  expect((await write(f.ctx, 'update', id(c.id), { position: { before: id(a.id) } }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  expect((rows().find((r) => r.id === c.id)?.rank ?? '') < a.rank).toBe(true);
  expect((await write(f.ctx, 'update', id(c.id), { position: { after: id(b.id) } }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  expect((rows().find((r) => r.id === c.id)?.rank ?? '') > b.rank).toBe(true);
  expect((await write(f.ctx, 'update', id(c.id), { after: id(a.id) }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  expect((rows().find((r) => r.id === c.id)?.rank ?? '') < a.rank).toBe(true);
  expect((await write(f.ctx, 'update', id(c.id), { before: id(a.id), position: {} }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(false);
});

it('replacing a completed status preserves completion with an open child', async () => {
  const f = taskCatalogFixture();
  expect((await addTask(f.ctx, { title: 'Parent' }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const parentId = f.publicId('tsk', f.state.tasks[0]?.id);
  expect((await writeTask(f.ctx, 'complete', parentId, {}, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const parent = f.state.tasks[0];
  if (!parent) throw new Error('Missing parent');
  expect(parent.completedAt).not.toBeNull();
  expect((await addTask(f.ctx, { title: 'Child', parentId }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const child = structuredClone(f.state.tasks[1]);
  expect((await writeStatus(f.ctx, 'create', null, { projectId: f.publicId('prj', f.project.id), name: 'Also done', category: 'completed' }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  const replacement = f.state.statuses.find((s) => s.name === 'Also done');
  if (!replacement) throw new Error('Missing replacement');
  expect((await writeStatus(f.ctx, 'delete', f.publicId('sts', parent.statusId), { replacementStatusId: f.publicId('sts', replacement.id) }, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
  expect(f.state.tasks[0]).toEqual({ ...parent, statusId: replacement.id, version: parent.version + 1 });
  expect(f.state.tasks[1]).toEqual(child);
  expect(f.writes.at(-1)?.audit.filter((a) => a.entityType === 'task')).toHaveLength(1);
  expect(f.writes.at(-1)?.audit.some((a) => a.action === 'task.completed')).toBe(false);
});
