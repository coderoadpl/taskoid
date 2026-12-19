import { describe, expect, it, vi } from 'vitest';
import type { AuditEvent } from '@taskoid/domain';
import { taskRelationToWire } from '@taskoid/contract';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { planTaskRelationRevert, readRelations, summarizeBlockers, taskBlockers, writeTaskRelation } from './task-relations.js';

const request = { requestId: 'api', source: 'api' as const, host: null, sessionId: 'session', actorUserId: 'user', principal: 'user:user',
  idempotencyKey: null, requestHash: 'hash', dryRun: false };
const serialize = (value: unknown) => ({ status: 200, headers: {}, body: JSON.stringify({ ok: true, data: value }) });

const setup = () => {
  const f = taskCatalogFixture();
  const actor = f.ctx.identity.actor;
  const workspaceId = f.state.workspaceId;
  if (!actor || !workspaceId) throw new Error('Invalid fixture');
  const [a, b, c] = [1, 2, 3].map((index) => taskFixture({ id: f.deps.ids.nextId(), tenantId: 'tenant', workspaceId, projectId: f.project.id, ref: `INB-${index}` }));
  if (!a || !b || !c) throw new Error('Invalid fixture');
  f.state.tasks.push(a, b, c);
  const record = { createdByActorId: actor.id, createdAt: f.deps.clock.nowIso() };
  const edge = { id: f.deps.ids.nextId(), ...record, workspaceId, kind: 'blocks' as const, fromTaskId: a.id, toTaskId: b.id };
  return { ...f, record, edge, a, b, c, add: (target = b.id) => ({ kind: 'blocks', taskId: f.publicId('tsk', target) }) };
};

