import { describe, expect, it, vi } from 'vitest';
import { commentSchema, decodePublicId, encodePublicId, ok, type AuditEvent, type TaskRelation } from '@taskoid/domain';
import { taskRelationToWire } from '@taskoid/contract';
import { taskCatalogFixture } from '../testing/task-catalog.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import type { Ctx } from '../context.js';
import { isAuditAuthorOrHumanOwner, revertAudit } from './audit-revert.js';
import { addTask } from './tasks.js';
import { writeTask } from './task-update.js';
import { bulkTasks } from './task-bulk.js';
import { trashTask } from './task-trash.js';
import { writeProject } from './projects.js';
import { writeLabel } from './labels.js';
import { writeStatus } from './statuses.js';
import { writeSection } from './sections.js';

const setup = () => {
  const f = taskCatalogFixture();
  const events = new Map<string, AuditEvent>();
  const deps = { ...f.deps, audit: { list: async () => [], find: async (_tenantId: string, id: string) => events.get(id) ?? null,
    latestFor: async (_tenantId: string, entityId: string) => [...events.values()].filter((e) => e.entityId === entityId).sort((a, b) => Number(a.seq) - Number(b.seq)).at(-1)?.id ?? null,
    caused: async (_tenantId: string, causeEventId: string, entityIds: readonly string[]) => [...events.values()].filter((e) => e.causeEventId === causeEventId && entityIds.includes(e.entityId)) } };
  const record = (at = '2026-11-23T00:00:00.000Z') => {
    const write = f.writes.at(-1);
    if (!write) throw new Error('Nothing was written');
    const recorded = write.audit.map((entry, i) => {
      const event: AuditEvent = {
        id: entry.id, tenantId: 'tenant', seq: String(events.size + i + 1), at, actorUserId: 'user', actorId: f.ctx.identity.actor?.id ?? null,
        tokenId: null, sessionId: 'session-1', host: null, source: 'api', requestId: 'request', idempotencyKey: null, planId: null, revertedEventId: null,
        entityType: entry.entityType, entityId: entry.entityId, action: entry.action, changes: entry.changes, causeEventId: entry.causeEventId ?? null,
      };
      events.set(event.id, event);
      return encodePublicId('aud', event.id) ?? '';
    });
    return recorded;
  };
  const expectOk = async (result: Promise<{ ok: boolean }>) => {
    const value = await result;
    if (!value.ok) throw new Error(JSON.stringify(value));
  };
  const revert = (id: string | undefined, ctx: Ctx = f.ctx, input: unknown = {}) => revertAudit(ctx, id ?? '', input, deps, writeRequest, serializeTestWrite);
  const task = async (input: Record<string, unknown> = {}) => {
    await expectOk(addTask(f.ctx, { title: 'Task', ...input }, f.deps, writeRequest, serializeTestWrite));
    const created = f.state.tasks.at(-1);
    if (!created) throw new Error('Missing task');
    return { uuid: created.id, id: f.publicId('tsk', created.id), event: record()[0] };
  };
  const row = (uuid: string) => f.state.tasks.find((t) => t.id === uuid);
  const plant = (patch: Partial<AuditEvent>) => {
    const event: AuditEvent = {
      id: '019b0000-0000-7000-8000-0000000ccccc', tenantId: 'tenant', seq: '999', at: '2026-11-23T00:00:00.000Z', actorUserId: 'user', actorId: f.ctx.identity.actor?.id ?? null,
      tokenId: null, sessionId: null, host: null, source: 'api', requestId: 'request', idempotencyKey: null, planId: null, revertedEventId: null,
      entityType: 'task', entityId: 'tsk_00000000000000000000000000', action: 'task.update', changes: [], ...patch,
    };
    events.set(event.id, event);
    return encodePublicId('aud', event.id) ?? '';
  };
  return { ...f, deps, events, record, revert, task, row, expectOk, plant };
};

type ProjectAccess = NonNullable<Ctx['identity']['projectAccess']>;
const ALL_PROJECTS: ProjectAccess = { mode: 'all_including_future' };
const replaySetup = async () => {
  const f = setup();
  const token = (scopes: string[], projectAccess: ProjectAccess = ALL_PROJECTS): Ctx => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess } });
  const task = await f.task({ title: 'Before', description: 'Vault body', externalRefs: [{ source: 'crm', id: 'deal-1' }] });
  await f.expectOk(writeTask(f.ctx, 'update', task.id, { title: 'After' }, f.deps, writeRequest, serializeTestWrite));
  const [update] = f.record();
  const request = { ...writeRequest, idempotencyKey: 'revert-replay' };
  const replay = (ctx: Ctx) => revertAudit(ctx, update ?? '', {}, f.deps, request, serializeTestWrite);
  const unchanged = () => {
    const state = structuredClone(f.state);
    const writes = f.writes.length;
    return () => { expect(f.state).toEqual(state); expect(f.writes).toHaveLength(writes); };
  };
  return { ...f, token, task, update, request, replay, unchanged };
};
const storedRevert = async (scopes: string[], projectAccess: ProjectAccess = ALL_PROJECTS) => {
  const f = await replaySetup();
  const first = await f.replay(f.token(scopes, projectAccess));
  if (!first.ok || 'dryRun' in first.value) throw new Error('Expected an applied revert');
  return { ...f, first: first.value };
};
const guardedReplay = async () => {
  const f = setup();
  const first = await f.task({ title: 'First' });
  const second = await f.task({ title: 'Second' });
  await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
  const away = f.state.projects.at(-1)?.id ?? '';
  const token = (scopes: string[], projectAccess: ProjectAccess = ALL_PROJECTS): Ctx => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess } });
  const listed = (scopes: string[]) => token(scopes, { mode: 'listed', projectIds: [f.project.id] });
  const request = { ...writeRequest, idempotencyKey: 'guarded-replay' };
  const replay = (ctx: Ctx, event: string) => revertAudit(ctx, event, {}, f.deps, request, serializeTestWrite);
  const settle = () => {
    const state = structuredClone(f.state);
    const writes = f.writes.length;
    const audit = f.writes.flatMap((w) => w.audit).length;
    return () => { expect(f.state).toEqual(state); expect(f.writes).toHaveLength(writes); expect(f.writes.flatMap((w) => w.audit)).toHaveLength(audit); };
  };
  const onReplay = (change: () => void) => {
    const read = f.deps.catalog.replay;
    let check = () => {};
    vi.spyOn(f.deps.catalog, 'replay').mockImplementationOnce(async (...args) => { change(); check = settle(); return read(...args); });
    return () => check();
  };
  const onApply = (change: () => void, response: { status: number; headers: Record<string, string>; body: string }) => {
    let check = () => {};
    vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
    vi.spyOn(f.deps.catalog, 'apply').mockImplementationOnce(async () => { change(); check = settle(); return ok({ response, replayed: true }); });
    return () => check();
  };
  return { ...f, first, second, away, token, listed, replay, settle, onReplay, onApply };
};

