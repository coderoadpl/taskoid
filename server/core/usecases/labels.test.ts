import { describe, expect, it, vi } from 'vitest';
import { appError, err } from '@taskoid/domain';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { addTask, getTask } from './tasks.js';
import { getLabel, listLabels, writeLabel } from './labels.js';
import { writeStatus } from './statuses.js';

const create = (f: ReturnType<typeof taskCatalogFixture>, name = 'Label') => writeLabel(f.ctx, 'create', null, { name }, f.deps, writeRequest, serializeTestWrite);
describe('labels plan/apply', () => {
  it('label rename is reflected in task reads', async () => {
    const f = taskCatalogFixture();
    await writeLabel(f.ctx, 'create', null, { name: 'Label', color: 'red' }, f.deps, writeRequest, serializeTestWrite);
    const id = f.publicId('lbl', f.state.labels[0]?.id);
    await addTask(f.ctx, { title: 'Task', labelIds: [id] }, f.deps, writeRequest, serializeTestWrite);
    expect(await writeLabel(f.ctx, 'update', id, { name: 'Renamed' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await getTask(f.ctx, 'INB-1', f.deps)).toMatchObject({ ok: true, value: { task: { labelIds: [id] }, labels: [{ id, name: 'Renamed' }] } });
    expect(await getLabel(f.ctx, id, f.deps)).toMatchObject({ ok: true, value: { id, name: 'Renamed', color: 'red' } });
    expect(await listLabels(f.ctx, {}, f.deps)).toMatchObject({ ok: true, value: { items: [{ name: 'Renamed' }] } });
  });
  it('soft deletes labels and detaches tasks in one audited plan', async () => {
    const f = taskCatalogFixture();
    await create(f);
    const id = f.publicId('lbl', f.state.labels[0]?.id);
    await addTask(f.ctx, { title: 'Task', labelIds: [id] }, f.deps, writeRequest, serializeTestWrite);
    expect(await writeLabel(f.ctx, 'delete', id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.state.labels[0]?.deletedAt).toBe(f.deps.clock.nowIso());
    expect(f.state.tasks[0]).toMatchObject({ labelIds: [], version: 2 });
    expect(f.writes.at(-1)?.audit.map((a) => a.entityType)).toEqual(['label', 'task']);
    expect(await getLabel(f.ctx, id, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await create(f)).toMatchObject({ ok: true });
  });
  it('requires replacement for in-use status and repoints task category atomically', async () => {
    const f = taskCatalogFixture();
    const old = f.state.statuses.find((s) => s.category === 'started');
    const next = f.state.statuses.find((s) => s.category === 'completed');
    const id = f.publicId('sts', old?.id), replacementStatusId = f.publicId('sts', next?.id);
    await addTask(f.ctx, { title: 'Task', statusId: id }, f.deps, writeRequest, serializeTestWrite);
    expect(await writeStatus(f.ctx, 'delete', id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await writeStatus(f.ctx, 'delete', id, { replacementStatusId }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.state.tasks[0]).toMatchObject({ statusId: next?.id, statusCategory: 'completed', version: 2, completedAt: f.deps.clock.nowIso() });
    expect(f.writes.at(-1)?.audit.map((a) => a.entityType)).toEqual(['status', 'task']);
  });
  it('enforces case-insensitive live names, color tokens and maximum name length', async () => {
    const f = taskCatalogFixture();
    await create(f, 'Urgent');
    expect(await create(f, 'urgent')).toMatchObject({ ok: false, error: { code: 'conflict' } });
    for (const input of [{ name: '' }, { name: 'x'.repeat(61) }, { name: 'Valid', color: '#123456' }, { name: 'Valid', unknown: true }]) {
      expect(await writeLabel(f.ctx, 'create', null, input, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    await create(f, 'Other');
    expect((f.state.labels[1]?.rank ?? '') > (f.state.labels[0]?.rank ?? '')).toBe(true);
    expect(await listLabels(f.ctx, { limit: '1' }, f.deps)).toMatchObject({ ok: true, value: { nextCursor: expect.any(String) } });
    expect(await listLabels(f.ctx, { limit: '0' }, f.deps)).toMatchObject({ ok: false });
  });
  it('previews, replays, validates ids and retries revision conflicts', async () => {
    const f = taskCatalogFixture();
    const request = { ...writeRequest, idempotencyKey: 'label' };
    expect(await writeLabel(f.ctx, 'create', null, { name: 'Preview' }, f.deps, { ...request, dryRun: true }, serializeTestWrite)).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.writes).toEqual([]);
    await writeLabel(f.ctx, 'create', null, { name: 'Label' }, f.deps, request, serializeTestWrite);
    expect(await writeLabel(f.ctx, 'create', null, { name: 'Label' }, f.deps, request, serializeTestWrite)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await writeLabel(f.ctx, 'create', null, { name: 'Label' }, f.deps, { ...request, requestHash: 'other' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'idempotency_key_reused' } });
    expect(await getLabel(f.ctx, 'invalid', f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await writeLabel(f.ctx, 'delete', 'invalid', {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await writeLabel(f.ctx, 'delete', f.publicId('lbl', f.deps.ids.nextId()), {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(err(appError('conflict', 'Changed', { reason: 'workspace_changed' })));
    expect(await create(f, 'Retry')).toMatchObject({ ok: true });
  });
  it('authorizes first and rejects another workspace label', async () => {
    const f = taskCatalogFixture();
    const denied = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null } };
    const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
    expect(await writeLabel(denied, 'create', null, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await listLabels(denied, {}, f.deps)).toMatchObject({ ok: false });
    expect(await getLabel(denied, 'invalid', f.deps)).toMatchObject({ ok: false });
    expect(snapshot).not.toHaveBeenCalled();
    expect(await getLabel(f.ctx, f.publicId('lbl', f.deps.ids.nextId()), f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

it('replaces the default status and retains only actual field-level task changes', async () => {
  const f = taskCatalogFixture();
  await addTask(f.ctx, { title: 'Default' }, f.deps, writeRequest, serializeTestWrite);
  const previous = f.state.statuses.find((s) => s.isDefault), replacement = f.state.statuses.find((s) => s.category === 'backlog');
  const oldId = f.publicId('sts', previous?.id), replacementStatusId = f.publicId('sts', replacement?.id);
  expect(await writeStatus(f.ctx, 'delete', oldId, { replacementStatusId }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
  expect(f.state.statuses.filter((s) => s.isDefault).map((s) => s.id)).toEqual([replacement?.id]);
  expect(f.state.tasks[0]).toMatchObject({ statusId: replacement?.id, statusCategory: 'backlog' });
  const changes = f.writes.at(-1)?.audit.find((event) => event.entityType === 'task')?.changes;
  expect(changes?.map((c) => c.field)).not.toContain('labelIds');
  expect(changes?.map((c) => c.field)).not.toContain('externalRefs');
});

it.each(['create', 'update', 'delete'] as const)('rejects disabled or foreign actors for label %s, including previews', async (command) => {
  const f = taskCatalogFixture();
  await create(f);
  const id = f.publicId('lbl', f.state.labels[0]?.id);
  await addTask(f.ctx, { title: 'Attached', labelIds: [id] }, f.deps, writeRequest, serializeTestWrite);
  const before = structuredClone({ state: f.state, writes: f.writes });
  const actor = f.ctx.identity.actor;
  if (!actor) throw new Error('Missing actor');
  const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
  for (const patch of [{ disabledAt: f.deps.clock.nowIso() }, { tenantId: 'other' }]) for (const dryRun of [true, false]) {
    const ctx = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, ...patch } } };
    expect(await writeLabel(ctx, command, command === 'create' ? null : id, command === 'delete' ? {} : { name: 'Changed' }, f.deps, { ...writeRequest, dryRun }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  }
  expect(snapshot).not.toHaveBeenCalled();
  expect({ state: f.state, writes: f.writes }).toEqual(before);
});

it.each([true, false])('replans label-name checks against the same revision for dryRun=%s', async (dryRun) => {
  const f = taskCatalogFixture();
  await create(f, 'Urgent');
  const label = f.state.labels[0];
  if (!label) throw new Error('Missing label');
  const id = f.publicId('lbl', label.id);
  const check = f.deps.catalog.labelNameExists;
  const names = vi.spyOn(f.deps.catalog, 'labelNameExists').mockImplementationOnce(async (...args) => {
    expect(await writeLabel(f.ctx, 'update', id, { name: 'Today' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await create(f, 'Urgent')).toMatchObject({ ok: true });
    return check(...args);
  });
  const result = await writeLabel(f.ctx, 'update', id, { color: 'red' }, f.deps, { ...writeRequest, dryRun }, serializeTestWrite);
  expect(result).toMatchObject({ ok: true });
  if (!result.ok) throw new Error('Expected successful label update');
  if ('dryRun' in result.value) expect(result.value.result).toMatchObject({ name: 'Today', color: 'red' });
  else expect(JSON.parse(result.value.response.body)).toMatchObject({ data: { name: 'Today', color: 'red' } });
  expect(names.mock.calls.at(-1)).toEqual(['tenant', 'Today', label.id, f.state.revision - (dryRun ? 0 : 1)]);
  expect(f.state.labels.find((l) => l.id === label.id)?.color).toBe(dryRun ? 'gray' : 'red');
});
it('bounds retries when name checks continuously see a newer catalog', async () => {
  const f = taskCatalogFixture();
  const check = vi.spyOn(f.deps.catalog, 'labelNameExists').mockResolvedValue(null);
  expect(await create(f)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  expect(check).toHaveBeenCalledTimes(32);
  expect(f.writes).toEqual([]);
});

it('plans cascades with bounded task fields and audits only the detached label', async () => {
  const f = taskCatalogFixture();
  await create(f);
  const id = f.publicId('lbl', f.state.labels[0]?.id);
  await addTask(f.ctx, { title: 'Unchanged title', description: 'x'.repeat(32768), externalRefs: [{ source: 'import', id: 'preserved' }], labelIds: [id] }, f.deps, writeRequest, serializeTestWrite);
  const original = structuredClone(f.state.tasks[0]);
  const preview = await writeLabel(f.ctx, 'delete', id, {}, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
  expect(preview).toMatchObject({ ok: true, value: { dryRun: true } });
  expect(f.state.tasks[0]).toEqual(original);
  await writeLabel(f.ctx, 'delete', id, {}, f.deps, writeRequest, serializeTestWrite);
  const plan = f.writes.at(-1);
  expect(plan?.rows[1]).toMatchObject({ kind: 'task-cascade', value: { labelIds: [], version: 2 } });
  expect(plan?.rows[1]?.value).not.toHaveProperty('description');
  expect(plan?.rows[1]?.value).not.toHaveProperty('externalRefs');
  expect(plan?.rows[1]?.value).not.toHaveProperty('title');
  expect(plan?.audit[1]).toMatchObject({ entityType: 'task', action: 'task.update' });
  expect(plan?.audit[1]?.changes.map((c) => c.field)).toEqual(['labelIds', 'version']);
  expect(f.state.tasks[0]).toEqual({ ...original, labelIds: [], version: 2 });
});

describe('label restore', () => {
  it('restores a trashed label with a fresh rank when its rank was taken and refuses a taken name', async () => {
    const f = taskCatalogFixture();
    await create(f, 'First');
    const first = f.state.labels[0];
    if (!first) throw new Error('Missing label');
    const id = f.publicId('lbl', first.id);
    expect(await writeLabel(f.ctx, 'restore', id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect((await writeLabel(f.ctx, 'delete', id, {}, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
    await create(f, 'Second');
    f.state.labels = f.state.labels.map((l) => l.name === 'Second' ? { ...l, rank: first.rank } : l);
    expect(await writeLabel(f.ctx, 'restore', id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const restored = f.state.labels.find((l) => l.id === first.id);
    expect(restored).toMatchObject({ deletedAt: null, version: 3 });
    expect(restored?.rank).not.toBe(first.rank);
    expect((await writeLabel(f.ctx, 'delete', id, {}, f.deps, writeRequest, serializeTestWrite)).ok).toBe(true);
    await create(f, 'first');
    expect(await writeLabel(f.ctx, 'restore', id, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});
