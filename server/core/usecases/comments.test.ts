import { describe, expect, it, vi } from 'vitest';
import { auditEventSchema, commentSchema, encodePublicId, err, appError, ok, type Identity } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { catalogFixture } from '../testing/project-catalog.js';
import { writeRequest } from '../testing/write.js';
import { listComments, planCommentRevert, writeComment } from './comments.js';

const serialize = (data: unknown) => ({ status: 200, headers: {}, body: JSON.stringify(data) });
const ownerContext = (identity: Identity) => ({ identity, tenantCreationMode: 'closed' as const });
const invalid = { ok: false, error: { code: 'validation' } };
const missing = { ok: false, error: { code: 'not_found' } };
const forbidden = { ok: false, error: { code: 'forbidden' } };

const setup = () => {
  const f = catalogFixture();
  const actor = f.ctx.identity.actor;
  if (!actor) throw new Error('Missing test actor');
  const task = taskFixture({ id: f.deps.ids.nextId(), projectId: f.deps.ids.nextId(), tenantId: 'tenant' });
  const at = f.deps.clock.nowIso();
  const record = commentSchema.parse({ id: f.deps.ids.nextId(), kind: 'note', taskId: task.id, tenantId: 'tenant', authorActorId: actor.id,
    body: '**Notes**', createdAt: at, editedAt: null, deletedAt: null, version: 1 });
  const id = encodePublicId('cmt', record.id) ?? '';
  f.state.commentTask = { id: task.id, projectId: task.projectId };
  f.state.comment = record;
  const read = { comments: { listByTask: vi.fn(async () => ({ items: [record], next: { createdAt: at, id: record.id } })) }, tasks: { find: vi.fn(async () => ({ task, labels: [] })) } };
  const member = { ...f.ctx.identity, staffRole: null, memberId: 'member-id' };
  const stranger = { ...member, actor: { ...actor, id: f.deps.ids.nextId() } };
  const agent = { ...member, actor: { ...actor, kind: 'agent' as const, userId: null, agentKind: 'other' as const, hostLabel: 'test' } };
  const call = (op: Parameters<typeof writeComment>[1], ref: string, input: unknown, identity = f.ctx.identity, options: Partial<typeof writeRequest> = {}) =>
    writeComment(ownerContext(identity), op, ref, input, f.deps, { ...writeRequest, ...options }, serialize);
  return { ...f, actor, member, stranger, agent, task, record, read, at, id, call };
};

