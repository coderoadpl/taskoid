import { describe, expect, it, vi } from 'vitest';
import { auditEventSchema, commentSchema, encodePublicId, err, appError, ok, projectSchema, type FieldChange, type Identity } from '@taskoid/domain';
import { commentToWire } from '@taskoid/contract';
import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { catalogFixture } from '../testing/project-catalog.js';
import { writeRequest } from '../testing/write.js';
import { matchesTask } from './task-update.js';
import { authorizeCommentRevert, listComments, planCommentRevert, writeComment } from './comments.js';

const serialize = (data: unknown) => ({ status: 200, headers: {}, body: JSON.stringify({ ok: true, data }) });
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
  const project = projectSchema.parse({ id: task.projectId, tenantId: 'tenant', name: 'Work', key: 'WRK', description: '', color: 'gray', icon: null,
    sensitivity: 'normal', parentId: null, estimateScheme: 'count', isInbox: false, archivedAt: null, deletedAt: null, createdAt: at, updatedAt: at, version: 1 });
  f.state.projects = [project];
  const read = { comments: { listByTask: vi.fn(async () => ({ items: [record], next: { createdAt: at, id: record.id } })) }, tasks: { find: vi.fn(async () => ({ task, labels: [] })) },
    catalog: { findProject: vi.fn(async (): Promise<typeof project | null> => project) } };
  const member = { ...f.ctx.identity, staffRole: null, memberId: 'member-id' };
  const stranger = { ...member, actor: { ...actor, id: f.deps.ids.nextId() } };
  const agent = { ...member, actor: { ...actor, kind: 'agent' as const, userId: null, agentKind: 'other' as const, hostLabel: 'test' } };
  const call = (op: Parameters<typeof writeComment>[1], ref: string, input: unknown, identity = f.ctx.identity, options: Partial<typeof writeRequest> = {}) =>
    writeComment(ownerContext(identity), op, ref, input, f.deps, { ...writeRequest, ...options }, serialize);
  const revertEvent = (action: string, changes: FieldChange[]) => auditEventSchema.parse({ id: f.deps.ids.nextId(),
    tenantId: 'tenant', seq: '1', at, actorUserId: actor.userId, actorId: actor.id, tokenId: null, sessionId: null, host: null,
    source: 'api', requestId: 'id', idempotencyKey: null, planId: null, entityType: 'comment', entityId: id, action, changes });
  return { ...f, actor, member, stranger, agent, task, project, record, read, at, id, call, revertEvent };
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

  it('refuses comment reads on a sensitive project to a token without sensitive:read', async () => {
    const f = setup();
    f.read.catalog.findProject.mockImplementation(async () => ({ ...f.project, sensitivity: 'sensitive' }));
    const reader = { ...f.member, scopes: ['tasks:read', 'comments:read'] };
    expect(await listComments(ownerContext(reader), f.task.ref, {}, f.read)).toMatchObject({ ok: false, error: { code: 'forbidden', message: 'The token cannot read comments on a sensitive project' } });
    f.read.catalog.findProject.mockImplementationOnce(async () => null);
    expect(await listComments(ownerContext(reader), f.task.ref, {}, f.read)).toMatchObject(forbidden);
    expect(f.read.comments.listByTask).not.toHaveBeenCalled();
    expect(await listComments(ownerContext({ ...reader, scopes: [...reader.scopes, 'sensitive:read'] }), f.task.ref, {}, f.read)).toMatchObject({ ok: true });
    f.read.catalog.findProject.mockClear();
    expect(await listComments(f.ctx, f.task.ref, {}, f.read)).toMatchObject({ ok: true });
    expect(f.read.catalog.findProject).not.toHaveBeenCalled();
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

  it('refuses every comment change on a sensitive project to a token without sensitive:read, before any body or version', async () => {
    const f = setup();
    f.state.projects = [{ ...f.project, sensitivity: 'sensitive' }];
    const token = { ...f.member, scopes: ['tasks:read', 'comments:create', 'comments:update', 'comments:delete'] };
    const refused = { ok: false, error: { code: 'forbidden', message: 'The token cannot change comments on a sensitive project' } };
    for (const options of [{ dryRun: true }, { dryRun: false }, { ifMatch: '"4"' }]) {
      expect(await f.call('create', f.task.ref, { body: 'Body' }, token, options)).toStrictEqual(refused);
      expect(await f.call('update', f.id, { body: 'Body' }, token, options)).toStrictEqual(refused);
      expect(await f.call('delete', f.id, {}, token, options)).toStrictEqual(refused);
      expect(await f.call('restore', f.id, {}, token, options)).toStrictEqual(refused);
    }
    f.state.projects = [];
    expect(await f.call('delete', f.id, {}, token, { dryRun: true })).toStrictEqual(refused);
    f.state.projects = [{ ...f.project, sensitivity: 'sensitive' }];
    expect(await f.call('update', f.id, { body: 'Body' }, { ...token, scopes: [...token.scopes, 'sensitive:read'] }, { dryRun: true }))
      .toMatchObject({ ok: true, value: { dryRun: true, changes: expect.arrayContaining([expect.objectContaining({ field: 'body', before: '**Notes**', after: 'Body' })]) } });
    expect(await f.call('delete', f.id, {}, f.ctx.identity, { dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.writes).toHaveLength(0);
  });

  it('requires a human owner with a session to change another actor’s comment', async () => {
    const f = setup();
    const owner = { ...f.ctx.identity, actor: f.stranger.actor };
    const agent = { ...owner, actor: { ...f.agent.actor, id: f.deps.ids.nextId() } };
    for (const [action, payload] of [['update', { body: 'New' }], ['delete', {}], ['restore', {}]] as const) {
      f.state.comment = action === 'restore' ? { ...f.record, deletedAt: f.at } : f.record;
      expect(await f.call(action, f.id, payload, agent)).toMatchObject(forbidden);
      expect(await f.call(action, f.id, payload, owner, { sessionId: null })).toMatchObject(forbidden);
      expect(await f.call(action, f.id, payload, owner)).toMatchObject({ ok: true });
    }
    expect(f.writes).toHaveLength(3);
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

  it('replays creation only with current access to the original task ID, not the original ref', async () => {
    const f = setup();
    f.state.tasks = [f.task];
    const baseSnapshot = f.deps.catalog.snapshot;
    const snapshot = vi.spyOn(f.deps.catalog, 'snapshot').mockImplementation(async (tenantId, selection) => {
      const result = await baseSnapshot(tenantId, selection);
      const write = selection?.commentWrite;
      if (!write || !('task' in write)) return result;
      const task = f.state.tasks.find((t) => t.tenantId === tenantId && t.deletedAt === null && matchesTask(t, write.task));
      return { ...result, commentTask: task ? { id: task.id, projectId: task.projectId } : null };
    });
    const request = { idempotencyKey: 'comment-create', requestHash: 'original-path-and-body' };
    const body = { body: 'Keep my receipt' };
    const created = await f.call('create', f.task.ref, body, f.member, request);
    expect(created).toMatchObject({ ok: true, value: { replayed: false } });
    if (!created.ok || !('response' in created.value)) throw new Error('Missing create receipt');
    expect(f.writes[0]?.request.requestHash).toBe(request.requestHash);
    const moved = { ...f.task, ref: 'NEW-1', projectId: f.deps.ids.nextId() };
    const replacement = { ...f.task, id: f.deps.ids.nextId() };
    f.state.tasks = [moved, replacement];
    const replay = { response: created.value.response, replayed: true };
    expect(await f.call('create', f.task.ref, body, f.member, request)).toEqual(ok(replay));
    expect(snapshot).toHaveBeenLastCalledWith('tenant', { commentWrite: { task: { id: f.task.id } } });
    const originalProjectOnly: Identity = { ...f.member, projectAccess: { mode: 'listed', projectIds: [f.task.projectId] } };
    expect(await f.call('create', f.task.ref, body, originalProjectOnly, request)).toMatchObject(missing);
    expect(await f.call('create', f.task.ref, body, { ...f.member, scopes: ['tasks:read'] }, request)).toMatchObject(forbidden);
    vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
    vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(ok(replay));
    expect(await f.call('create', f.task.ref, body, originalProjectOnly, request)).toMatchObject(missing);
    f.state.tasks = [{ ...moved, deletedAt: f.at }, replacement];
    expect(await f.call('create', f.task.ref, body, f.member, request)).toMatchObject(missing);
    expect(f.writes).toHaveLength(1);
  });

  it('re-checks the current project grant and sensitivity before returning a stored comment update or delete receipt', async () => {
    const f = setup();
    const receipt = { response: serialize({ comment: commentToWire(f.record) }), replayed: true };
    const listed: Identity = { ...f.member, projectAccess: { mode: 'listed', projectIds: [f.task.projectId] } };
    const token: Identity = { ...f.member, scopes: ['tasks:read', 'comments:update', 'comments:delete'] };
    const sensitive = { ok: false, error: { code: 'forbidden', message: 'The token cannot change comments on a sensitive project' } };
    const reset = () => { f.state.commentTask = { id: f.task.id, projectId: f.task.projectId }; f.state.projects = [f.project]; f.state.comment = f.record; };
    const moveAway = () => { f.state.commentTask = { id: f.task.id, projectId: f.deps.ids.nextId() }; };
    const markSensitive = () => { f.state.projects = [{ ...f.project, sensitivity: 'sensitive' }]; };
    const cases = [[listed, moveAway, missing], [token, markSensitive, sensitive]] as const;
    for (const [action, payload] of [['update', { body: 'Saved' }], ['delete', {}]] as const) {
      for (const [identity, change, refused] of cases) {
        reset();
        vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
        vi.spyOn(f.deps.catalog, 'apply').mockImplementationOnce(async () => { change(); return ok(receipt); });
        expect(await f.call(action, f.id, payload, identity)).toMatchObject(refused);
        reset();
        const request = { idempotencyKey: `${action}-${refused.error.code}`, principal: 'token:replay' };
        expect(await f.call(action, f.id, payload, identity, request)).toMatchObject({ ok: true, value: { replayed: false } });
        reset();
        expect(await f.call(action, f.id, payload, identity, request)).toMatchObject({ ok: true, value: { replayed: true } });
        change();
        expect(await f.call(action, f.id, payload, identity, request)).toMatchObject(refused);
      }
    }
    expect(f.writes).toHaveLength(4);
    reset();
    markSensitive();
    vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
    vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(ok(receipt));
    expect(await f.call('update', f.id, { body: 'Saved' }, { ...token, scopes: [...(token.scopes ?? []), 'sensitive:read'] })).toEqual(ok(receipt));
  });

  it('replans optimistic catalog conflicts and honors a saved receipt without writing', async () => {
    const f = setup();
    const response = serialize({ comment: commentToWire(f.record) });
    vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok({ response, replayed: true }));
    expect(await f.call('update', f.id, { body: 'Saved' }, f.member, { ifMatch: '"8"' })).toEqual(ok({ response, replayed: true }));
    expect(f.writes).toHaveLength(0);
    const apply = vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(err(appError('conflict', 'Retry', { reason: 'workspace_changed' })));
    expect(await f.call('update', f.id, { body: 'Fresh' }, f.member)).toMatchObject({ ok: true });
    expect(apply).toHaveBeenCalledTimes(2);
  });
});

describe('comment audit revert', () => {
  it('requires a proposal for an agent to undo creation or restoration, but not to undo an edit', () => {
    const f = setup();
    const ctx = ownerContext({ ...f.agent, scopes: ['tasks:read', 'tasks:update', 'comments:delete', 'comments:update'] });
    const create = f.revertEvent('comment.create', []);
    const restore = f.revertEvent('comment.restore', [{ field: 'deletedAt', before: f.at, after: null }]);
    for (const event of [create, restore]) {
      expect(authorizeCommentRevert(ctx, f.state, f.agent.actor, event, writeRequest.sessionId)).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    }
    expect(authorizeCommentRevert(ctx, f.state, f.agent.actor, f.revertEvent('comment.update', []), writeRequest.sessionId)).toEqual(ok(f.record));
  });

  it('requires tasks:update and the relevant comment scope for tokens, plus author or workspace owner', () => {
    const f = setup();
    const update = f.revertEvent('comment.update', []);
    const deleted = f.revertEvent('comment.delete', [{ field: 'deletedAt', before: null, after: f.at }]);
    for (const [event, scopes] of [
      [update, ['tasks:read', 'comments:update']],
      [update, ['tasks:read', 'tasks:update', 'comments:delete']],
      [deleted, ['tasks:read', 'tasks:update', 'comments:update']],
    ] as const) {
      expect(authorizeCommentRevert(ownerContext({ ...f.member, scopes }), f.state, f.actor, event, writeRequest.sessionId)).toMatchObject(forbidden);
    }
    for (const [event, commentScope] of [[update, 'comments:update'], [deleted, 'comments:delete']] as const) {
      const authorToken = { ...f.member, scopes: ['tasks:read', 'tasks:update', commentScope],
        projectAccess: { mode: 'listed', projectIds: [f.task.projectId] } as const };
      expect(authorizeCommentRevert(ownerContext(authorToken), f.state, f.actor, event, writeRequest.sessionId)).toEqual(ok(f.record));
    }
    expect(authorizeCommentRevert(ownerContext({ ...f.member, memberId: null }), f.state, f.actor, update, writeRequest.sessionId)).toMatchObject(forbidden);
    expect(authorizeCommentRevert(ownerContext(f.stranger), f.state, f.stranger.actor, update, writeRequest.sessionId)).toMatchObject(forbidden);
  });

  it('requires a human owner with a session to revert a change to another actor’s comment', () => {
    const f = setup();
    const update = f.revertEvent('comment.update', []);
    const owner = { ...f.ctx.identity, actor: f.stranger.actor };
    const agent = { ...owner, actor: { ...f.agent.actor, id: f.deps.ids.nextId() } };
    expect(authorizeCommentRevert(ownerContext(agent), f.state, agent.actor, update, writeRequest.sessionId)).toMatchObject(forbidden);
    expect(authorizeCommentRevert(ownerContext(owner), f.state, owner.actor, update, null)).toMatchObject(forbidden);
    expect(authorizeCommentRevert(ownerContext(owner), f.state, owner.actor, update, writeRequest.sessionId)).toEqual(ok(f.record));
  });

  it('conceals missing comments, deleted parent tasks and tasks outside the project grant', () => {
    const f = setup();
    const event = f.revertEvent('comment.update', []);
    const hidden = ownerContext({ ...f.member, projectAccess: { mode: 'listed', projectIds: [] } });
    expect(authorizeCommentRevert(hidden, f.state, f.actor, event, writeRequest.sessionId)).toMatchObject(missing);
    expect(authorizeCommentRevert(f.ctx, { ...f.state, commentTask: null }, f.actor, event, writeRequest.sessionId)).toMatchObject(missing);
    expect(authorizeCommentRevert(f.ctx, { ...f.state, comment: null }, f.actor, event, writeRequest.sessionId)).toMatchObject(missing);
  });

  it('restores editedAt for both a body edit and an editedAt-only event', () => {
    const f = setup();
    const current = { ...f.record, version: 2, body: 'New body', editedAt: f.at };
    const previous = '2026-11-23T00:00:00.000Z';
    const version = { field: 'version', before: 1, after: 2 };
    const edit = f.revertEvent('comment.update', [version, { field: 'body', before: f.record.body, after: current.body },
      { field: 'editedAt', before: null, after: f.at }]);
    const onlyTimestamp = f.revertEvent('comment.update', [version, { field: 'editedAt', before: previous, after: f.at }]);
    expect(planCommentRevert(current, edit, f.at)).toMatchObject({ ok: true, value: { rows: [{ value: { body: f.record.body, editedAt: null, version: 3 } }] } });
    expect(planCommentRevert(current, onlyTimestamp, f.at)).toMatchObject({ ok: true, value: { rows: [{ value: { body: current.body, editedAt: previous, version: 3 } }] } });
    const invalidTimestamp = f.revertEvent('comment.update', [version, { field: 'editedAt', before: 'invalid', after: f.at }]);
    expect(planCommentRevert(current, invalidTimestamp, f.at)).toMatchObject({ ok: false, error: { code: 'conflict' } });
  });
});
