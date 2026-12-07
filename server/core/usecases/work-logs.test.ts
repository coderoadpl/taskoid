import { describe, expect, it } from 'vitest';
import { appError, encodePublicId, err, ok, type Identity, type WorkLog, type WorkLogEvent, type WorkLogTaskLink } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import type { WorkLogRepository } from '../work-log-port.js';
import type { PlannedWrite, WriteRequest } from '../write.js';
import { addWorkLogEvent, getWorkLog, linkWorkLogTask, listWorkLogs, routeWorkLog, updateWorkLog, upsertWorkLog } from './work-logs.js';

const TENANT = 'workspace';
const PROJECT = '019b0000-0000-7000-8000-0000000000a1';
const HIDDEN = '019b0000-0000-7000-8000-0000000000a2';
const TASK = '019b0000-0000-7000-8000-0000000000b1';
const HIDDEN_TASK = '019b0000-0000-7000-8000-0000000000b2';
const ACTOR = '019b0000-0000-7000-8000-0000000000c1';

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
  tenantId: TENANT, tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null,
  actor: { id: ACTOR, tenantId: TENANT, kind: 'agent', displayName: 'Codex', userId: null, agentKind: 'codex', hostLabel: 'mbp', color: 'blue', disabledAt: null },
};
const owner: Ctx = { tenantCreationMode: 'closed', identity };
const listed: Ctx = { tenantCreationMode: 'closed', identity: { ...identity, projectAccess: { mode: 'listed', projectIds: [PROJECT] }, scopes: ['worklogs:read', 'worklogs:write', 'tasks:read'] } };

const fixture = () => {
  const logs: WorkLog[] = [];
  const events: WorkLogEvent[] = [];
  const links: (WorkLogTaskLink & { workLogId: string })[] = [];
  const writes: PlannedWrite<WorkLog>[] = [];
  const receipts = new Map<string, string>();
  let counter = 0;
  let clock = '2026-12-07T10:00:00.000Z';
  const remember = (request: WriteRequest, body: string) => { if (request.idempotencyKey) receipts.set(request.idempotencyKey, body); };
  const taskProjects = new Map([[TASK, PROJECT], [HIDDEN_TASK, HIDDEN]]);
  const workLogs: WorkLogRepository = {
    list: async (_tenant, page, visible) => {
      const items = logs.filter((log) => (visible === null || log.projectId === null || visible.includes(log.projectId))
        && (page.projectId === undefined || log.projectId === page.projectId) && (page.state === undefined || log.state === page.state)
        && (page.unrouted === undefined || (log.projectId === null) === page.unrouted)
        && (page.taskId === undefined || links.some((link) => link.workLogId === log.id && link.taskId === page.taskId)));
      return { items: items.slice(0, page.limit), next: items.length > page.limit ? { createdAt: items[page.limit - 1]?.startedAt ?? '', id: items[page.limit - 1]?.id ?? '' } : null };
    },
    find: async (_tenant, id) => logs.find((log) => log.id === id) ?? null,
    findBySession: async (_tenant, key) => logs.find((log) => log.agentKind === key.agentKind && log.nativeSessionId === key.nativeSessionId) ?? null,
    tasks: async (_tenant, id) => links.filter((link) => link.workLogId === id).map((link) => ({ taskId: link.taskId, relation: link.relation, projectId: taskProjects.get(link.taskId) ?? '' })),
    events: async (_tenant, id) => events.filter((event) => event.workLogId === id),
    findEvent: async (_tenant, id, source) => events.find((event) => event.workLogId === id && event.sourceEventId === source) ?? null,
    liveProject: async (_tenant, id) => id === PROJECT || id === HIDDEN,
    liveTask: async (_tenant, id) => { const projectId = taskProjects.get(id); return projectId ? { projectId } : null; },
    replay: async (_tenant, request) => {
      const body = request.idempotencyKey ? receipts.get(request.idempotencyKey) : undefined;
      return ok(body === undefined ? null : { response: { status: 200, headers: {}, body }, replayed: true });
    },
    write: async (plan, write) => {
      const row = plan.rows[0];
      if (!row) return err(appError('conflict', 'empty'));
      const index = logs.findIndex((log) => log.id === row.id);
      if ((index === -1 ? null : logs[index]?.version) !== write.expectedVersion) return err(appError('conflict', 'stale', { reason: 'workspace_changed' }));
      if (index === -1) logs.push(row); else logs[index] = row;
      if (write.event) events.push(write.event);
      if (write.link) {
        const link = write.link;
        const current = links.find((entry) => entry.workLogId === row.id && entry.taskId === link.taskId);
        if (current) current.relation = link.relation; else links.push({ ...link, workLogId: row.id });
      }
      writes.push(plan);
      remember(plan.request, plan.response.body);
      return ok({ response: plan.response, replayed: false });
    },
    recordReceipt: async (_tenant, _log, request, response) => { remember(request, response.body); return ok({ response, replayed: false }); },
  };
  const deps = {
    workLogs,
    ids: { nextId: () => `019b0000-0000-7000-8000-${String(++counter).padStart(12, '0')}` },
    clock: { nowIso: () => clock, now: () => new Date(clock) },
  };
  return { deps, logs, events, links, writes, tick: (at: string) => { clock = at; } };
};