describe('task comments use cases', () => {
  it('authorizes every operation before repository access and requires a live actor to write', async () => {
    const f = setup();
    const snapshot = vi.spyOn(f.deps.catalog, 'snapshot');
    const visitor = { ...f.ctx.identity, staffRole: null, memberId: null };
    for (const action of ['create', 'update', 'delete', 'restore'] as const) {
      expect(await f.call(action, 'invalid', {}, visitor)).toMatchObject(forbidden);
      expect(await f.call(action, 'invalid', {}, { ...f.member, actor: { ...f.actor, disabledAt: f.at } })).toMatchObject(forbidden);
    }
    expect(await listComments(ownerContext(visitor), f.task.ref, {}, f.read)).toMatchObject(forbidden);
    expect(f.read.tasks.find).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    expect(f.writes).toHaveLength(0);
  });

  it('requires a visible live task and the comment read scope, and maps a page oldest-first cursor', async () => {
    const f = setup();
    expect(await listComments(f.ctx, 'invalid', {}, f.read)).toMatchObject(invalid);
    expect(await listComments(f.ctx, f.task.ref, { cursor: 'invalid' }, f.read)).toMatchObject(invalid);
    expect(await listComments(ownerContext({ ...f.member, scopes: ['comments:read'] }), f.task.ref, {}, f.read)).toMatchObject(missing);
    expect(await listComments(ownerContext({ ...f.member, projectAccess: { mode: 'listed', projectIds: [] } }), f.task.ref, {}, f.read)).toMatchObject(missing);
    expect(await listComments(ownerContext({ ...f.member, scopes: ['tasks:read'] }), f.task.ref, {}, f.read)).toMatchObject(forbidden);
    expect(f.read.comments.listByTask).not.toHaveBeenCalled();
    const allowed = ownerContext({ ...f.member, scopes: ['tasks:read', 'comments:read'] });
    expect(await listComments(allowed, f.task.ref, { limit: 1 }, f.read)).toMatchObject({ ok: true, value: { items: [{ id: f.id, body: f.record.body }], nextCursor: expect.any(String) } });
    expect(f.read.comments.listByTask).toHaveBeenCalledWith('tenant', f.task.id, f.task.projectId, { after: null, limit: 1 });
    f.read.tasks.find.mockImplementationOnce(async () => { throw new Error('unavailable'); });
    await expect(listComments(allowed, f.task.ref, {}, f.read)).rejects.toThrow('unavailable');
  });

  it('validates Markdown and the 15,000-character limit on create and edit, and rejects public system comments', async () => {
    const f = setup();
    for (const body of ['', 'x'.repeat(15_001), '𐐀'.repeat(15_001), 'x\0']) {
      expect(await f.call('create', f.task.ref, { body })).toMatchObject(invalid);
      expect(await f.call('update', f.id, { body })).toMatchObject(invalid);
    }
    expect(await f.call('create', f.task.ref, { body: 'server only', kind: 'system' })).toMatchObject(invalid);
    expect(await f.call('create', f.task.ref, { body: 'server only', kind: 'system' }, { ...f.agent, scopes: ['tasks:read', 'comments:create'] })).toMatchObject(invalid);
    expect(await f.call('create', f.task.ref, { body: '𐐀'.repeat(15_000) }, f.member, { dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true, result: { comment: { kind: 'note' } } } });
    expect(await f.call('update', f.id, { body: 'a'.repeat(15_000) }, f.member, { dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.writes).toHaveLength(0);
  });

  it('enforces task project access, per-action token scopes and author or owner (not admin)', async () => {
    const f = setup();
    const body = { body: 'Body' };
    expect(await f.call('create', f.task.ref, body, { ...f.member, scopes: ['tasks:read'] })).toMatchObject(forbidden);
    expect(await f.call('create', f.task.ref, body, { ...f.member, projectAccess: { mode: 'listed', projectIds: [] } })).toMatchObject(missing);
    expect(await f.call('create', f.task.ref, body, { ...f.agent, scopes: ['tasks:read', 'comments:create'] })).toMatchObject({ ok: true });
    f.state.comment = f.record;
    for (const [action, payload] of [['update', body], ['delete', {}], ['restore', {}]] as const) {
      expect(await f.call(action, f.id, payload, f.stranger)).toMatchObject(forbidden);
      expect(await f.call(action, f.id, payload, { ...f.stranger, staffRole: 'admin' })).toMatchObject(forbidden);
      expect(await f.call(action, f.id, payload, { ...f.member, scopes: ['tasks:read', 'comments:read'] })).toMatchObject(forbidden);
    }
    expect(await f.call('update', f.id, body, { ...f.stranger, staffRole: 'owner' })).toMatchObject({ ok: true });
    expect(await f.call('update', f.id, body, { ...f.member, scopes: ['tasks:read', 'comments:update'] })).toMatchObject({ ok: true });
    expect(await f.call('delete', f.id, {}, { ...f.agent, scopes: ['tasks:read', 'comments:delete'] })).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    f.state.commentTask = null;
    expect(await f.call('create', f.task.ref, body)).toMatchObject(missing);
    expect(await f.call('update', f.id, body)).toMatchObject(missing);
    expect(await f.call('delete', f.id, {})).toMatchObject(missing);
  });

  it('guards version disclosure and records update, delete, restore and audit inversion plans', async () => {
    const f = setup();
    expect(await f.call('update', f.id, { body: 'New' }, f.stranger, { ifMatch: '"4"' })).toMatchObject(forbidden);
    expect(await f.call('update', f.id, { body: 'New' }, f.member, { ifMatch: '"4"' })).toMatchObject({ ok: false, error: { code: 'precondition_failed', details: { current: { id: f.id, version: 1 } } } });
    expect(await f.call('update', f.id, { body: 'New' }, f.member, { ifMatch: 'W/"1"' })).toMatchObject(invalid);
    expect(await f.call('restore', f.id, {})).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.call('update', f.id, { body: 'New' }, f.member, { ifMatch: '"1"' })).toMatchObject({ ok: true });
    expect(f.writes.at(-1)).toMatchObject({ result: { value: { editedAt: f.at, version: 2, body: 'New' } }, audit: [{ action: 'comment.update' }] });
    expect(await f.call('delete', f.id, {}, f.member)).toMatchObject({ ok: true });
    expect(f.writes.at(-1)).toMatchObject({ result: { value: { deletedAt: f.at } }, audit: [{ action: 'comment.delete' }], jobs: [{ name: 'trash.purge' }] });
    f.state.comment = { ...f.record, version: 2, deletedAt: f.at };
    const entry = f.writes.at(-1)?.audit[0];
    const event = auditEventSchema.parse({ ...entry, tenantId: 'tenant', seq: '1', at: f.at, actorUserId: f.actor.userId, actorId: f.actor.id,
      tokenId: null, sessionId: null, host: null, source: 'api', requestId: 'id', idempotencyKey: null, planId: null });
    expect(planCommentRevert(f.state.comment, event, f.at)).toMatchObject({ ok: true, value: { rows: [{ value: { deletedAt: null, version: 3 } }] } });
    expect(await f.call('update', f.id, { body: 'Deleted' })).toMatchObject(missing);
    expect(await f.call('restore', f.id, {}, { ...f.stranger, staffRole: 'owner' }, { ifMatch: '"2"' })).toMatchObject({ ok: true });
    expect(f.writes.at(-1)).toMatchObject({ result: { value: { deletedAt: null } }, audit: [{ action: 'comment.restore' }] });
    f.state.comment.deletedAt = '2026-10-24T00:00:00.000Z';
    expect(await f.call('restore', f.id, {})).toMatchObject(missing);
  });

  it('replans optimistic catalog conflicts and honors a saved receipt without writing', async () => {
    const f = setup();
    const response = serialize({ saved: true });
    vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok({ response, replayed: true }));
    expect(await f.call('update', f.id, { body: 'Saved' }, f.member, { ifMatch: '"8"' })).toEqual(ok({ response, replayed: true }));
    expect(f.writes).toHaveLength(0);
    const apply = vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(err(appError('conflict', 'Retry', { reason: 'workspace_changed' })));
    expect(await f.call('update', f.id, { body: 'Fresh' }, f.member)).toMatchObject({ ok: true });
    expect(apply).toHaveBeenCalledTimes(2);
  });
});