describe('relation use cases', () => {
  it('authorizes first and validates ids, bodies, actor and scope before the catalog', async () => {
    const f = setup();
    const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
    const find = vi.spyOn(f.deps.tasks, 'find');
    const denied = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    const disabled = { ...f.ctx, identity: { ...f.ctx.identity, actor: null } };
    const unscoped = { ...f.ctx, identity: { ...f.ctx.identity, scopes: ['tasks:read'] } };
    for (const ctx of [denied, disabled, unscoped]) expect(await writeTaskRelation(ctx, f.a.ref, null, f.add(), f.deps, request, serialize)).toMatchObject({ ok: false });
    expect(await readRelations(denied, f.a.ref, f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readRelations(f.ctx, 'bad', f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    for (const [id, relationId, body] of [['bad', null, f.add()], [f.a.ref, null, {}], [f.a.ref, 'invalid', {}]] as const) {
      expect(await writeTaskRelation(f.ctx, id, relationId, body, f.deps, request, serialize)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(snapshot).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
  });

  it('plans, applies and receipts an equivalent repeat with no new audit or task version', async () => {
    const f = setup();
    const run = (input: unknown, dryRun = false, idempotencyKey: string | null = null, relationId: string | null = null) =>
      writeTaskRelation(f.ctx, f.a.ref, relationId, input, f.deps, { ...request, dryRun, idempotencyKey }, serialize);
    expect(await run(f.add(f.a.id))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await run(f.add(), true, 'key')).toMatchObject({ ok: true, value: { dryRun: true, changes: expect.arrayContaining([expect.objectContaining({ entity: 'task_relation', field: 'kind', before: null, after: 'blocks' })]) } });
    expect(f.writes).toEqual([]);
    const first = await run(f.add(), false, 'key');
    expect(first).toMatchObject({ ok: true, value: { replayed: false } });
    expect(f.writes).toHaveLength(1);
    expect(await run(f.add(), false, 'key')).toMatchObject({ ok: true, value: { replayed: true } });
    expect(await run(f.add(), true)).toMatchObject({ ok: true, value: { dryRun: true, changes: [] } });
    const repeat = await run(f.add(), false, 'equivalent');
    expect(first.ok && repeat.ok && 'response' in first.value && 'response' in repeat.value && first.value.response.body === repeat.value.response.body).toBe(true);
    expect(f.writes).toHaveLength(1);
    const id = f.publicId('rel', f.state.relations[0]?.id);
    expect(await run({}, true, 'remove', id)).toMatchObject({ ok: true, value: { dryRun: true, changes: expect.arrayContaining([expect.objectContaining({ field: 'kind', before: 'blocks', after: null })]) } });
    expect(await run({}, false, 'remove', id)).toMatchObject({ ok: true });
    expect(await run({}, false, null, id)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(f.state.tasks.map((task) => task.version)).toEqual([1, 1, 1]);
  });

  it('plans a valid audited restore but rejects concealed and duplicate restores and a cycle', async () => {
    const f = setup();
    const changes = Object.entries(taskRelationToWire(f.edge)).map(([field, before]) => ({ field, before, after: null }));
    const event: AuditEvent = { id: f.deps.ids.nextId(), seq: '1', tenantId: 'tenant', actorUserId: 'user', actorId: f.record.createdByActorId,
      at: f.record.createdAt, source: 'api', action: 'task_relation.delete', entityId: f.publicId('rel', f.edge.id), entityType: 'task_relation',
      changes, host: null, sessionId: null, requestId: 'request', idempotencyKey: null, tokenId: null, planId: null, revertedEventId: null, causeEventId: null };
    const snapshot = await f.deps.catalog.snapshot('tenant');
    const plan = (patch: Partial<typeof snapshot> = {}) => planTaskRelationRevert(f.ctx, event, f.edge.id, { ...snapshot, ...patch }, f.record);
    expect(plan()).toMatchObject({ ok: true, value: { rows: [{ kind: 'task_relation', value: f.edge }] } });
    expect(plan({ relationEndpoints: [f.a] })).toMatchObject({ error: { details: { reason: 'stale_revert' } } });
    const reverse = { ...f.edge, fromTaskId: f.b.id, toTaskId: f.a.id };
    const otherId = f.deps.ids.nextId();
    expect(plan({ relations: [reverse] })).toMatchObject({ error: { details: { reason: 'stale_revert' } } });
    expect(plan({ relations: [{ ...f.edge, id: otherId }] })).toMatchObject({ error: { details: { reason: 'stale_revert' } } });
    expect(plan({ relations: [{ ...reverse, id: otherId }] })).toMatchObject({ error: { details: { reason: 'relation_cycle' } } });
    expect(planTaskRelationRevert(f.ctx, { ...event, changes: [] }, f.edge.id, snapshot, f.record)).toMatchObject({ error: { details: { reason: 'stale_revert' } } });
  });

  it('gives the same summary from list and detail and does not count unreadable or terminal blockers', async () => {
    const f = setup();
    const hiddenProject = f.deps.ids.nextId();
    const other = { ...f.a, ref: 'INB-4' };
    f.deps.tasks.relations = async () => [
      { taskId: f.b.id, relation: f.edge, other: f.a },
      { taskId: f.b.id, relation: { ...f.edge, id: f.deps.ids.nextId() }, other },
      { taskId: f.b.id, relation: f.edge, other: { ...f.c, statusCategory: 'cancelled' } },
      { taskId: f.b.id, relation: f.edge, other: { ...f.a, projectId: hiddenProject } },
    ];
    const ctx = { ...f.ctx, identity: { ...f.ctx.identity, projectAccess: { mode: 'listed' as const, projectIds: [f.project.id] } } };
    const result = await readRelations(ctx, f.b.ref, f.deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const summary = summarizeBlockers(result.value.relations);
    expect(summary).toEqual({ openBlockerCount: 2, openBlockerRef: f.a.ref });
    expect((await taskBlockers('tenant', ctx, [f.b.id], f.deps.tasks)).get(f.b.id)).toEqual(summary);
  });
});
