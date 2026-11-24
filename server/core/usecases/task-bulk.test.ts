import { describe, expect, it } from 'vitest';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { bulkTasks } from './task-bulk.js';
import { addTask } from './tasks.js';
import { trashTask } from './task-trash.js';
import { writeProject } from './projects.js';

const setup = async () => {
  const f = taskCatalogFixture();
  const add = async (input: Record<string, unknown> = {}) => {
    const result = await addTask(f.ctx, { title: 'Task', ...input }, f.deps, writeRequest, serializeTestWrite);
    if (!result.ok) throw new Error(JSON.stringify(result));
    const task = f.state.tasks.at(-1);
    if (!task) throw new Error('Missing task');
    return { id: f.publicId('tsk', task.id), uuid: task.id, ref: task.ref };
  };
  const bulk = (input: unknown, request = writeRequest, ctx = f.ctx) => bulkTasks(ctx, input, f.deps, request, serializeTestWrite);
  const expectOk = async (result: Promise<{ ok: boolean }>) => {
    const value = await result;
    if (!value.ok) throw new Error(JSON.stringify(value));
  };
  return { ...f, add, bulk, expectOk };
};

describe('task bulk', () => {
  it('rejects the whole atomic bulk with per-op problems keyed by clientItemId', async () => {
    const f = await setup();
    const task = await f.add();
    const before = structuredClone(f.state);
    const result = await f.bulk({ ops: [
      { clientItemId: 'ok', op: 'create', input: { title: 'Fine' } },
      { clientItemId: 'missing', op: 'complete', id: 'INB-404' },
      { clientItemId: 'shape', op: 'update', id: task.id },
    ] });
    expect(result).toMatchObject({ ok: false, error: { code: 'validation', details: { errors: [
      { clientItemId: 'missing', op: 'complete', problem: { code: 'not_found', status: 404, instance: '/api/v1/tasks/bulk', requestId: 'request-1' } },
      { clientItemId: 'shape', op: 'update', problem: { code: 'validation' } },
    ] } } });
    expect(f.state).toEqual(before);
    expect(await f.bulk({ ops: [{ clientItemId: 'stale', op: 'delete', id: task.id, ifMatch: '"9"' }] })).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
  });

  it('applies valid ops in partial mode, merges ops on one task into one event and keeps creates as creates', async () => {
    const f = await setup();
    const task = await f.add();
    const result = await f.bulk({ mode: 'partial', ops: [
      { clientItemId: 'new', op: 'create', input: { title: 'Created' } },
      { clientItemId: 'rename', op: 'update', id: task.id, input: { title: 'Renamed' } },
      { clientItemId: 'finish', op: 'complete', id: task.ref },
      { clientItemId: 'broken', op: 'reopen', id: 'not-an-id' },
    ] });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok || 'dryRun' in result.value) throw new Error('Expected an applied bulk');
    const body = JSON.parse(result.value.response.body);
    expect(body.data.results.map((r: { clientItemId: string; ok: boolean }) => [r.clientItemId, r.ok])).toEqual([['new', true], ['rename', true], ['finish', true], ['broken', false]]);
    expect(body.data.results[1].task).toMatchObject({ title: 'Renamed', statusCategory: 'completed', version: 3 });
    expect(f.writes.at(-1)?.audit.map((event) => event.action).sort()).toEqual(['task.completed', 'task.create']);
    const all = await f.bulk({ mode: 'partial', ops: [{ clientItemId: 'nothing', op: 'restore', id: task.id }] });
    expect(all).toMatchObject({ ok: true });
    expect(f.writes).toHaveLength(2);
  });

  it('returns the existing task for a create matching an external ref and refuses ambiguous refs', async () => {
    const f = await setup();
    const first = await f.add({ externalRefs: [{ source: 'gh', id: '1' }] });
    await f.add({ externalRefs: [{ source: 'gh', id: '2' }] });
    const writes = f.writes.length;
    const upsert = await f.bulk({ ops: [{ clientItemId: 'same', op: 'create', input: { title: 'Again', externalRefs: [{ source: 'gh', id: '1' }] } }] });
    expect(upsert).toMatchObject({ ok: true });
    if (!upsert.ok || 'dryRun' in upsert.value) throw new Error('Expected a response');
    expect(JSON.parse(upsert.value.response.body).data.results[0].task.id).toBe(first.id);
    expect(f.writes).toHaveLength(writes);
    expect(await f.bulk({ ops: [{ clientItemId: 'both', op: 'create', input: { title: 'Both', externalRefs: [{ source: 'gh', id: '1' }, { source: 'gh', id: '2' }] } }] }))
      .toMatchObject({ ok: false, error: { code: 'conflict' } });
  });

  it('refuses an update taking another task external ref and a create naming a trashed task ref', async () => {
    const f = await setup();
    const owner = await f.add({ externalRefs: [{ source: 'gh', id: '7' }] });
    const other = await f.add();
    const writes = f.writes.length;
    expect(await f.bulk({ ops: [{ clientItemId: 'steal', op: 'update', id: other.id, input: { externalRefs: [{ source: 'gh', id: '7' }] } }] }))
      .toMatchObject({ ok: false, error: { code: 'conflict', details: { errors: [{ clientItemId: 'steal', problem: { code: 'conflict' } }] } } });
    expect(await f.bulk({ ops: [
      { clientItemId: 'drop', op: 'delete', id: owner.id },
      { clientItemId: 'again', op: 'create', input: { title: 'Duplicate', externalRefs: [{ source: 'gh', id: '7' }] } },
    ] })).toMatchObject({ ok: false, error: { details: { errors: [{ clientItemId: 'again', problem: { code: 'conflict', details: { reason: 'external_ref_trashed' } } }] } } });
    expect(f.writes).toHaveLength(writes);
  });

  it('stores a receipt for a bulk that changed nothing and replays it after the state changed', async () => {
    const f = await setup();
    const request = { ...writeRequest, idempotencyKey: 'bulk-key' };
    const ops = { mode: 'partial', ops: [{ clientItemId: 'late', op: 'complete', id: 'INB-1' }] };
    const first = await f.bulk(ops, request);
    if (!first.ok || 'dryRun' in first.value) throw new Error('Expected a response');
    expect(JSON.parse(first.value.response.body).data.results[0]).toMatchObject({ ok: false, problem: { code: 'not_found' } });
    await f.add();
    expect(await f.bulk(ops, request)).toEqual({ ok: true, value: { response: first.value.response, replayed: true } });
    expect(f.state.tasks[0]?.statusCategory).not.toBe('completed');
  });

  it('requires a proposal for an agent bulk that moves a task to another project', async () => {
    const f = await setup();
    const task = await f.add();
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agent = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, kind: 'agent' as const } } };
    const other = f.publicId('prj', '019b0000-0000-7000-8000-0000000aaaaa');
    expect(await f.bulk({ mode: 'partial', ops: [{ clientItemId: 'move', op: 'update', id: task.id, input: { projectId: other } }] }, writeRequest, agent))
      .toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    expect(await f.bulk({ ops: [{ clientItemId: 'stay', op: 'update', id: task.ref, input: { projectId: f.publicId('prj', f.project.id), title: 'Same project' } }] }, writeRequest, agent))
      .toMatchObject({ ok: true });
  });

  it('requires a proposal for an agent move of a task the same bulk brought back from the trash', async () => {
    const f = await setup();
    const task = await f.add();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
    const away = f.publicId('prj', f.state.projects.at(-1)?.id);
    await f.expectOk(trashTask(f.ctx, 'delete', task.id, {}, f.deps, writeRequest, serializeTestWrite));
    const before = structuredClone(f.state);
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agent = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, kind: 'agent' as const } } };
    expect(await f.bulk({ mode: 'partial', ops: [
      { clientItemId: 'back', op: 'restore', id: task.id },
      { clientItemId: 'move', op: 'update', id: task.id, input: { projectId: away } },
    ] }, writeRequest, agent)).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    expect(f.state).toEqual(before);
  });

  it('previews without writing and validates the envelope and agent limits', async () => {
    const f = await setup();
    const before = structuredClone(f.state);
    expect(await f.bulk({ ops: [{ clientItemId: 'a', op: 'create', input: { title: 'Preview' } }] }, { ...writeRequest, dryRun: true }))
      .toMatchObject({ ok: true, value: { dryRun: true, result: { mode: 'atomic', results: [{ clientItemId: 'a', ok: true }] } } });
    expect(await f.bulk({ mode: 'partial', ops: [{ clientItemId: 'b', op: 'restore', id: 'INB-9' }] }, { ...writeRequest, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true, changes: [] } });
    expect(f.state).toEqual(before);
    expect(await f.bulk({ ops: Array.from({ length: 51 }, (_, i) => ({ clientItemId: String(i), op: 'create', input: { title: 'x' } })) })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.bulk({ ops: [{ clientItemId: 'a', op: 'create', input: {} }, { clientItemId: 'a', op: 'create', input: {} }] })).toMatchObject({ ok: false, error: { code: 'validation' } });
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agent = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, kind: 'agent' as const } } };
    expect(await f.bulk({ ops: Array.from({ length: 26 }, (_, i) => ({ clientItemId: String(i), op: 'create', input: { title: 'x' } })) }, writeRequest, agent)).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    expect(await f.bulk({ ops: [{ clientItemId: 'a', op: 'create', input: { title: 'x' } }] }, { ...writeRequest, ifMatch: '"1"' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    const visitor = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    expect(await f.bulk({ ops: [] }, writeRequest, visitor)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });
});