const upsert = (f: ReturnType<typeof fixture>, body: object, ctx = owner, request: WriteRequest = writeRequest) =>
  upsertWorkLog(ctx, 'codex', 'session-1', body, f.deps, request, serializeTestWrite);
const wire = (id: string | undefined) => encodePublicId('wl', id ?? '') ?? '';

describe('work log upsert', () => {
  it('creates one row for repeated upserts of the same session and audits the create', async () => {
    const f = fixture();
    expect(await upsert(f, { host: 'mbp', title: 'Ship it', localSequence: 1 })).toMatchObject({ ok: true });
    expect(await upsert(f, { host: 'mbp', title: 'Ship it', localSequence: 1 })).toMatchObject({ ok: true });
    expect(f.logs).toHaveLength(1);
    expect(f.logs[0]).toMatchObject({ title: 'Ship it', version: 1, actorId: ACTOR, state: 'active', localSequence: 1 });
    expect(f.writes).toHaveLength(1);
    expect(f.writes[0]?.audit[0]).toMatchObject({ entityType: 'work_log', entityId: wire(f.logs[0]?.id), action: 'work_log.create' });
  });

  it('rejects a stale local sequence and keeps the highest one', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', localSequence: 5 });
    expect(await upsert(f, { host: 'mbp', title: 'Late', localSequence: 4 })).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_local_sequence' } } });
    f.tick('2026-12-07T10:05:00.000Z');
    expect(await upsert(f, { host: 'mbp', title: 'Newer', localSequence: 6 })).toMatchObject({ ok: true });
    expect(f.logs[0]).toMatchObject({ title: 'Newer', localSequence: 6, version: 2, lastActivityAt: '2026-12-07T10:05:00.000Z' });
  });

  it('strips URL credentials, routes on create and refuses unreadable projects', async () => {
    const f = fixture();
    expect(await upsert(f, { host: 'mbp', projectId: encodePublicId('prj', HIDDEN) }, listed)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await upsert(f, { host: 'mbp', projectId: encodePublicId('prj', PROJECT), repositoryUrl: 'https://user:secret@github.com/o/r' }, listed)).toMatchObject({ ok: true });
    expect(f.logs[0]).toMatchObject({ projectId: PROJECT, repositoryUrl: 'https://github.com/o/r' });
  });

  it('previews without writing and refuses tokens without the write scope', async () => {
    const f = fixture();
    expect(await upsert(f, { host: 'mbp' }, owner, { ...writeRequest, dryRun: true })).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.logs).toEqual([]);
    const reader: Ctx = { ...owner, identity: { ...identity, scopes: ['worklogs:read'] } };
    expect(await upsert(f, { host: 'mbp' }, reader)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await upsert(f, { host: 'mbp' }, { ...owner, identity: { ...identity, actor: null } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('replays an idempotent request without a second write', async () => {
    const f = fixture();
    const request = { ...writeRequest, idempotencyKey: 'upsert-1' };
    await upsert(f, { host: 'mbp', title: 'One' }, owner, request);
    expect(await upsert(f, { host: 'mbp', title: 'Two' }, owner, request)).toMatchObject({ ok: true, value: { replayed: true } });
    expect(f.logs[0]?.title).toBe('One');
  });
});

describe('work log updates', () => {
  it('honours If-Match and bumps the version on change', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    expect(await updateWorkLog(owner, id, { title: 'x' }, f.deps, { ...writeRequest, ifMatch: '"7"' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await updateWorkLog(owner, id, { title: 'x' }, f.deps, { ...writeRequest, ifMatch: 'nope' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await updateWorkLog(owner, id, { state: 'ended', endedAt: '2026-12-07T11:00:00+01:00' }, f.deps, { ...writeRequest, ifMatch: '"1"' }, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.logs[0]).toMatchObject({ state: 'ended', endedAt: '2026-12-07T10:00:00.000Z', version: 2 });
    expect(await updateWorkLog(owner, id, { parentWorkLogId: id }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('dedupes events by source id and moves last activity forward', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    const event = { sourceEventId: 'e-1', eventName: 'turn.end', occurredAt: '2026-12-07T10:30:00Z', summary: 'Done' };
    expect(await addWorkLogEvent(owner, id, event, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await addWorkLogEvent(owner, id, event, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.events).toHaveLength(1);
    expect(f.logs[0]).toMatchObject({ summary: 'Done', lastActivityAt: '2026-12-07T10:30:00.000Z', version: 2 });
    expect(f.writes.at(-1)?.audit[0]?.changes).toContainEqual({ field: 'event', before: null, after: { sourceEventId: 'e-1', eventName: 'turn.end' } });
  });

  it('links readable tasks idempotently and hides unreadable ones', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' }, listed);
    const id = wire(f.logs[0]?.id);
    const task = encodePublicId('tsk', TASK) ?? '';
    expect(await linkWorkLogTask(listed, id, task, {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await linkWorkLogTask(listed, id, task, { relation: 'primary' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.writes).toHaveLength(2);
    expect(await linkWorkLogTask(listed, id, task, { relation: 'review' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.links).toEqual([{ workLogId: f.logs[0]?.id, taskId: TASK, relation: 'review' }]);
    expect(await linkWorkLogTask(listed, id, encodePublicId('tsk', HIDDEN_TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('routes and unroutes an audited log', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    expect(await routeWorkLog(owner, id, { projectId: encodePublicId('prj', PROJECT) }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.logs[0]?.projectId).toBe(PROJECT);
    expect(f.writes.at(-1)?.audit[0]).toMatchObject({ action: 'work_log.route', changes: [{ field: 'projectId', before: null, after: encodePublicId('prj', PROJECT) }] });
    expect(await routeWorkLog(owner, id, { projectId: null }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.logs[0]?.projectId).toBeNull();
  });
});

describe('work log reads', () => {
  it('lists only visible logs and returns an empty page for hidden filters', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', projectId: encodePublicId('prj', HIDDEN) });
    await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp' }, f.deps, writeRequest, serializeTestWrite);
    expect(await listWorkLogs(listed, {}, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'session-2' }] } });
    expect(await listWorkLogs(listed, { projectId: encodePublicId('prj', HIDDEN) }, f.deps)).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    expect(await listWorkLogs(owner, { unrouted: 'false' }, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'session-1' }] } });
    expect(await listWorkLogs(owner, { limit: '1' }, f.deps)).toMatchObject({ ok: true, value: { nextCursor: expect.any(String) } });
    expect(await listWorkLogs({ ...owner, identity: { ...identity, scopes: ['tasks:read'] } }, {}, f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('returns a log with readable links and its events, hiding logs in unlisted projects', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    await linkWorkLogTask(owner, id, encodePublicId('tsk', TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite);
    await linkWorkLogTask(owner, id, encodePublicId('tsk', HIDDEN_TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite);
    await addWorkLogEvent(owner, id, { sourceEventId: 'e-1', eventName: 'turn.end' }, f.deps, writeRequest, serializeTestWrite);
    expect(await getWorkLog(listed, id, f.deps)).toMatchObject({ ok: true, value: { id, tasks: [{ taskId: encodePublicId('tsk', TASK) }], events: [{ sourceEventId: 'e-1' }] } });
    await routeWorkLog(owner, id, { projectId: encodePublicId('prj', HIDDEN) }, f.deps, writeRequest, serializeTestWrite);
    expect(await getWorkLog(listed, id, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await getWorkLog(owner, 'wl_bad', f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});