const commentReplay = async () => {
  const f = await guardedReplay();
  const author = f.ctx.identity.actor?.id ?? '';
  const at = f.deps.clock.nowIso();
  const comment = commentSchema.parse({ id: f.deps.ids.nextId(), kind: 'note', taskId: f.first.uuid, tenantId: 'tenant', authorActorId: author,
    body: 'Edited note', createdAt: at, editedAt: at, deletedAt: null, version: 2 });
  f.state.comment = comment;
  f.state.commentTask = { id: f.first.uuid, projectId: f.project.id };
  const event = f.plant({ entityType: 'comment', entityId: encodePublicId('cmt', comment.id) ?? '', action: 'comment.update',
    changes: [{ field: 'body', before: 'Vault note', after: 'Edited note' }, { field: 'version', before: 1, after: 2 }] });
  const scopes = ['tasks:read', 'tasks:update', 'comments:update'];
  const cases = [
    { ctx: f.listed(scopes), change: () => { f.state.commentTask = { id: f.first.uuid, projectId: f.away }; }, refused: { ok: false, error: { code: 'not_found' } } },
    { ctx: f.token(scopes), change: () => { f.project.sensitivity = 'sensitive'; }, refused: { ok: false, error: { code: 'forbidden' } } },
  ] as const;
  const reset = () => { f.state.commentTask = { id: f.first.uuid, projectId: f.project.id }; f.project.sensitivity = 'normal'; };
  return { ...f, event, cases, reset };
};

const relationReplay = async (action: 'task_relation.create' | 'task_relation.delete') => {
  const f = await guardedReplay();
  const edge: TaskRelation = { id: f.deps.ids.nextId(), workspaceId: f.state.workspaceId ?? '', kind: 'blocks', fromTaskId: f.first.uuid, toTaskId: f.second.uuid,
    createdByActorId: f.ctx.identity.actor?.id ?? '', createdAt: f.deps.clock.nowIso() };
  const wire = taskRelationToWire(edge);
  if (action === 'task_relation.create') f.state.relations = [edge];
  const event = f.plant({ entityType: 'task_relation', entityId: wire.id, action,
    changes: Object.entries(wire).map(([field, value]) => action === 'task_relation.create' ? { field, before: null, after: value } : { field, before: value, after: null }) });
  const response = serializeTestWrite({ revertedEventId: event, entityType: 'task_relation', entity: wire });
  const scopes = ['tasks:read', 'tasks:update'];
  const moveAway = () => { f.state.tasks = f.state.tasks.map((t) => t.id === f.second.uuid ? { ...t, projectId: f.away } : t); };
  const cases = [
    { ctx: f.token(['tasks:update']), change: () => {}, refused: { ok: false, error: { code: 'conflict', details: { reason: 'already_applied' } } } },
    { ctx: f.listed(scopes), change: moveAway, refused: { ok: false, error: { code: 'not_found' } } },
  ] as const;
  return { ...f, edge, event, response, scopes, moveAway, cases };
};

const bodyOf = (result: Awaited<ReturnType<typeof revertAudit>>) => result.ok && 'response' in result.value ? result.value.response.body : '';

