import { describe, expect, it } from 'vitest';
import { encodePublicId } from '@taskoid/domain';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import { addTask } from './tasks.js';
import { recordImportedAudit } from './imported-audit.js';

const setup = async () => {
  const f = taskCatalogFixture();
  const created = await addTask(f.ctx, { title: 'Imported' }, f.deps, writeRequest, serializeTestWrite);
  const task = f.state.tasks.at(-1);
  if (!created.ok || !task) throw new Error('Task fixture failed');
  return { ...f, task, taskId: f.publicId('tsk', task.id) };
};
const event = (sourceId: string, text = '🤖 Agent note') => ({ sourceId, at: '2025-03-01T10:00:00+02:00', text, metadata: { todoistCommentId: sourceId } });
const keyed = (key: string, dryRun = false) => ({ ...writeRequest, idempotencyKey: key, requestHash: key, dryRun });

describe('recordImportedAudit', () => {
  it('appends import-sourced audit events at their original time and skips source ids already recorded', async () => {
    const f = await setup();
    const writes = f.writes.length;
    const preview = await recordImportedAudit(f.ctx, f.taskId, { events: [event('c1')] }, f.deps, keyed('k0', true), serializeTestWrite);
    expect(preview).toMatchObject({ ok: true, value: { dryRun: true, result: { recorded: [{ sourceId: 'c1' }], skipped: [] } } });
    expect(f.writes).toHaveLength(writes);

    const first = await recordImportedAudit(f.ctx, f.taskId, { events: [event('c1'), event('c2', 'second')] }, f.deps, keyed('k1'), serializeTestWrite);
    expect(first.ok).toBe(true);
    const write = f.writes.at(-1);
    expect(write?.rows).toEqual([]);
    expect(write?.audit).toEqual([
      expect.objectContaining({ entityType: 'comment', entityId: f.taskId, action: 'task.imported_audit', at: '2025-03-01T08:00:00.000Z', source: 'import',
        changes: [{ field: 'taskId', before: null, after: f.taskId }, { field: 'sourceId', before: null, after: 'c1' }, { field: 'text', before: null, after: '🤖 Agent note' }, { field: 'metadata', before: null, after: { todoistCommentId: 'c1' } }] }),
      expect.objectContaining({ changes: expect.arrayContaining([{ field: 'sourceId', before: null, after: 'c2' }]) }),
    ]);
    const auditIds = write?.audit.map((entry) => encodePublicId('aud', entry.id));
    expect(JSON.parse(write?.response.body ?? '{}').data).toEqual({ taskId: f.taskId, recorded: [{ sourceId: 'c1', auditId: auditIds?.[0] }, { sourceId: 'c2', auditId: auditIds?.[1] }], skipped: [] });

    const replay = await recordImportedAudit(f.ctx, f.taskId, { events: [event('c1'), event('c2', 'second')] }, f.deps, keyed('k1'), serializeTestWrite);
    expect(replay).toMatchObject({ ok: true, value: { replayed: true } });
    const again = await recordImportedAudit(f.ctx, f.task.ref, { events: [event('c2'), event('c3')] }, f.deps, keyed('k2'), serializeTestWrite);
    expect(again.ok).toBe(true);
    expect(f.writes.at(-1)?.audit.map((entry) => entry.changes[1]?.after)).toEqual(['c3']);
    expect(JSON.parse(f.writes.at(-1)?.response.body ?? '{}').data).toMatchObject({ skipped: ['c2'] });
    const writesBefore = f.writes.length;
    const noop = await recordImportedAudit(f.ctx, f.taskId, { events: [event('c3')] }, f.deps, keyed('k3'), serializeTestWrite);
    expect(noop).toMatchObject({ ok: true, value: { replayed: false } });
    expect(f.writes).toHaveLength(writesBefore);
  });

  it('requires an owner or admin with update access to the task project and rejects bad payloads', async () => {
    const f = await setup();
    const writes = f.writes.length;
    const run = (ctx: typeof f.ctx, input: unknown = { events: [event('c1')] }, id = f.taskId) => recordImportedAudit(ctx, id, input, f.deps, keyed('k'), serializeTestWrite);
    const as = (identity: Partial<typeof f.ctx.identity>) => ({ ...f.ctx, identity: { ...f.ctx.identity, ...identity } });
    expect(await run(as({ staffRole: null, memberId: 'member' }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await run(as({ projectAccess: { mode: 'listed', projectIds: [] } }))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await run(as({ scopes: ['tasks:read'] }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    f.state.projects = f.state.projects.map((p) => ({ ...p, sensitivity: 'sensitive' }));
    expect(await run(as({ scopes: ['tasks:read', 'tasks:update'] }))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await run(f.ctx, { events: [event('c1'), event('c1')] })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await run(f.ctx, { events: [{ ...event('c1'), at: '2099-01-01T00:00:00Z' }] })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await run(f.ctx, { events: [] })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await run(f.ctx, { events: [event('c1')] }, encodePublicId('tsk', '019b0000-0000-7000-8000-00000000dead') ?? '')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(f.writes).toHaveLength(writes);
  });
});