describe('audit revert', () => {
  it('allows the author or a human workspace owner with an active session', () => {
    const human = { id: 'human', kind: 'human' } as const;
    const agent = { id: 'agent', kind: 'agent' } as const;
    const sessionId = 'session-1';
    expect(isAuditAuthorOrHumanOwner(human, 'owner', agent.id, sessionId)).toBe(true);
    expect(isAuditAuthorOrHumanOwner(human, 'admin', agent.id, sessionId)).toBe(false);
    expect(isAuditAuthorOrHumanOwner(agent, 'owner', human.id, sessionId)).toBe(false);
    expect(isAuditAuthorOrHumanOwner(agent, null, agent.id, sessionId)).toBe(true);
    expect(isAuditAuthorOrHumanOwner(human, 'owner', agent.id, null)).toBe(false);
    expect(isAuditAuthorOrHumanOwner(agent, null, agent.id, null)).toBe(true);
  });

  it('restores before values of an unchanged task, refuses a changed one and records the reverted event', async () => {
    const f = setup();
    const task = await f.task({ title: 'Before' });
    await f.expectOk(writeTask(f.ctx, 'update', task.id, { title: 'After', priority: 1 }, f.deps, writeRequest, serializeTestWrite));
    const [update] = f.record();
    expect(await f.revert(update, f.ctx, { extra: true })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.revert(update)).toMatchObject({ ok: true });
    expect(f.row(task.uuid)).toMatchObject({ title: 'Before', priority: 4, version: 3 });
    expect(f.writes.at(-1)?.audit).toEqual([expect.objectContaining({ action: 'task.revert', revertedEventId: decodePublicId('aud', update) })]);
    expect(await f.revert(update)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
  });

  it('checks age, authorship, entity type and ids before planning', async () => {
    const f = setup();
    const task = await f.task();
    const [old] = await (async () => {
      await f.expectOk(writeTask(f.ctx, 'update', task.id, { title: 'Aged' }, f.deps, writeRequest, serializeTestWrite));
      return f.record('2026-11-10T00:00:00.000Z');
    })();
    expect(await f.revert(old)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    expect(await f.revert('aud_nope')).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.revert(encodePublicId('aud', '019b0000-0000-7000-8000-0000000fffff') ?? '')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const admin = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: 'admin' as const, actor: { ...actor, id: '019b0000-0000-7000-8000-0000000eeeee' } } };
    f.state.actors.push({ id: '019b0000-0000-7000-8000-0000000eeeee', disabledAt: null });
    expect(await f.revert(task.event, admin)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const visitor = { ...f.ctx, identity: { ...f.ctx.identity, staffRole: null, memberId: null } };
    expect(await f.revert(task.event, visitor)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await f.revert(f.plant({ entityType: 'workspace' }))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await f.revert(f.plant({ entityId: 'prj_00000000000000000000000000' }))).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('requires a non-author owner to be human and have an active session to revert a task update', async () => {
    const f = setup();
    const task = await f.task({ title: 'Before' });
    await f.expectOk(writeTask(f.ctx, 'update', task.id, { title: 'After' }, f.deps, writeRequest, serializeTestWrite));
    const [update] = f.record();
    if (!update) throw new Error('Missing update event');
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agentId = '019b0000-0000-7000-8000-0000000aaaaa';
    const ownerId = '019b0000-0000-7000-8000-0000000bbbbb';
    const agentOwner: Ctx = {
      ...f.ctx,
      identity: { ...f.ctx.identity, staffRole: 'owner', actor: { ...actor, id: agentId, kind: 'agent', userId: null, agentKind: 'codex', hostLabel: 'host' } },
    };
    const humanOwner: Ctx = {
      ...f.ctx,
      identity: { ...f.ctx.identity, staffRole: 'owner', actor: { ...actor, id: ownerId } },
    };
    f.state.actors.push({ id: agentId, disabledAt: null }, { id: ownerId, disabledAt: null });

    expect(await f.revert(update, agentOwner)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.row(task.uuid)?.title).toBe('After');
    const sessionlessOwner = await revertAudit(humanOwner, update, {}, f.deps, { ...writeRequest, sessionId: null }, serializeTestWrite);
    expect(sessionlessOwner).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.row(task.uuid)?.title).toBe('After');
    await f.expectOk(f.revert(update, humanOwner));
    expect(f.row(task.uuid)?.title).toBe('Before');
  });

  it('turns task create and restore events into deletes and delete events into restores', async () => {
    const f = setup();
    const task = await f.task();
    await f.expectOk(trashTask(f.ctx, 'delete', task.id, {}, f.deps, writeRequest, serializeTestWrite));
    const [deletion] = f.record();
    await f.expectOk(f.revert(deletion));
    expect(f.row(task.uuid)).toMatchObject({ deletedAt: null, version: 3 });
    const [restore] = f.record();
    await f.expectOk(f.revert(restore));
    expect(f.row(task.uuid)?.deletedAt).not.toBeNull();
    expect(f.writes.at(-1)?.audit[0]?.action).toBe('task.revert');
    const fresh = await f.task();
    await f.expectOk(f.revert(fresh.event));
    expect(f.row(fresh.uuid)?.deletedAt).not.toBeNull();
  });

  it('replays a stored revert even after the event aged past seven days', async () => {
    const f = setup();
    const task = await f.task({ title: 'Kept' });
    await f.expectOk(writeTask(f.ctx, 'update', task.id, { title: 'Edited' }, f.deps, writeRequest, serializeTestWrite));
    const [update] = f.record();
    const request = { ...writeRequest, idempotencyKey: 'revert-key' };
    const first = await revertAudit(f.ctx, update ?? '', {}, f.deps, request, serializeTestWrite);
    if (!first.ok || 'dryRun' in first.value) throw new Error('Expected an applied revert');
    const later = { ...f.deps, clock: { nowIso: () => '2026-12-05T00:00:00.000Z' } };
    expect(await revertAudit(f.ctx, update ?? '', {}, later, request, serializeTestWrite)).toEqual({ ok: true, value: { response: first.value.response, replayed: true } });
    expect(await revertAudit(f.ctx, update ?? '', {}, later, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });

  it('redacts a stored task revert replayed after its project turned sensitive, without reapplying it', async () => {
    const f = await storedRevert(['tasks:read', 'tasks:update']);
    expect(f.first.response.body).toContain('Vault body');
    f.project.sensitivity = 'sensitive';
    const unchanged = f.unchanged();
    const replayed = await f.replay(f.token(['tasks:read', 'tasks:update']));
    expect(replayed).toMatchObject({ ok: true, value: { replayed: true } });
    expect(bodyOf(replayed)).not.toMatch(/Vault body|deal-1/);
    expect(JSON.parse(bodyOf(replayed))).toMatchObject({ data: { entity: { title: 'Before', description: '[sensitive]', externalRefs: [] } } });
    expect(await f.replay(f.token(['tasks:read', 'tasks:update', 'sensitive:read']))).toEqual({ ok: true, value: { response: f.first.response, replayed: true } });
    unchanged();
  });

  it('answers not_found when a listed token replays a stored task revert after the task left its projects', async () => {
    const f = await replaySetup();
    const listed = (projectId: string) => f.token(['tasks:read', 'tasks:update'], { mode: 'listed', projectIds: [projectId] });
    await f.expectOk(f.replay(listed(f.project.id)));
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
    const away = f.state.projects.at(-1)?.id ?? '';
    await f.expectOk(writeTask(f.ctx, 'update', f.task.id, { projectId: f.publicId('prj', away) }, f.deps, writeRequest, serializeTestWrite));
    const unchanged = f.unchanged();
    expect(await f.replay(listed(f.project.id))).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await f.replay(listed(away))).toMatchObject({ ok: true, value: { replayed: true } });
    unchanged();
  });

  it('refuses a stored task revert payload to a token without tasks:read, without reapplying it', async () => {
    const f = await storedRevert(['tasks:update']);
    const unchanged = f.unchanged();
    const replayed = await f.replay(f.token(['tasks:update']));
    expect(replayed).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'already_applied' } } });
    expect(JSON.stringify(replayed)).not.toContain('Vault body');
    unchanged();
  });

  it('guards a stored task revert that the apply step replays after a concurrent commit', async () => {
    const f = await replaySetup();
    const ctx = f.token(['tasks:read', 'tasks:update']);
    const read = f.deps.catalog.snapshot;
    vi.spyOn(f.deps.catalog, 'snapshot').mockImplementationOnce(async (...args) => {
      const view = await read(...args);
      const committed = await f.replay(ctx);
      if (!committed.ok || 'dryRun' in committed.value) throw new Error('Expected an applied revert');
      const { response } = committed.value;
      f.project.sensitivity = 'sensitive';
      vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
      vi.spyOn(f.deps.catalog, 'apply').mockResolvedValueOnce(ok({ response, replayed: true }));
      return view;
    });
    const replayed = await f.replay(ctx);
    expect(replayed).toMatchObject({ ok: true, value: { replayed: true } });
    expect(bodyOf(replayed)).not.toMatch(/Vault body|deal-1/);
    expect(f.writes.flatMap((w) => w.audit).filter((a) => a.action === 'task.revert')).toHaveLength(1);
  });

  const COMMENT_CASES = [[0, 'leaves the listed projects'], [1, 'turns sensitive']] as const;
  const RELATION_CASES = [[0, 'lacks tasks:read'], [1, 'lost an endpoint project']] as const;
  const RELATION_ACTIONS = ['task_relation.create', 'task_relation.delete'] as const;

  it.each(COMMENT_CASES)('re-checks an early replay of a stored comment revert, without reapplying it, when the task %i: %s', async (index) => {
    const f = await commentReplay();
    const scenario = f.cases[index];
    expect(await f.replay(scenario.ctx, f.event)).toMatchObject({ ok: true, value: { replayed: false } });
    const unchanged = f.onReplay(scenario.change);
    expect(await f.replay(scenario.ctx, f.event)).toMatchObject(scenario.refused);
    unchanged();
    f.reset();
    expect(await f.replay(scenario.ctx, f.event)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(f.writes.flatMap((w) => w.audit).filter((a) => a.action === 'comment.revert')).toHaveLength(1);
  });

  it.each(COMMENT_CASES)('re-checks a comment revert the apply step replays after a concurrent commit when the task %i: %s', async (index) => {
    const f = await commentReplay();
    const scenario = f.cases[index];
    const first = await f.replay(scenario.ctx, f.event);
    if (!first.ok || 'dryRun' in first.value) throw new Error('Expected an applied revert');
    const unchanged = f.onApply(scenario.change, first.value.response);
    expect(await f.replay(scenario.ctx, f.event)).toMatchObject(scenario.refused);
    unchanged();
    expect(f.writes.flatMap((w) => w.audit).filter((a) => a.action === 'comment.revert')).toHaveLength(1);
  });

  it.each(RELATION_ACTIONS.flatMap((action) => RELATION_CASES.map(([index, label]) => [action, index, label] as const)))(
    're-checks both endpoints before an early replay of a stored %s revert, without reapplying it, when the caller %i: %s', async (action, index) => {
      const f = await relationReplay(action);
      const scenario = f.cases[index];
      expect(await f.replay(f.listed(f.scopes), f.event)).toMatchObject({ ok: true, value: { replayed: false } });
      expect(await f.replay(f.listed(f.scopes), f.event)).toMatchObject({ ok: true, value: { replayed: true } });
      const unchanged = f.onReplay(scenario.change);
      const replayed = await f.replay(scenario.ctx, f.event);
      expect(replayed).toMatchObject(scenario.refused);
      expect(JSON.stringify(replayed)).not.toContain(f.publicId('tsk', f.second.uuid));
      unchanged();
      expect(f.writes.flatMap((w) => w.audit).filter((a) => a.action === 'task_relation.revert')).toHaveLength(1);
    });

  it.each(RELATION_CASES)('re-checks both endpoints before a hard-delete relation revert returns a receipt replayed after a later event when the caller %i: %s', async (index) => {
    const f = await relationReplay('task_relation.delete');
    const scenario = f.cases[index];
    expect(await f.replay(f.listed(f.scopes), f.event)).toMatchObject({ ok: true, value: { replayed: false } });
    expect(await f.replay(f.listed(f.scopes), f.event)).toMatchObject({ ok: true, value: { replayed: true } });
    vi.spyOn(f.deps.catalog, 'replay').mockResolvedValueOnce(ok(null));
    vi.spyOn(f.deps.audit, 'latestFor').mockResolvedValueOnce('019b0000-0000-7000-8000-0000000fffff');
    const unchanged = f.onReplay(scenario.change);
    expect(await f.replay(scenario.ctx, f.event)).toMatchObject(scenario.refused);
    unchanged();
    expect(f.state.relations).toEqual([f.edge]);
    expect(f.writes.flatMap((w) => w.audit).filter((a) => a.action === 'task_relation.revert')).toHaveLength(1);
  });

  it.each(RELATION_ACTIONS)('re-checks both endpoints before returning a %s revert the apply step replays after a concurrent commit', async (action) => {
    const f = await relationReplay(action);
    const relations = structuredClone(f.state.relations);
    const writes = f.writes.length;
    const unchanged = f.onApply(f.moveAway, f.response);
    expect(await f.replay(f.listed(f.scopes), f.event)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    unchanged();
    expect(f.state.relations).toEqual(relations);
    expect(f.writes).toHaveLength(writes);
  });

  it('refuses to restore an external ref another task took and restores the before values of a mixed bulk event', async () => {
    const f = setup();
    const a = await f.task({ title: 'A', externalRefs: [{ source: 'gh', id: 'X' }] });
    await f.expectOk(writeTask(f.ctx, 'update', a.id, { externalRefs: [] }, f.deps, writeRequest, serializeTestWrite));
    const [dropped] = f.record();
    await f.task({ title: 'B', externalRefs: [{ source: 'gh', id: 'X' }] });
    expect(await f.revert(dropped)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    expect(f.row(a.uuid)?.externalRefs).toEqual([]);

    const mixed = await f.task({ title: 'Before bulk' });
    const row = f.row(mixed.uuid);
    if (!row) throw new Error('Missing task');
    const trashed = { ...row, title: 'After bulk', deletedAt: '2026-11-24T00:00:00.000Z', deletionId: '019b0000-0000-7000-8000-0000000ddddd', version: row.version + 1 };
    f.state.tasks = [...f.state.tasks.filter((t) => t.id !== row.id), trashed];
    const event = f.plant({ entityId: mixed.id, action: 'task.update', changes: [
      { field: 'title', before: 'Before bulk', after: 'After bulk' }, { field: 'deletedAt', before: null, after: trashed.deletedAt }, { field: 'version', before: row.version, after: trashed.version },
    ] });
    await f.expectOk(f.revert(event));
    expect(f.row(mixed.uuid)).toMatchObject({ title: 'Before bulk', deletedAt: null, version: trashed.version + 1 });
  });

  it('restores a task reparented then trashed in one bulk under its previous live parent', async () => {
    const f = setup();
    const a = await f.task({ title: 'A' });
    const b = await f.task({ title: 'B' });
    const child = await f.task({ title: 'Child', parentId: a.id });
    await f.expectOk(bulkTasks(f.ctx, { ops: [
      { clientItemId: 'move', op: 'update', id: child.id, input: { parentId: b.id } },
      { clientItemId: 'drop', op: 'delete', id: b.id },
    ] }, f.deps, writeRequest, serializeTestWrite));
    const events = f.record();
    const moved = events[f.writes.at(-1)?.audit.findIndex((e) => e.entityId === child.id) ?? -1];
    expect(f.row(child.uuid)).toMatchObject({ parentId: b.uuid, deletedAt: expect.any(String) });
    await f.expectOk(f.revert(moved));
    expect(f.row(child.uuid)).toMatchObject({ parentId: a.uuid, deletedAt: null });
    expect(f.row(b.uuid)?.deletedAt).not.toBeNull();
    expect(f.writes.at(-1)?.audit.find((e) => e.entityId === child.id)?.changes).toEqual(expect.arrayContaining([
      { field: 'parentId', before: b.id, after: a.id },
    ]));

    const lost = await f.task({ title: 'Lost' });
    const orphan = await f.task({ title: 'Orphan', parentId: lost.id });
    const keep = await f.task({ title: 'Keep' });
    await f.expectOk(bulkTasks(f.ctx, { ops: [
      { clientItemId: 'move', op: 'update', id: orphan.id, input: { parentId: keep.id } },
      { clientItemId: 'drop', op: 'delete', id: keep.id },
    ] }, f.deps, writeRequest, serializeTestWrite));
    const later = f.record();
    const orphanEvent = later[f.writes.at(-1)?.audit.findIndex((e) => e.entityId === orphan.id) ?? -1];
    await f.expectOk(trashTask(f.ctx, 'delete', lost.id, {}, f.deps, writeRequest, serializeTestWrite));
    expect(await f.revert(orphanEvent)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    expect(f.row(orphan.uuid)?.deletedAt).not.toBeNull();
  });

  it('refuses with revert_unsupported to revert a bulk event that moved a task across projects and trashed it or its subtree', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
    const awayUuid = f.state.projects.at(-1)?.id;
    const away = f.publicId('prj', awayUuid);
    const a = await f.task({ title: 'A' });
    const b = await f.task({ title: 'B', projectId: away });
    const child = await f.task({ title: 'Child', parentId: a.id });
    const grandchild = await f.task({ title: 'Grandchild', parentId: child.id });
    await f.expectOk(bulkTasks(f.ctx, { ops: [
      { clientItemId: 'move', op: 'update', id: child.id, input: { projectId: away, parentId: b.id } },
      { clientItemId: 'drop', op: 'delete', id: b.id },
    ] }, f.deps, writeRequest, serializeTestWrite));
    const events = f.record();
    const audit = f.writes.at(-1)?.audit ?? [];
    const eventOf = (id: string) => events[audit.findIndex((e) => e.entityId === id)];
    const writes = f.writes.length;
    for (const id of [child.id, grandchild.id]) {
      expect(await f.revert(eventOf(id))).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'revert_unsupported' } } });
    }
    expect(f.writes).toHaveLength(writes);
    expect(f.row(child.uuid)).toMatchObject({ projectId: awayUuid, parentId: b.uuid, deletedAt: expect.any(String) });
    expect(f.row(grandchild.uuid)).toMatchObject({ projectId: awayUuid, deletedAt: expect.any(String) });
  });

  it('moves a reverted parent back with its subtree and keeps the write-path invariants', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
    const away = f.publicId('prj', f.state.projects.at(-1)?.id);
    await f.expectOk(writeSection(f.ctx, 'create', null, { projectId: f.publicId('prj', f.project.id), name: 'Lane' }, f.deps, writeRequest, serializeTestWrite));
    const lane = f.publicId('sec', f.state.sections.at(-1)?.id);
    const parent = await f.task({ title: 'Parent' });
    const child = await f.task({ title: 'Child', parentId: parent.id });
    const grandchild = await f.task({ title: 'Grandchild', parentId: child.id });
    await f.expectOk(writeTask(f.ctx, 'update', child.id, { sectionId: lane }, f.deps, writeRequest, serializeTestWrite));
    const original = [child.uuid, grandchild.uuid].map((uuid) => ({ ...f.row(uuid) }));
    await f.expectOk(writeTask(f.ctx, 'update', parent.id, { projectId: away }, f.deps, writeRequest, serializeTestWrite));
    const [move, childMove, grandchildMove] = f.record();
    expect(f.row(child.uuid)?.ref).toMatch(/^AWAY-/);
    for (const cascaded of [childMove, grandchildMove]) {
      expect(await f.revert(cascaded)).toMatchObject({ ok: false, error: { details: { reason: 'revert_unsupported', revertEventId: move } } });
    }
    await f.expectOk(f.revert(move));
    expect(f.row(parent.uuid)).toMatchObject({ projectId: f.project.id, ref: 'INB-1' });
    for (const before of original) {
      expect(f.row(before.id ?? '')).toMatchObject({ projectId: f.project.id, parentId: before.parentId, ref: before.ref, rank: before.rank, sectionId: before.sectionId, statusId: before.statusId });
    }
    expect(f.row(child.uuid)?.sectionId).not.toBeNull();
    expect(f.writes.at(-1)?.audit.map((e) => e.action)).toEqual(['task.revert', 'task.update', 'task.update']);
    expect(f.writes.at(-1)?.audit.slice(1).every((e) => e.causeEventId === f.writes.at(-1)?.audit[0]?.id)).toBe(true);

    await f.expectOk(writeTask(f.ctx, 'update', parent.id, { projectId: away }, f.deps, writeRequest, serializeTestWrite));
    const [again] = f.record();
    await f.expectOk(writeTask(f.ctx, 'update', grandchild.id, { title: 'Edited after the move' }, f.deps, writeRequest, serializeTestWrite));
    f.record();
    await f.expectOk(f.revert(again));
    expect(f.row(child.uuid)).toMatchObject({ ref: original[0]?.ref, sectionId: original[0]?.sectionId });
    expect(f.row(grandchild.uuid)).toMatchObject({ projectId: f.project.id, sectionId: null });
    expect(f.row(grandchild.uuid)?.ref).not.toBe(original[1]?.ref);
    expect(f.row(grandchild.uuid)?.ref).toMatch(/^INB-/);
    await f.expectOk(writeTask(f.ctx, 'update', grandchild.id, { parentId: null }, f.deps, writeRequest, serializeTestWrite));
    await f.expectOk(trashTask(f.ctx, 'delete', grandchild.id, {}, f.deps, writeRequest, serializeTestWrite));

    await f.expectOk(writeTask(f.ctx, 'complete', child.id, {}, f.deps, writeRequest, serializeTestWrite));
    await f.expectOk(writeTask(f.ctx, 'complete', parent.id, {}, f.deps, writeRequest, serializeTestWrite));
    await f.expectOk(writeTask(f.ctx, 'reopen', parent.id, {}, f.deps, writeRequest, serializeTestWrite));
    const [reopen] = f.record();
    await f.expectOk(writeTask(f.ctx, 'reopen', child.id, {}, f.deps, writeRequest, serializeTestWrite));
    expect(await f.revert(reopen)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });

    const helper = '019b0000-0000-7000-8000-0000000bbbbb';
    f.state.actors.push({ id: helper, disabledAt: null });
    const assigned = await f.task({ title: 'Assigned', assigneeActorId: f.publicId('act', helper) });
    await f.expectOk(writeTask(f.ctx, 'update', assigned.id, { assigneeActorId: null }, f.deps, writeRequest, serializeTestWrite));
    const [unassign] = f.record();
    f.state.actors = f.state.actors.map((a) => a.id === helper ? { ...a, disabledAt: '2026-11-24T00:00:00.000Z' } : a);
    expect(await f.revert(unassign)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });

    const moved = await f.task({ title: 'Moved' });
    await f.expectOk(writeTask(f.ctx, 'update', moved.id, { projectId: away }, f.deps, writeRequest, serializeTestWrite));
    const [leave] = f.record();
    f.state.projects = f.state.projects.map((p) => p.id === f.project.id ? { ...p, archivedAt: '2026-11-24T00:00:00.000Z' } : p);
    expect(await f.revert(leave)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });

  it('names the recorded event in every task change response, so reverting it restores the ref and the completion time', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
    const away = f.publicId('prj', f.state.projects.at(-1)?.id);
    const task = await f.task({ title: 'Linked' });
    const eventOf = async (written: ReturnType<typeof writeTask>) => {
      const result = await written;
      if (!result.ok || 'dryRun' in result.value) throw new Error(JSON.stringify(result));
      const [recorded] = f.record();
      expect(JSON.parse(result.value.response.body)).toMatchObject({ data: { auditEventId: recorded } });
      return recorded;
    };
    const move = await eventOf(writeTask(f.ctx, 'update', task.id, { projectId: away }, f.deps, writeRequest, serializeTestWrite));
    expect(f.row(task.uuid)?.ref).toMatch(/^AWAY-/);
    await f.expectOk(f.revert(move));
    expect(f.row(task.uuid)).toMatchObject({ projectId: f.project.id, ref: 'INB-1' });

    await eventOf(writeTask(f.ctx, 'complete', task.id, {}, f.deps, writeRequest, serializeTestWrite));
    const completedAt = f.row(task.uuid)?.completedAt;
    expect(completedAt).toEqual(expect.any(String));
    const reopen = await eventOf(writeTask(f.ctx, 'reopen', task.id, {}, f.deps, writeRequest, serializeTestWrite));
    expect(f.row(task.uuid)?.completedAt).toBeNull();
    await f.expectOk(f.revert(reopen));
    expect(f.row(task.uuid)).toMatchObject({ statusCategory: 'completed', completedAt });

    const dry = await writeTask(f.ctx, 'update', task.id, { title: 'Dry' }, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
    expect(dry.ok && 'dryRun' in dry.value && 'auditEventId' in dry.value.result).toBe(false);
  });

  it('names the delete event in the trash response, and reverting it restores the task with its subtree', async () => {
    const f = setup();
    const parent = await f.task({ title: 'Parent' });
    const child = await f.task({ title: 'Child', parentId: parent.id });
    const deleted = await trashTask(f.ctx, 'delete', parent.id, {}, f.deps, writeRequest, serializeTestWrite);
    if (!deleted.ok || 'dryRun' in deleted.value) throw new Error(JSON.stringify(deleted));
    const [event] = f.record();
    expect(JSON.parse(deleted.value.response.body)).toMatchObject({ data: { auditEventId: event } });
    expect(f.row(child.uuid)?.deletedAt).not.toBeNull();
    await f.expectOk(f.revert(event));
    expect([f.row(parent.uuid), f.row(child.uuid)]).toEqual([
      expect.objectContaining({ deletedAt: null, ref: 'INB-1' }), expect.objectContaining({ deletedAt: null, ref: 'INB-2', parentId: parent.uuid }),
    ]);
    expect(f.writes.at(-1)?.audit[0]).toMatchObject({ action: 'task.revert', revertedEventId: decodePublicId('aud', event) });
  });

  it('refuses a token without sensitive:read to revert a move into a sensitive project back to a normal one', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'VLT', name: 'Vault' }, f.deps, writeRequest, serializeTestWrite));
    const vault = f.state.projects.at(-1);
    if (!vault) throw new Error('Missing project');
    vault.sensitivity = 'sensitive';
    const parent = await f.task({ title: 'Parent' });
    const child = await f.task({ title: 'Child', parentId: parent.id });
    const token = (scopes: string[]): Ctx => ({ ...f.ctx, identity: { ...f.ctx.identity, scopes, projectAccess: { mode: 'all_including_future' } } });
    await f.expectOk(writeTask(token(['tasks:update']), 'update', parent.id, { projectId: f.publicId('prj', vault.id) }, f.deps, writeRequest, serializeTestWrite));
    const [move] = f.record();
    await f.expectOk(writeTask(f.ctx, 'update', child.id, { description: 'Vault body' }, f.deps, writeRequest, serializeTestWrite));
    const before = structuredClone(f.state);
    expect(await f.revert(move, token(['tasks:update']))).toMatchObject({ ok: false, error: { code: 'insufficient_scope', details: { required: 'sensitive:read' } } });
    expect(f.state).toEqual(before);
    await f.expectOk(f.revert(move, token(['tasks:update', 'sensitive:read'])));
    expect([f.row(parent.uuid)?.projectId, f.row(child.uuid)?.projectId]).toEqual([f.project.id, f.project.id]);
  });

  it('gives a subtask a ref under the current project key when a move is reverted after the key was reused', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'OLD', name: 'Old' }, f.deps, writeRequest, serializeTestWrite));
    const home = f.publicId('prj', f.state.projects.at(-1)?.id);
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
    const away = f.publicId('prj', f.state.projects.at(-1)?.id);
    const parent = await f.task({ title: 'Parent', projectId: home });
    const child = await f.task({ title: 'Child', parentId: parent.id, projectId: home });
    expect(f.row(child.uuid)?.ref).toBe('OLD-2');
    await f.expectOk(writeTask(f.ctx, 'update', parent.id, { projectId: away }, f.deps, writeRequest, serializeTestWrite));
    const [move] = f.record();
    await f.expectOk(writeProject(f.ctx, 'update', home, { key: 'NEW' }, f.deps, writeRequest, serializeTestWrite));
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'OLD', name: 'Reused' }, f.deps, writeRequest, serializeTestWrite));
    f.record();
    await f.expectOk(f.revert(move));
    expect(f.row(parent.uuid)?.ref).toMatch(/^NEW-/);
    expect(f.row(child.uuid)?.ref).toMatch(/^NEW-/);
  });

  it('clears the completion time of a subtask reopened by reverting a move that completed it', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'AWAY', name: 'Away' }, f.deps, writeRequest, serializeTestWrite));
    const awayId = f.state.projects.at(-1)?.id;
    const away = f.publicId('prj', awayId);
    const done = f.publicId('sts', f.state.statuses.find((s) => s.projectId === awayId && s.category === 'completed')?.id);
    const parent = await f.task({ title: 'Parent' });
    const child = await f.task({ title: 'Child', parentId: parent.id });
    for (const [cascade, field] of [['complete', 'completedAt'], ['cancel', 'cancelledAt']] as const) {
      await f.expectOk(writeTask(f.ctx, 'update', parent.id, { projectId: away, statusId: done, cascade }, f.deps, writeRequest, serializeTestWrite));
      const [move] = f.record();
      expect(f.row(child.uuid)?.[field]).toEqual(expect.any(String));
      await f.expectOk(f.revert(move));
      expect(f.row(child.uuid)).toMatchObject({ projectId: f.project.id, statusCategory: 'unstarted', completedAt: null, cancelledAt: null });
    }
  });

  it('guards a status revert the way the planner guards completion, not every terminal move', async () => {
    const f = setup();
    const parent = await f.task({ title: 'Parent' });
    const child = await f.task({ title: 'Child', parentId: parent.id });
    await f.expectOk(writeTask(f.ctx, 'complete', child.id, {}, f.deps, writeRequest, serializeTestWrite));
    await f.expectOk(writeTask(f.ctx, 'complete', parent.id, {}, f.deps, writeRequest, serializeTestWrite));
    await f.expectOk(bulkTasks(f.ctx, { ops: [
      { clientItemId: 'reopen', op: 'reopen', id: parent.id },
      { clientItemId: 'cancel', op: 'cancel', id: parent.id },
    ] }, f.deps, writeRequest, serializeTestWrite));
    const [cancelled] = f.record();
    expect(f.row(parent.uuid)?.statusCategory).toBe('cancelled');
    const version = f.row(parent.uuid)?.version;
    await f.task({ title: 'Late', parentId: parent.id });
    expect(f.row(parent.uuid)?.version).toBe(version);
    expect(await f.revert(cancelled)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    expect(f.row(parent.uuid)?.statusCategory).toBe('cancelled');

    const other = await f.task({ title: 'Other' });
    await f.task({ title: 'Open child', parentId: other.id });
    await f.expectOk(writeTask(f.ctx, 'cancel', other.id, {}, f.deps, writeRequest, serializeTestWrite));
    await f.expectOk(writeTask(f.ctx, 'reopen', other.id, {}, f.deps, writeRequest, serializeTestWrite));
    const [reopen] = f.record();
    await f.expectOk(f.revert(reopen));
    expect(f.row(other.uuid)?.statusCategory).toBe('cancelled');
  });

  it('refuses a task field revert whose old references are gone', async () => {
    const f = setup();
    await f.expectOk(writeLabel(f.ctx, 'create', null, { name: 'Gone' }, f.deps, writeRequest, serializeTestWrite));
    const label = f.state.labels.at(-1);
    const task = await f.task({ labelIds: [f.publicId('lbl', label?.id)] });
    await f.expectOk(writeTask(f.ctx, 'update', task.id, { labelIds: [], title: 'Edited' }, f.deps, writeRequest, serializeTestWrite));
    const [edit] = f.record();
    f.state.labels = f.state.labels.map((l) => ({ ...l, deletedAt: '2026-11-24T00:00:00.000Z' }));
    expect(await f.revert(edit)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });

  it('reverts project key changes with their task refs and project lifecycle events', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'OLD', name: 'Old' }, f.deps, writeRequest, serializeTestWrite));
    const project = f.state.projects.at(-1);
    if (!project) throw new Error('Missing project');
    const [created] = f.record();
    const projectId = f.publicId('prj', project.id);
    const task = await f.task({ projectId });
    await f.expectOk(writeProject(f.ctx, 'update', projectId, { key: 'NEW' }, f.deps, writeRequest, serializeTestWrite));
    const [rename] = f.record();
    await f.expectOk(f.revert(rename));
    expect(f.state.projects.find((p) => p.id === project.id)?.key).toBe('OLD');
    expect(f.row(task.uuid)?.ref).toBe('OLD-1');
    expect(await f.revert(created)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.expectOk(writeProject(f.ctx, 'delete', projectId, {}, f.deps, writeRequest, serializeTestWrite));
    const [deletion] = f.record();
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    expect(await revertAudit(f.ctx, deletion ?? '', {}, f.deps, { ...writeRequest, sessionId: null }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await f.expectOk(f.revert(deletion));
    expect(f.state.projects.find((p) => p.id === project.id)?.deletedAt).toBeNull();
    const inbox = f.state.projects.find((p) => p.isInbox);
    if (!inbox) throw new Error('Missing Inbox');
    const inboxCreate = f.plant({ entityType: 'project', entityId: f.publicId('prj', inbox.id), action: 'project.create', changes: [{ field: 'version', before: null, after: inbox.version }] });
    expect(await f.revert(inboxCreate)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });

  it('refuses to trash a project with live subprojects and to revert sensitivity without a session', async () => {
    const f = setup();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'TOP', name: 'Parent' }, f.deps, writeRequest, serializeTestWrite));
    const parent = f.state.projects.at(-1);
    if (!parent) throw new Error('Missing project');
    const [parentCreate] = f.record();
    await f.expectOk(writeProject(f.ctx, 'create', null, { key: 'SUB', name: 'Child', parentId: f.publicId('prj', parent.id) }, f.deps, writeRequest, serializeTestWrite));
    const writes = f.writes.length;
    expect(await f.revert(parentCreate)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_revert' } } });
    expect(f.writes).toHaveLength(writes);
    expect(f.state.projects.find((p) => p.id === parent.id)?.deletedAt).toBeNull();
    await f.expectOk(writeProject(f.ctx, 'update', f.publicId('prj', parent.id), { sensitivity: 'sensitive' }, f.deps, writeRequest, serializeTestWrite));
    const [sensitivity] = f.record();
    expect(await revertAudit(f.ctx, sensitivity ?? '', {}, f.deps, { ...writeRequest, sessionId: null }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await f.expectOk(f.revert(sensitivity));
    expect(f.state.projects.find((p) => p.id === parent.id)?.sensitivity).toBe('normal');
  });

  it('reverts label creation with its task links and refuses a taken name', async () => {
    const f = setup();
    await f.expectOk(writeLabel(f.ctx, 'create', null, { name: 'Tag' }, f.deps, writeRequest, serializeTestWrite));
    const label = f.state.labels.at(-1);
    if (!label) throw new Error('Missing label');
    const [created] = f.record();
    const task = await f.task({ labelIds: [f.publicId('lbl', label.id)] });
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agent = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, kind: 'agent' as const } } };
    expect(await f.revert(created, agent)).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
    await f.expectOk(f.revert(created));
    expect(f.row(task.uuid)?.labelIds).toEqual([]);
    expect(f.state.labels.find((l) => l.id === label.id)?.deletedAt).not.toBeNull();
    const [deletion] = f.record();
    await f.expectOk(writeLabel(f.ctx, 'create', null, { name: 'tag' }, f.deps, writeRequest, serializeTestWrite));
    expect(await f.revert(deletion)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.expectOk(writeLabel(f.ctx, 'update', f.publicId('lbl', f.state.labels.at(-1)?.id), { name: 'Other' }, f.deps, writeRequest, serializeTestWrite));
    const [rename] = f.record();
    await f.expectOk(f.revert(rename));
    expect(f.state.labels.at(-1)?.name).toBe('tag');
  });

  it('reinserts deleted statuses and sections and deletes unused created ones', async () => {
    const f = setup();
    const projectId = f.publicId('prj', f.project.id);
    await f.expectOk(writeStatus(f.ctx, 'create', null, { projectId, name: 'QA', category: 'started' }, f.deps, writeRequest, serializeTestWrite));
    const status = f.state.statuses.at(-1);
    if (!status) throw new Error('Missing status');
    const [statusCreate] = f.record();
    await f.expectOk(writeStatus(f.ctx, 'delete', f.publicId('sts', status.id), {}, f.deps, writeRequest, serializeTestWrite));
    const [statusDelete] = f.record();
    expect(await f.revert(statusCreate)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.expectOk(f.revert(statusDelete));
    const [statusRevert] = f.record();
    expect(f.state.statuses.find((s) => s.id === status.id)).toMatchObject({ name: 'QA', createdAt: status.createdAt, version: 3 });
    expect(await f.revert(statusDelete)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    await f.task({ statusId: f.publicId('sts', status.id) });
    expect(await f.revert(statusRevert)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });

    await f.expectOk(writeSection(f.ctx, 'create', null, { projectId, name: 'Lane' }, f.deps, writeRequest, serializeTestWrite));
    const section = f.state.sections.at(-1);
    if (!section) throw new Error('Missing section');
    const [sectionCreate] = f.record();
    await f.expectOk(f.revert(sectionCreate));
    expect(f.state.sections.some((s) => s.id === section.id)).toBe(false);
    const [sectionRevert] = f.record();
    await f.expectOk(f.revert(sectionRevert));
    expect(f.state.sections.find((s) => s.id === section.id)).toMatchObject({ name: 'Lane' });
    const defaultStatus = f.state.statuses.find((s) => s.isDefault && s.projectId === f.project.id);
    const todo = f.state.statuses.find((s) => s.name === 'In progress' && s.projectId === f.project.id);
    if (!defaultStatus || !todo) throw new Error('Missing statuses');
    await f.expectOk(writeStatus(f.ctx, 'update', f.publicId('sts', todo.id), { isDefault: true }, f.deps, writeRequest, serializeTestWrite));
    const [promote] = f.record();
    expect(await f.revert(promote)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
  });

  it('refuses an old hard-delete revert once a later event touched the row and an agent status-create revert', async () => {
    const f = setup();
    const projectId = f.publicId('prj', f.project.id);
    await f.expectOk(writeSection(f.ctx, 'create', null, { projectId, name: 'First' }, f.deps, writeRequest, serializeTestWrite));
    const section = f.state.sections.at(-1);
    if (!section) throw new Error('Missing section');
    f.record();
    await f.expectOk(writeSection(f.ctx, 'delete', f.publicId('sec', section.id), {}, f.deps, writeRequest, serializeTestWrite));
    const [firstDelete] = f.record();
    await f.expectOk(f.revert(firstDelete));
    f.record();
    await f.expectOk(writeSection(f.ctx, 'update', f.publicId('sec', section.id), { name: 'Renamed' }, f.deps, writeRequest, serializeTestWrite));
    f.record();
    await f.expectOk(writeSection(f.ctx, 'delete', f.publicId('sec', section.id), {}, f.deps, writeRequest, serializeTestWrite));
    f.record();
    expect(await f.revert(firstDelete)).toMatchObject({ ok: false, error: { details: { reason: 'stale_revert' } } });
    expect(f.state.sections.some((s) => s.id === section.id)).toBe(false);

    await f.expectOk(writeStatus(f.ctx, 'create', null, { projectId, name: 'Agent made', category: 'started' }, f.deps, writeRequest, serializeTestWrite));
    const [statusCreate] = f.record();
    const actor = f.ctx.identity.actor;
    if (!actor) throw new Error('Missing actor');
    const agent = { ...f.ctx, identity: { ...f.ctx.identity, actor: { ...actor, kind: 'agent' as const } } };
    expect(await f.revert(statusCreate, agent)).toMatchObject({ ok: false, error: { code: 'proposal_required' } });
  });
});
