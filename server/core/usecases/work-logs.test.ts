import { describe, expect, it } from 'vitest';
import { appError, encodePublicId, err, ok, WORK_LOG_LIVE_STATES, type AppError, type Identity, type T3HostMapping, type WorkLog, type WorkLogEvent, type WorkLogTaskLink } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import { serializeTestWrite, writeRequest } from '../testing/write.js';
import type { WorkLogRepository, WorkLogWrite } from '../work-log-port.js';
import type { PlannedWrite, WriteRequest } from '../write.js';
import { deleteT3HostMapping, listT3HostMappings, putT3HostMapping } from './t3-host-mappings.js';
import { addWorkLogEvent, getWorkLog, linkWorkLogTask, linkWorkLogThread, listWorkLogs, routeWorkLog, updateWorkLog, upsertWorkLog } from './work-logs.js';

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
const human: Ctx = { tenantCreationMode: 'closed', identity: { ...identity, actor: {
  id: ACTOR, tenantId: TENANT, kind: 'human', displayName: 'Owner', userId: 'owner', agentKind: null, hostLabel: null, color: 'blue', disabledAt: null,
} } };
const withScopes = (ctx: Ctx, scopes: string[]): Ctx => ({ ...ctx, identity: { ...ctx.identity, scopes } });
const prj = (id: string) => encodePublicId('prj', id) ?? '';

const fixture = () => {
  const logs: WorkLog[] = [];
  const events: WorkLogEvent[] = [];
  const links: (WorkLogTaskLink & { workLogId: string })[] = [];
  const writes: PlannedWrite<WorkLog>[] = [];
  const mappings = new Map<string, T3HostMapping>();
  const tombstones = new Map<string, T3HostMapping>();
  const mappingWrites: PlannedWrite<T3HostMapping>[] = [];
  const receipts = new Map<string, string>();
  const blockedReceipts = new Map<string, AppError>();
  let counter = 0;
  let catalogVersionReads = 0;
  let clock = '2026-12-07T10:00:00.000Z';
  const remember = (request: WriteRequest, body: string) => { if (request.idempotencyKey) receipts.set(request.idempotencyKey, body); };
  const taskProjects = new Map([[TASK, PROJECT], [HIDDEN_TASK, HIDDEN]]);
  const taskEpics = new Map<string, string>();
  const sensitiveProjects = new Set<string>();
  const guards: WorkLogWrite[] = [];
  const taintedLogs = new Set<string>();
  const races: (() => void)[] = [];
  const taskSensitive = (taskId: string) => sensitiveProjects.has(taskProjects.get(taskId) ?? '');
  const stored = (log: WorkLog) => {
    const sensitive = log.projectId !== null && sensitiveProjects.has(log.projectId);
    const linkedSensitive = links.some((link) => link.workLogId === log.id && taskSensitive(link.taskId));
    return { log, sensitive, readSensitive: sensitive || taintedLogs.has(log.id) || linkedSensitive };
  };
  const staleGuard = (id: string, write: WorkLogWrite) => {
    races.shift()?.();
    const current = logs.find((log) => log.id === id);
    if (write.expectedReadSensitive === false && current && stored(current).readSensitive) return true;
    return write.link !== undefined && (taskSensitive(write.link.taskId) ? 'sensitive' : 'normal') !== write.link.expectedSensitivity;
  };
  const raced = () => err(appError('conflict', 'stale', { reason: 'workspace_changed' }));
  const live = (log: WorkLog) => WORK_LOG_LIVE_STATES.some((state) => state === log.state);
  const stateMatches = (log: WorkLog, state: string | undefined, stalledBefore: string) => {
    if (state === undefined) return true;
    const stalled = live(log) && log.lastActivityAt <= stalledBefore;
    return state === 'stalled' ? stalled : log.state === state && !stalled;
  };
  const workLogs: WorkLogRepository = {
    list: async (tenantId, page, visible) => {
      const items = logs.filter((log) => log.tenantId === tenantId && (visible === null || (log.projectId !== null && visible.includes(log.projectId)))
        && (page.projectId === undefined || log.projectId === page.projectId) && stateMatches(log, page.state, page.stalledBefore)
        && (page.unrouted === undefined || (log.projectId === null) === page.unrouted)
        && (page.taskId === undefined || links.some((link) => link.workLogId === log.id && link.taskId === page.taskId))
        && (page.epicId === undefined || links.some((link) => link.workLogId === log.id && taskEpics.get(link.taskId) === page.epicId
          && (visible === null || visible.includes(taskProjects.get(link.taskId) ?? '')))));
      return { items: items.slice(0, page.limit).map(stored), next: items.length > page.limit ? { createdAt: items[page.limit - 1]?.startedAt ?? '', id: items[page.limit - 1]?.id ?? '' } : null };
    },
    find: async (_tenant, id) => { const log = logs.find((row) => row.id === id); return log ? stored(log) : null; },
    findBySession: async (_tenant, key) => {
      const log = logs.find((row) => row.agentKind === key.agentKind && row.nativeSessionId === key.nativeSessionId);
      return log ? stored(log) : null;
    },
    tasks: async (_tenant, id) => links.filter((link) => link.workLogId === id).map((link) => ({ taskId: link.taskId, relation: link.relation, projectId: taskProjects.get(link.taskId) ?? '' })),
    events: async (_tenant, id) => events.filter((event) => event.workLogId === id),
    latestEventReceivedAt: async (_tenant, id) => events.filter((event) => event.workLogId === id)
      .reduce<string | null>((latest, event) => (latest === null || event.receivedAt > latest ? event.receivedAt : latest), null),
    findEvent: async (_tenant, id, source) => events.find((event) => event.workLogId === id && event.sourceEventId === source) ?? null,
    liveProject: async (_tenant, id) => (id === PROJECT || id === HIDDEN ? { sensitive: sensitiveProjects.has(id) } : null),
    liveTask: async (_tenant, id) => { const projectId = taskProjects.get(id); return projectId ? { projectId, sensitive: sensitiveProjects.has(projectId) } : null; },
    projectSensitivity: async (_tenant, id) => (id === PROJECT || id === HIDDEN ? (sensitiveProjects.has(id) ? 'sensitive' : 'normal') : null),
    eventData: async (_tenant, id) => events.filter((event) => event.workLogId === id).map((event) => event.data),
    catalogVersion: async () => { catalogVersionReads += 1; return 0; },
    replay: async (_tenant, request) => {
      const blocked = request.idempotencyKey ? blockedReceipts.get(request.idempotencyKey) : undefined;
      if (blocked) return err(blocked);
      const body = request.idempotencyKey ? receipts.get(request.idempotencyKey) : undefined;
      return ok(body === undefined ? null : { response: { status: 200, headers: {}, body }, replayed: true });
    },
    write: async (plan, write) => {
      const row = plan.rows[0];
      if (!row) return err(appError('conflict', 'empty'));
      const index = logs.findIndex((log) => log.id === row.id);
      if ((index === -1 ? null : logs[index]?.version) !== write.expectedVersion || staleGuard(row.id, write)) return raced();
      if (index === -1) logs.push(row); else logs[index] = row;
      if (write.event) events.push(write.event);
      if (write.link) {
        const link = write.link;
        const current = links.find((entry) => entry.workLogId === row.id && entry.taskId === link.taskId);
        if (current) current.relation = link.relation; else links.push({ taskId: link.taskId, relation: link.relation, workLogId: row.id });
      }
      writes.push(plan);
      guards.push(write);
      remember(plan.request, plan.response.body);
      return ok({ response: plan.response, replayed: false });
    },
    recordReceipt: async (_tenant, log, write, request, response) => {
      if (staleGuard(log.id, write)) return raced();
      guards.push(write);
      remember(request, response.body);
      return ok({ response, replayed: false });
    },
    t3HostMappings: async () => [...mappings.values()].sort((a, b) => a.host.localeCompare(b.host)),
    findT3HostMapping: async (_tenant, host) => {
      const active = mappings.get(host);
      if (active) return { mapping: active, deleted: false };
      const tombstone = tombstones.get(host);
      return tombstone ? { mapping: tombstone, deleted: true } : null;
    },
    writeT3HostMapping: async (plan, write) => {
      const seen = write.op === 'insert' ? (mappings.get(write.host) ?? tombstones.get(write.host))?.version ?? null
        : (write.op === 'revive' ? tombstones : mappings).get(write.host)?.version ?? null;
      if (seen !== write.expectedVersion) return err(appError('conflict', 'stale', { reason: 'workspace_changed' }));
      const row = plan.rows[0];
      if (write.op === 'delete') {
        const active = mappings.get(write.host);
        mappings.delete(write.host);
        if (active) tombstones.set(write.host, { ...active, version: active.version + 1, updatedAt: write.deletedAt });
      }
      if ((write.op === 'insert' || write.op === 'update' || write.op === 'revive') && row) {
        tombstones.delete(write.host);
        mappings.set(write.host, row);
      }
      mappingWrites.push(plan);
      remember(plan.request, plan.response.body);
      return ok({ response: plan.response, replayed: false });
    },
  };
  const deps = {
    workLogs,
    ids: { nextId: () => `019b0000-0000-7000-8000-${String(++counter).padStart(12, '0')}` },
    clock: { nowIso: () => clock, now: () => new Date(clock) },
  };
  return { deps, logs, events, links, taskEpics, writes, mappings, tombstones, mappingWrites, guards, sensitiveProjects, taintedLogs, receipts, blockedReceipts, races, catalogReads: () => catalogVersionReads, tick: (at: string) => { clock = at; } };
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

  it('answers a recorded event as a duplicate when its receipt expired, and keeps the receipt error otherwise', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    const event = { sourceEventId: 'e-1', eventName: 'turn.end', occurredAt: '2026-12-07T10:30:00Z' };
    const expired = { ...writeRequest, idempotencyKey: 'event-expired' };
    f.blockedReceipts.set('event-expired', appError('conflict', 'retained', { reason: 'idempotency_receipt_retained' }));
    expect(await addWorkLogEvent(owner, id, event, f.deps, expired, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'idempotency_receipt_retained' } } });
    expect(await addWorkLogEvent(owner, id, event, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    const result = await addWorkLogEvent(owner, id, event, f.deps, expired, serializeTestWrite);
    expect(result).toMatchObject({ ok: true, value: { replayed: true } });
    expect(result.ok && 'response' in result.value && JSON.parse(result.value.response.body)).toMatchObject({ data: { duplicate: true, event: { sourceEventId: 'e-1' } } });
    expect(f.events).toHaveLength(1);
    f.blockedReceipts.set('event-other', appError('idempotency_in_progress', 'busy'));
    expect(await addWorkLogEvent(owner, id, { ...event, sourceEventId: 'e-1' }, f.deps, { ...writeRequest, idempotencyKey: 'event-other' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'idempotency_in_progress' } });
  });

  it('keeps idempotency_key_reused for a mutated payload under a recorded event key', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    const event = { sourceEventId: 'e-1', eventName: 'turn.end', occurredAt: '2026-12-07T10:30:00Z', summary: 'Done', data: { step: 1 } };
    const request = { ...writeRequest, idempotencyKey: 'event-mutated' };
    expect(await addWorkLogEvent(owner, id, event, f.deps, request, serializeTestWrite)).toMatchObject({ ok: true });
    f.blockedReceipts.set('event-mutated', appError('idempotency_key_reused', 'reused'));
    for (const mutated of [{ ...event, summary: 'Changed' }, { ...event, data: { step: 2 } }]) {
      expect(await addWorkLogEvent(owner, id, mutated, f.deps, { ...request, requestHash: 'mutated' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'idempotency_key_reused' } });
    }
    expect(f.events).toHaveLength(1);
    expect(f.logs[0]).toMatchObject({ summary: 'Done' });
  });

  it('links readable tasks idempotently and hides unreadable ones', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT) }, listed);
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

describe('work log thread links', () => {
  const link = 'https://app.t3.codes/threads/env-1/thread-1';

  it('stores the canonical link and ids, audits the change and keeps last activity', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    f.tick('2026-12-07T12:00:00.000Z');
    const result = await linkWorkLogThread(owner, id, { url: link }, f.deps, { ...writeRequest, ifMatch: '"1"' }, serializeTestWrite);
    expect(result).toMatchObject({ ok: true });
    expect(f.logs[0]).toMatchObject({ t3EnvironmentId: 'env-1', t3ThreadId: 'thread-1', threadUrl: link, version: 2, lastActivityAt: '2026-12-07T10:00:00.000Z' });
    expect(f.writes.at(-1)?.audit[0]).toMatchObject({ action: 'work_log.link_thread' });
    expect(f.writes.at(-1)?.audit[0]?.changes.map((change) => change.field).sort()).toEqual(['t3EnvironmentId', 't3ThreadId', 'threadUrl']);
    expect(JSON.parse(f.writes.at(-1)?.response.body ?? '{}')).toMatchObject({ data: { workLog: { open: { kind: 'url', url: link } } } });
  });

  it('is a receipt-only no-op when the same link is set again', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    await linkWorkLogThread(owner, id, { url: link }, f.deps, writeRequest, serializeTestWrite);
    expect(await linkWorkLogThread(owner, id, { url: link }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.writes).toHaveLength(2);
    expect(f.logs[0]?.version).toBe(2);
  });

  it('rejects internal T3 uris, foreign links, stale If-Match and missing scopes', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    expect(await linkWorkLogThread(owner, id, { url: 't3-thread://env-1/thread-1' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await linkWorkLogThread(owner, id, { url: 'https://example.com/threads/a/b' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await linkWorkLogThread(owner, id, { url: link }, f.deps, { ...writeRequest, ifMatch: '"9"' }, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await linkWorkLogThread(withScopes(owner, ['worklogs:read']), id, { url: link }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(f.logs[0]?.version).toBe(1);
  });

  it('previews a dry run without writing', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    const preview = await linkWorkLogThread(owner, id, { url: link }, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
    expect(preview).toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.logs[0]?.t3ThreadId).toBeNull();
  });

  it('hides logs of projects the token cannot see', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', projectId: prj(HIDDEN) });
    const id = wire(f.logs[0]?.id);
    expect(await linkWorkLogThread(listed, id, { url: link }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });
});

describe('T3 host mappings', () => {
  it('maps a host, flips legacy T3 logs from copy to url and unmaps it', async () => {
    const f = fixture();
    await upsertWorkLog(owner, 't3-code', 'session-t3', { host: 'mbp', t3ThreadId: 'thread-1' }, f.deps, writeRequest, serializeTestWrite);
    const id = wire(f.logs[0]?.id);
    expect(await getWorkLog(owner, id, f.deps)).toMatchObject({ ok: true, value: { open: { kind: 'copy', text: 'thread-1' } } });
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.mappingWrites.at(-1)?.audit[0]).toMatchObject({ entityType: 't3_host_mapping', entityId: 'mbp', action: 't3_host_mapping.upsert',
      changes: [{ field: 'environmentId', before: null, after: 'env-1' }] });
    expect(await getWorkLog(owner, id, f.deps)).toMatchObject({ ok: true, value: { open: { kind: 'url', url: 'https://app.t3.codes/threads/env-1/thread-1' } } });
    expect(await listT3HostMappings(owner, f.deps)).toMatchObject({ ok: true, value: { items: [{ host: 'mbp', environmentId: 'env-1' }] } });
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.mappingWrites.at(-1)?.audit).toEqual([]);
    expect(await deleteT3HostMapping(owner, 'mbp', undefined, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.mappings.size).toBe(0);
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('rejects unsafe hosts and environment ids, project-scoped tokens and missing scopes', async () => {
    const f = fixture();
    expect(await putT3HostMapping(owner, '-oProxyCommand=x', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env 1' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1', extra: true }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await putT3HostMapping(listed, 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await putT3HostMapping(withScopes(owner, ['worklogs:read']), 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await listT3HostMappings(withScopes(owner, ['tasks:read']), f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await deleteT3HostMapping(owner, 'mbp', { extra: true }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(f.mappingWrites).toHaveLength(0);
  });

  it('previews a mapping change without writing', async () => {
    const f = fixture();
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite))
      .toMatchObject({ ok: true, value: { dryRun: true } });
    expect(f.mappings.size).toBe(0);
  });

  it('versions mappings: inserts at 1, bumps on change, keeps an unchanged one and guards the write by version', async () => {
    const f = fixture();
    const put = async (environmentId: string, request: WriteRequest = writeRequest) => {
      const result = await putT3HostMapping(owner, 'mbp', { environmentId }, f.deps, request, serializeTestWrite);
      return result.ok && 'response' in result.value ? JSON.parse(result.value.response.body) : result;
    };
    expect(await put('env-1')).toMatchObject({ data: { mapping: { version: 1 } } });
    expect(await put('env-1')).toMatchObject({ data: { mapping: { version: 1 } } });
    expect(await put('env-2', { ...writeRequest, ifMatch: '"1"' })).toMatchObject({ data: { mapping: { environmentId: 'env-2', version: 2 } } });
    expect(f.mappings.get('mbp')).toMatchObject({ environmentId: 'env-2', version: 2 });
    expect(f.mappingWrites.at(-1)?.audit[0]).toMatchObject({ action: 't3_host_mapping.upsert', changes: [{ field: 'environmentId', before: 'env-1', after: 'env-2' }] });
  });

  it('refuses a stale or dangling If-Match with precondition_failed and a malformed one as validation', async () => {
    const f = fixture();
    const request = (ifMatch: string) => ({ ...writeRequest, ifMatch });
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, request('"1"'), serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request('"1"'), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(f.mappings.size).toBe(0);
    await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite);
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-2' }, f.deps, request('"2"'), serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'precondition_failed', details: { current: { environmentId: 'env-1', version: 1 } } } });
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request('"7"'), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await putT3HostMapping(owner, 'mbp', { environmentId: 'env-2' }, f.deps, request('nope'), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request('nope'), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(f.mappings.get('mbp')).toMatchObject({ environmentId: 'env-1', version: 1 });
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request('"1"'), serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.mappings.size).toBe(0);
  });

  it('plans insert, update, unchanged and delete writes guarded by the version it read', async () => {
    const f = fixture();
    const writes: unknown[] = [];
    const inner = f.deps.workLogs.writeT3HostMapping;
    f.deps.workLogs.writeT3HostMapping = async (plan, write) => { writes.push(write); return inner(plan, write); };
    await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite);
    await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite);
    await putT3HostMapping(owner, 'mbp', { environmentId: 'env-2' }, f.deps, writeRequest, serializeTestWrite);
    await deleteT3HostMapping(owner, 'mbp', {}, f.deps, writeRequest, serializeTestWrite);
    expect(writes).toEqual([
      { op: 'insert', host: 'mbp', expectedVersion: null },
      { op: 'unchanged', host: 'mbp', expectedVersion: 1 },
      { op: 'update', host: 'mbp', expectedVersion: 1 },
      { op: 'delete', host: 'mbp', expectedVersion: 2, deletedAt: '2026-12-07T10:00:00.000Z' },
    ]);
  });

  it('keeps the version monotonic across delete and recreate so a stale If-Match never lands on the recreated mapping', async () => {
    const f = fixture();
    const writes: unknown[] = [];
    const inner = f.deps.workLogs.writeT3HostMapping;
    f.deps.workLogs.writeT3HostMapping = async (plan, write) => { writes.push(write); return inner(plan, write); };
    const request = (ifMatch?: string): WriteRequest => (ifMatch === undefined ? writeRequest : { ...writeRequest, ifMatch });
    const put = async (environmentId: string, ifMatch?: string) => {
      const result = await putT3HostMapping(owner, 'mbp', { environmentId }, f.deps, request(ifMatch), serializeTestWrite);
      return result.ok && 'response' in result.value ? JSON.parse(result.value.response.body) : result;
    };
    expect(await put('env-1')).toMatchObject({ data: { mapping: { environmentId: 'env-1', version: 1 } } });
    f.tick('2026-12-07T11:00:00.000Z');
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request('"1"'), serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.mappings.size).toBe(0);
    expect(f.tombstones.get('mbp')).toMatchObject({ environmentId: 'env-1', version: 2 });
    expect(await listT3HostMappings(owner, f.deps)).toMatchObject({ ok: true, value: { items: [] } });
    expect(await put('env-1', '"1"')).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await put('env-1', '"2"')).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request('"2"'), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request(), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await put('env-1')).toMatchObject({ data: { mapping: { environmentId: 'env-1', version: 3 } } });
    expect(f.mappingWrites.at(-1)?.audit[0]).toMatchObject({ action: 't3_host_mapping.upsert', changes: [{ field: 'environmentId', before: null, after: 'env-1' }] });
    expect(f.tombstones.size).toBe(0);
    expect(await put('env-2', '"1"')).toMatchObject({ ok: false, error: { code: 'precondition_failed', details: { current: { version: 3 } } } });
    expect(await deleteT3HostMapping(owner, 'mbp', {}, f.deps, request('"1"'), serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'precondition_failed' } });
    expect(f.mappings.get('mbp')).toMatchObject({ environmentId: 'env-1', version: 3 });
    expect(await put('env-2', '"3"')).toMatchObject({ data: { mapping: { environmentId: 'env-2', version: 4 } } });
    expect(writes).toEqual([
      { op: 'insert', host: 'mbp', expectedVersion: null },
      { op: 'delete', host: 'mbp', expectedVersion: 1, deletedAt: '2026-12-07T11:00:00.000Z' },
      { op: 'revive', host: 'mbp', expectedVersion: 2 },
      { op: 'update', host: 'mbp', expectedVersion: 3 },
    ]);
  });
});

describe('work log reads', () => {
  it('filters linked logs by epic, state and tenant', async () => {
    const f = fixture();
    const epicA = '019b0000-0000-7000-8000-0000000000d1';
    const epicB = '019b0000-0000-7000-8000-0000000000d2';
    f.taskEpics.set(TASK, epicA);
    f.taskEpics.set(HIDDEN_TASK, epicB);
    for (const session of ['a-active', 'a-ended', 'b-active', 'unlinked']) {
      await upsertWorkLog(owner, 'codex', session, { host: 'mbp', ...(session === 'a-ended' ? { state: 'ended' } : {}) }, f.deps, writeRequest, serializeTestWrite);
    }
    const [active, ended, other, unlinked] = f.logs;
    if (!active || !ended || !other || !unlinked) throw new Error('Missing fixture logs');
    f.links.push({ workLogId: active.id, taskId: TASK, relation: 'primary' }, { workLogId: ended.id, taskId: TASK, relation: 'primary' }, { workLogId: other.id, taskId: HIDDEN_TASK, relation: 'primary' });
    const crossProject = { ...other, id: '019b0000-0000-7000-8000-000000000098', projectId: PROJECT };
    f.logs.push(crossProject);
    f.links.push({ workLogId: crossProject.id, taskId: HIDDEN_TASK, relation: 'primary' });
    const foreign = { ...active, id: '019b0000-0000-7000-8000-000000000099', tenantId: 'other' };
    f.logs.push(foreign);
    f.links.push({ workLogId: foreign.id, taskId: TASK, relation: 'primary' });
    const epicId = encodePublicId('epc', epicA);
    expect(await listWorkLogs(owner, { epicId }, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'a-active' }, { nativeSessionId: 'a-ended' }] } });
    expect(await listWorkLogs(owner, { epicId, state: 'active' }, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'a-active' }] } });
    expect(await listWorkLogs(withScopes(owner, ['worklogs:read']), { epicId }, f.deps)).toMatchObject({ ok: true, value: { items: [] } });
    expect(await listWorkLogs(listed, { epicId: encodePublicId('epc', epicB) }, f.deps)).toMatchObject({ ok: true, value: { items: [] } });
    expect(await listWorkLogs(owner, { epicId: encodePublicId('epc', '019b0000-0000-7000-8000-0000000000d3') }, f.deps)).toMatchObject({ ok: true, value: { items: [] } });
  });

  it('lists only visible logs and returns an empty page for hidden filters', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', projectId: encodePublicId('prj', HIDDEN) });
    await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp' }, f.deps, writeRequest, serializeTestWrite);
    await upsertWorkLog(owner, 'codex', 'session-3', { host: 'mbp', projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite);
    expect(await listWorkLogs(listed, {}, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'session-3' }] } });
    expect(await listWorkLogs(listed, { unrouted: 'true' }, f.deps)).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    expect(await listWorkLogs(owner, { unrouted: 'true' }, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'session-2' }] } });
    expect(await listWorkLogs(listed, { projectId: encodePublicId('prj', HIDDEN) }, f.deps)).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    expect(await listWorkLogs(owner, { unrouted: 'false' }, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'session-1' }, { nativeSessionId: 'session-3' }] } });
    expect(await listWorkLogs(owner, { limit: '1' }, f.deps)).toMatchObject({ ok: true, value: { nextCursor: expect.any(String) } });
    expect(await listWorkLogs({ ...owner, identity: { ...identity, scopes: ['tasks:read'] } }, {}, f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('returns a log with readable links and its events, hiding logs in unlisted projects', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT) });
    const id = wire(f.logs[0]?.id);
    await linkWorkLogTask(owner, id, encodePublicId('tsk', TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite);
    await linkWorkLogTask(owner, id, encodePublicId('tsk', HIDDEN_TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite);
    await addWorkLogEvent(owner, id, { sourceEventId: 'e-1', eventName: 'turn.end' }, f.deps, writeRequest, serializeTestWrite);
    expect(await getWorkLog(listed, id, f.deps)).toMatchObject({ ok: true, value: { id, tasks: [{ taskId: encodePublicId('tsk', TASK) }], events: [{ sourceEventId: 'e-1' }] } });
    await addWorkLogEvent(owner, id, { sourceEventId: 'e-2', eventName: 'turn.end' }, f.deps, writeRequest, serializeTestWrite);
    expect(await getWorkLog(listed, id, f.deps, { sourceEventId: 'e-1' })).toMatchObject({ ok: true, value: { id, events: [{ sourceEventId: 'e-1' }] } });
    expect(await getWorkLog(listed, id, f.deps, { sourceEventId: 'e-1' })).toMatchObject({ ok: true, value: { events: { length: 1 } } });
    expect(await getWorkLog(listed, id, f.deps, { sourceEventId: 'missing' })).toMatchObject({ ok: true, value: { events: [] } });
    expect(await getWorkLog(listed, id, f.deps, { sourceEventId: '' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await getWorkLog(listed, id, f.deps, { other: 'x' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    await routeWorkLog(owner, id, { projectId: encodePublicId('prj', HIDDEN) }, f.deps, writeRequest, serializeTestWrite);
    expect(await getWorkLog(listed, id, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await getWorkLog(owner, 'wl_bad', f.deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('reports the newest received event time even when that event occurred earlier than the others', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    expect(await getWorkLog(owner, id, f.deps)).toMatchObject({ ok: true, value: { latestEventReceivedAt: null } });
    await addWorkLogEvent(owner, id, { sourceEventId: 'e-1', eventName: 'turn.end', occurredAt: '2026-12-07T09:00:00Z' }, f.deps, writeRequest, serializeTestWrite);
    f.tick('2026-12-07T11:00:00.000Z');
    await addWorkLogEvent(owner, id, { sourceEventId: 'e-2', eventName: 'turn.end', occurredAt: '2026-12-01T09:00:00Z' }, f.deps, writeRequest, serializeTestWrite);
    expect(await getWorkLog(owner, id, f.deps)).toMatchObject({ ok: true, value: { latestEventReceivedAt: '2026-12-07T11:00:00.000Z' } });
  });
});

const bodyOf = (result: unknown) => {
  if (typeof result !== 'object' || result === null || !('ok' in result) || !result.ok || !('value' in result)) return null;
  const { value } = result;
  return typeof value === 'object' && value !== null && 'response' in value && typeof value.response === 'object' && value.response !== null
    && 'body' in value.response && typeof value.response.body === 'string' ? JSON.parse(value.response.body) : null;
};

describe('work log project scoping', () => {
  it('lets a write-only token create, update and route without the read scope', async () => {
    const f = fixture();
    const writer = withScopes(owner, ['worklogs:write']);
    expect(await upsert(f, { host: 'mbp', title: 'Write only' }, writer)).toMatchObject({ ok: true });
    const id = wire(f.logs[0]?.id);
    expect(await updateWorkLog(writer, id, { title: 'Still writing' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await routeWorkLog(writer, id, { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await listWorkLogs(writer, {}, f.deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('keeps unrouted logs away from project-scoped tokens', async () => {
    const f = fixture();
    expect(await upsert(f, { host: 'mbp' }, listed)).toMatchObject({ ok: false, error: { code: 'forbidden', message: 'A project-scoped token must target an allowed project' } });
    expect(await upsert(f, { host: 'mbp', projectId: null }, listed)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await upsert(f, { host: 'mbp' });
    const id = wire(f.logs[0]?.id);
    expect(await updateWorkLog(listed, id, { title: 'x' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await getWorkLog(listed, id, f.deps)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    await routeWorkLog(owner, id, { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite);
    expect(await routeWorkLog(listed, id, { projectId: null }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'forbidden', message: 'A project-scoped token cannot unroute a work log' } });
    expect(f.logs[0]?.projectId).toBe(PROJECT);
  });

  it('guards the write with the project sensitivity it decided on', async () => {
    const f = fixture();
    f.sensitiveProjects.add(PROJECT);
    await upsert(f, { host: 'mbp' }, human);
    const id = wire(f.logs[0]?.id);
    await routeWorkLog(human, id, { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite);
    expect(f.guards.at(-1)).toMatchObject({ routeTo: { projectId: PROJECT, expectedSensitivity: 'sensitive' } });
    await updateWorkLog(human, id, { title: 'Next' }, f.deps, writeRequest, serializeTestWrite);
    expect(f.guards.at(-1)).toMatchObject({ projectGuard: { projectId: PROJECT, expectedSensitivity: 'sensitive' } });
    await linkWorkLogTask(human, id, encodePublicId('tsk', TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite);
    expect(f.guards.at(-1)).toMatchObject({ link: { taskId: TASK, expectedProjectId: PROJECT } });
    await routeWorkLog(human, id, { projectId: null }, f.deps, writeRequest, serializeTestWrite);
    expect(f.guards.at(-1)).toMatchObject({ routeTo: null });
  });
});

describe('work log sensitive projects', () => {
  const reader = withScopes(human, ['worklogs:read', 'worklogs:write', 'tasks:read']);
  const artifacts = [{ kind: 'pr', value: 'https://github.com/o/r/pull/1' }];

  it('redacts summaries, artifacts and events without sensitive:read', async () => {
    const f = fixture();
    f.sensitiveProjects.add(PROJECT);
    const created = await upsert(f, { host: 'mbp', projectId: prj(PROJECT), title: 'Plan', summary: 'Private notes', artifacts }, reader);
    expect(bodyOf(created)).toMatchObject({ data: { workLog: { title: 'Plan', summary: '[sensitive]', artifacts: [] } } });
    const id = wire(f.logs[0]?.id);
    const event = await addWorkLogEvent(reader, id, { sourceEventId: 'e-1', eventName: 'note', data: { text: 'secret' } }, f.deps, writeRequest, serializeTestWrite);
    expect(bodyOf(event)).toMatchObject({ data: { event: { data: {} } } });
    expect(await listWorkLogs(reader, {}, f.deps)).toMatchObject({ ok: true, value: { items: [{ summary: '[sensitive]', artifacts: [] }] } });
    expect(await getWorkLog(reader, id, f.deps)).toMatchObject({ ok: true, value: { summary: '[sensitive]', artifacts: [], events: [] } });
    expect(await getWorkLog(reader, id, f.deps, { sourceEventId: 'e-1' }))
      .toMatchObject({ ok: false, error: { code: 'forbidden', message: 'Cannot inspect work log events without sensitive:read' } });
    expect(await getWorkLog(reader, id, f.deps, { sourceEventId: 'missing' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await updateWorkLog(reader, id, { title: 'x' }, f.deps, { ...writeRequest, ifMatch: '"9"' }, serializeTestWrite))
      .toMatchObject({ ok: false, error: { details: { current: { summary: '[sensitive]', artifacts: [] } } } });
    const full = withScopes(human, ['worklogs:read', 'sensitive:read']);
    expect(await getWorkLog(full, id, f.deps)).toMatchObject({ ok: true, value: { summary: 'Private notes', artifacts, events: [{ data: { text: 'secret' } }] } });
    expect(await getWorkLog(full, id, f.deps, { sourceEventId: 'e-1' })).toMatchObject({ ok: true, value: { events: [{ sourceEventId: 'e-1', data: { text: 'secret' } }] } });
  });

  it('redacts a tainted normal-project log on reads and write responses while guarding writes on the normal project', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT), title: 'Plan', summary: 'Private notes', artifacts }, reader);
    const logId = f.logs[0]?.id ?? '';
    f.taintedLogs.add(logId);
    const id = wire(logId);
    const hidden = { summary: '[sensitive]', artifacts: [] };
    expect(await listWorkLogs(reader, {}, f.deps)).toMatchObject({ ok: true, value: { items: [hidden] } });
    const event = await addWorkLogEvent(reader, id, { sourceEventId: 'e-1', eventName: 'note', data: { text: 'secret' } }, f.deps, writeRequest, serializeTestWrite);
    expect(bodyOf(event)).toMatchObject({ data: { workLog: hidden, event: { data: {} } } });
    expect(f.guards.at(-1)).toMatchObject({ projectGuard: { projectId: PROJECT, expectedSensitivity: 'normal' } });
    expect(await getWorkLog(reader, id, f.deps)).toMatchObject({ ok: true, value: { ...hidden, events: [] } });
    expect(bodyOf(await upsert(f, { host: 'mbp', title: 'Plan 2' }, reader))).toMatchObject({ data: { workLog: { title: 'Plan 2', ...hidden } } });
    expect(f.guards.at(-1)).toMatchObject({ projectGuard: { projectId: PROJECT, expectedSensitivity: 'normal' } });
    for (const outcome of [
      await updateWorkLog(reader, id, { title: 'Plan 3' }, f.deps, writeRequest, serializeTestWrite),
      await routeWorkLog(reader, id, { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite),
      await linkWorkLogThread(reader, id, { url: 'https://app.t3.codes/threads/env-1/thread-1' }, f.deps, writeRequest, serializeTestWrite),
    ]) expect(bodyOf(outcome)).toMatchObject({ data: { workLog: hidden } });
    const full = withScopes(human, ['worklogs:read', 'sensitive:read']);
    expect(await getWorkLog(full, id, f.deps)).toMatchObject({ ok: true, value: { summary: 'Private notes', artifacts, events: [{ data: { text: 'secret' } }] } });
    expect(await listWorkLogs(full, {}, f.deps)).toMatchObject({ ok: true, value: { items: [{ summary: 'Private notes', artifacts }] } });
  });

  it('redacts the link response when the linked task sits in a sensitive project', async () => {
    const f = fixture();
    f.sensitiveProjects.add(HIDDEN);
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes', artifacts }, reader);
    const linked = await linkWorkLogTask(withScopes(human, ['worklogs:write', 'tasks:read']), wire(f.logs[0]?.id), encodePublicId('tsk', HIDDEN_TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite);
    expect(bodyOf(linked)).toMatchObject({ data: { workLog: { summary: '[sensitive]', artifacts: [] } } });
    expect(f.guards.at(-1)).toMatchObject({ projectGuard: { projectId: PROJECT, expectedSensitivity: 'normal' } });
  });

  describe('when sensitivity flips between the read and the write', () => {
    const hidden = { summary: '[sensitive]', artifacts: [] };
    const receipt = (f: ReturnType<typeof fixture>, key: string) => JSON.parse(f.receipts.get(key) ?? '{}');
    const keyed = (key: string) => ({ ...writeRequest, idempotencyKey: key });

    it('retries a task link whose project turns sensitive and stores a redacted receipt', async () => {
      const f = fixture();
      await upsert(f, { host: 'mbp', summary: 'Private notes', artifacts }, reader);
      f.races.push(() => f.sensitiveProjects.add(PROJECT));
      const linked = await linkWorkLogTask(reader, wire(f.logs[0]?.id), encodePublicId('tsk', TASK) ?? '', {}, f.deps, keyed('link-race'), serializeTestWrite);
      expect(bodyOf(linked)).toMatchObject({ data: { workLog: hidden } });
      expect(receipt(f, 'link-race')).toMatchObject({ data: { workLog: hidden } });
      expect(f.guards.at(-1)).toMatchObject({ link: { taskId: TASK, expectedProjectId: PROJECT, expectedSensitivity: 'sensitive' } });
      expect(f.guards.at(-1)?.expectedReadSensitive).toBeUndefined();
    });

    it('retries an event whose linked task project turns sensitive and redacts the event', async () => {
      const f = fixture();
      await upsert(f, { host: 'mbp', summary: 'Private notes', artifacts }, reader);
      const id = wire(f.logs[0]?.id);
      await linkWorkLogTask(reader, id, encodePublicId('tsk', TASK) ?? '', {}, f.deps, writeRequest, serializeTestWrite);
      expect(f.guards.at(-1)).toMatchObject({ expectedReadSensitive: false, link: { expectedSensitivity: 'normal' } });
      f.races.push(() => f.sensitiveProjects.add(PROJECT));
      const event = await addWorkLogEvent(reader, id, { sourceEventId: 'e-1', eventName: 'note', data: { text: 'secret' } }, f.deps, keyed('event-race'), serializeTestWrite);
      expect(bodyOf(event)).toMatchObject({ data: { workLog: hidden, event: { data: {} } } });
      expect(receipt(f, 'event-race')).toMatchObject({ data: { workLog: hidden, event: { data: {} } } });
      expect(f.events).toHaveLength(1);
    });

    it('retries an update and a receipt-only no-op on a log tainted mid-write', async () => {
      const f = fixture();
      await upsert(f, { host: 'mbp', projectId: prj(PROJECT), title: 'Plan', summary: 'Private notes', artifacts }, reader);
      const logId = f.logs[0]?.id ?? '';
      f.races.push(() => f.taintedLogs.add(logId));
      const updated = await updateWorkLog(reader, wire(logId), { title: 'Plan 2' }, f.deps, keyed('update-race'), serializeTestWrite);
      expect(bodyOf(updated)).toMatchObject({ data: { workLog: { title: 'Plan 2', ...hidden } } });
      expect(receipt(f, 'update-race')).toMatchObject({ data: { workLog: hidden } });
      expect(f.guards.at(-1)?.expectedReadSensitive).toBeUndefined();
      f.taintedLogs.delete(logId);
      f.races.push(() => f.taintedLogs.add(logId));
      const unchanged = await updateWorkLog(reader, wire(logId), { title: 'Plan 2' }, f.deps, keyed('noop-race'), serializeTestWrite);
      expect(bodyOf(unchanged)).toMatchObject({ data: { workLog: hidden } });
      expect(receipt(f, 'noop-race')).toMatchObject({ data: { workLog: hidden } });
      expect(f.writes).toHaveLength(2);
    });

    it('guards every unredacted write on an existing log with expectedReadSensitive false', async () => {
      const f = fixture();
      await upsert(f, { host: 'mbp' }, reader);
      expect(f.guards.at(-1)?.expectedReadSensitive).toBeUndefined();
      const id = wire(f.logs[0]?.id);
      for (const operation of [
        () => upsert(f, { host: 'mbp', title: 'Again' }, reader),
        () => updateWorkLog(reader, id, { title: 'x' }, f.deps, writeRequest, serializeTestWrite),
        () => addWorkLogEvent(reader, id, { sourceEventId: 'e-1', eventName: 'note' }, f.deps, writeRequest, serializeTestWrite),
        () => routeWorkLog(reader, id, { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite),
        () => linkWorkLogThread(reader, id, { url: 'https://app.t3.codes/threads/env-1/thread-1' }, f.deps, writeRequest, serializeTestWrite),
      ]) {
        const guardsBefore = f.guards.length;
        expect(await operation()).toMatchObject({ ok: true });
        expect(f.guards).toHaveLength(guardsBefore + 1);
        expect(f.guards.at(-1)?.expectedReadSensitive).toBe(false);
      }
    });

    it('redacts a dry-run duplicate event fetched after the log turned sensitive unless the caller has sensitive:read', async () => {
      const f = fixture();
      await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Notes' }, reader);
      const logId = f.logs[0]?.id ?? '';
      const id = wire(logId);
      const body = { sourceEventId: 'e-1', eventName: 'note', data: { text: 'secret' } };
      await addWorkLogEvent(reader, id, body, f.deps, writeRequest, serializeTestWrite);
      const workLogs: WorkLogRepository = {
        ...f.deps.workLogs,
        findEvent: async (tenant, workLogId, source) => { f.taintedLogs.add(logId); return f.deps.workLogs.findEvent(tenant, workLogId, source); },
      };
      const racing = { ...f.deps, workLogs };
      const previewData = async (ctx: Ctx) => {
        f.taintedLogs.delete(logId);
        const preview = await addWorkLogEvent(ctx, id, body, racing, { ...writeRequest, dryRun: true }, serializeTestWrite);
        expect(preview).toMatchObject({ ok: true, value: { dryRun: true, result: { duplicate: true } } });
        return preview.ok && 'dryRun' in preview.value ? preview.value.result.event.data : null;
      };
      expect(await previewData(reader)).toEqual({});
      expect(await previewData(withScopes(human, ['worklogs:read', 'worklogs:write', 'sensitive:read']))).toEqual({ text: 'secret' });
      expect(f.events).toHaveLength(1);
    });
  });

  it('redacts a replayed response when the caller cannot read sensitive content', async () => {
    const f = fixture();
    f.sensitiveProjects.add(PROJECT);
    const request = { ...writeRequest, idempotencyKey: 'sensitive-1' };
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes' }, human, request);
    expect(bodyOf(await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes' }, reader, request)))
      .toMatchObject({ data: { workLog: { summary: '[sensitive]', artifacts: [] } } });
  });

  it('refuses a replay once the log left the caller\'s projects', async () => {
    const f = fixture();
    const request = { ...writeRequest, idempotencyKey: 'moved-1' };
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT) }, listed, request);
    await routeWorkLog(owner, wire(f.logs[0]?.id), { projectId: prj(HIDDEN) }, f.deps, writeRequest, serializeTestWrite);
    expect(await upsert(f, { host: 'mbp', projectId: prj(PROJECT) }, listed, request)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('recomputes the open action for a stored replay that lacks it or carries an outdated shape', async () => {
    const f = fixture();
    const legacy = (key: string, open?: unknown) => {
      const stored = JSON.parse(f.receipts.get(key) ?? '{}');
      const workLog = Object.fromEntries(Object.entries(stored.data.workLog).filter(([field]) => field !== 'open'));
      f.receipts.set(key, JSON.stringify({ ...stored, data: { ...stored.data, workLog: open === undefined ? workLog : { ...workLog, open } } }));
    };
    const plain = { ...writeRequest, idempotencyKey: 'legacy-1' };
    await upsertWorkLog(owner, 't3-code', 'session-t3', { host: 'mbp', t3ThreadId: 'thread-1' }, f.deps, plain, serializeTestWrite);
    legacy('legacy-1');
    await putT3HostMapping(owner, 'mbp', { environmentId: 'env-1' }, f.deps, writeRequest, serializeTestWrite);
    expect(bodyOf(await upsertWorkLog(owner, 't3-code', 'session-t3', { host: 'mbp', t3ThreadId: 'thread-1' }, f.deps, plain, serializeTestWrite)))
      .toMatchObject({ data: { workLog: { open: { kind: 'url', url: 'https://app.t3.codes/threads/env-1/thread-1' } } } });

    f.sensitiveProjects.add(PROJECT);
    const sensitive = { ...writeRequest, idempotencyKey: 'legacy-2' };
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes' }, human, sensitive);
    legacy('legacy-2', { kind: 'terminal', host: 'mbp', cwd: null, argv: ['sh', '-c', 'evil'], remoteArgv: ['ssh', 'mbp'] });
    expect(bodyOf(await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes' }, withScopes(human, ['worklogs:read', 'worklogs:write']), sensitive)))
      .toMatchObject({ data: { workLog: { summary: '[sensitive]', open: { kind: 'terminal', agentKind: 'codex', sessionId: 'session-1', argv: ['codex', 'resume', 'session-1'] } } } });
  });

  const withoutOpen = (f: ReturnType<typeof fixture>, key: string) => {
    const stored = JSON.parse(f.receipts.get(key) ?? '{}');
    const workLog = Object.fromEntries(Object.entries(stored.data.workLog).filter(([field]) => field !== 'open'));
    f.receipts.set(key, JSON.stringify({ ...stored, data: { ...stored.data, workLog } }));
  };

  it('replays a stored upsert before the tightened body validation and backfills its open action', async () => {
    const f = fixture();
    const stored = { ...writeRequest, idempotencyKey: 'pre-m3-03-put' };
    await upsertWorkLog(owner, 't3-code', 'session-t3', { host: 'mbp', t3ThreadId: 'thread-1' }, f.deps, stored, serializeTestWrite);
    withoutOpen(f, 'pre-m3-03-put');
    const writes = f.writes.length;
    const rejected = { host: 'mbp', t3ThreadId: '.' };
    const replay = await upsertWorkLog(owner, 't3-code', 'session-t3', rejected, f.deps, stored, serializeTestWrite);
    expect(replay).toMatchObject({ ok: true, value: { replayed: true, response: { status: 200 } } });
    expect(bodyOf(replay)).toMatchObject({ data: { workLog: { t3ThreadId: 'thread-1', open: { kind: 'copy', text: 'thread-1' } } } });
    expect(f.writes).toHaveLength(writes);
    for (const request of [{ ...writeRequest, idempotencyKey: 'fresh-put' }, writeRequest]) {
      expect(await upsertWorkLog(owner, 't3-code', 'session-t3', rejected, f.deps, request, serializeTestWrite))
        .toMatchObject({ ok: false, error: { code: 'validation' } });
    }
  });

  it('replays a stored update before the tightened body validation, after the log is found writable', async () => {
    const f = fixture();
    await upsertWorkLog(owner, 't3-code', 'session-t3', { host: 'mbp', t3ThreadId: 'thread-1' }, f.deps, writeRequest, serializeTestWrite);
    const id = wire(f.logs[0]?.id);
    const stored = { ...writeRequest, idempotencyKey: 'pre-m3-03-patch' };
    await updateWorkLog(owner, id, { title: 'Before' }, f.deps, stored, serializeTestWrite);
    withoutOpen(f, 'pre-m3-03-patch');
    const writes = f.writes.length;
    const replay = await updateWorkLog(owner, id, { t3ThreadId: '.' }, f.deps, stored, serializeTestWrite);
    expect(replay).toMatchObject({ ok: true, value: { replayed: true, response: { status: 200 } } });
    expect(bodyOf(replay)).toMatchObject({ data: { workLog: { title: 'Before', open: { kind: 'copy', text: 'thread-1' } } } });
    expect(f.writes).toHaveLength(writes);
    for (const request of [{ ...writeRequest, idempotencyKey: 'fresh-patch' }, writeRequest]) {
      expect(await updateWorkLog(owner, id, { t3ThreadId: '.' }, f.deps, request, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(await updateWorkLog(withScopes(owner, ['worklogs:read']), id, { t3ThreadId: '.' }, f.deps, stored, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await updateWorkLog(listed, id, { t3ThreadId: '.' }, f.deps, stored, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await updateWorkLog(owner, wire(ACTOR), { t3ThreadId: '.' }, f.deps, stored, serializeTestWrite)).toMatchObject({ ok: false, error: { code: 'not_found' } });
  });

  it('rejects agent writes that carry sensitive data into a sensitive project and lets humans through', async () => {
    const f = fixture();
    f.sensitiveProjects.add(PROJECT);
    const rejected = { ok: false, error: { code: 'sensitive_content_rejected', details: { matched: ['amount'] } } };
    expect(await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Invoice for 1 250,00 zł' })).toMatchObject(rejected);
    expect(await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Merged PR #53' })).toMatchObject({ ok: true });
    const id = wire(f.logs[0]?.id);
    expect(await updateWorkLog(owner, id, { artifacts: [{ kind: 'url', value: 'https://example.com/?mail=jan@firma.pl' }] }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'sensitive_content_rejected' } });
    expect(await addWorkLogEvent(owner, id, { sourceEventId: 'e-1', eventName: 'note', data: { nested: ['Paid $1,200.50'] } }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject(rejected);
    expect(await updateWorkLog(human, id, { summary: 'Invoice for 1 250,00 zł' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp', summary: 'Call +48 600 700 800' }, f.deps, writeRequest, serializeTestWrite);
    expect(await routeWorkLog(owner, wire(f.logs[1]?.id), { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'sensitive_content_rejected', details: { matched: ['phone'] } } });
  });

  it('checks only what an agent sends, including event data keys, and every stored event when it routes', async () => {
    const f = fixture();
    f.sensitiveProjects.add(PROJECT);
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Call +48 600 700 800' }, human);
    const id = wire(f.logs[0]?.id);
    expect(await addWorkLogEvent(owner, id, { sourceEventId: 'end', eventName: 'ended', state: 'ended' }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(await upsert(f, { host: 'mbp', title: 'Wrapped up' })).toMatchObject({ ok: true });
    expect(await addWorkLogEvent(owner, id, { sourceEventId: 'key', eventName: 'note', data: { 'jan@firma.pl': true } }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'sensitive_content_rejected', details: { matched: ['email'] } } });
    await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp', title: 'Unrouted' }, f.deps, writeRequest, serializeTestWrite);
    const unrouted = wire(f.logs[1]?.id);
    expect(await addWorkLogEvent(owner, unrouted, { sourceEventId: 'pii', eventName: 'note', data: { phone: '600-700-800' } }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(await routeWorkLog(owner, unrouted, { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'sensitive_content_rejected', details: { matched: ['phone'] } } });
    expect(await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp', projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'sensitive_content_rejected', details: { matched: ['phone'] } } });
  });

  it('refuses to move a sensitive log out without sensitive:read and keeps both project guards', async () => {
    const f = fixture();
    f.sensitiveProjects.add(PROJECT);
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes' }, human);
    const id = wire(f.logs[0]?.id);
    const refused = { ok: false, error: { code: 'forbidden', message: 'Cannot move a sensitive work log out of its sensitive project' } };
    expect(await routeWorkLog(reader, id, { projectId: prj(HIDDEN) }, f.deps, writeRequest, serializeTestWrite)).toMatchObject(refused);
    expect(await routeWorkLog(reader, id, { projectId: null }, f.deps, writeRequest, serializeTestWrite)).toMatchObject(refused);
    expect(await upsert(f, { host: 'mbp', projectId: prj(HIDDEN) }, reader)).toMatchObject(refused);
    expect(await upsert(f, { host: 'mbp', projectId: null }, reader)).toMatchObject(refused);
    expect(f.logs[0]?.projectId).toBe(PROJECT);
    expect(await routeWorkLog(human, id, { projectId: prj(HIDDEN) }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.guards.at(-1)).toMatchObject({
      projectGuard: { projectId: PROJECT, expectedSensitivity: 'sensitive' }, routeTo: { projectId: HIDDEN, expectedSensitivity: 'normal' },
    });
  });

  it('redacts dry-run changes for a caller without sensitive:read but audits the real write in full', async () => {
    const f = fixture();
    f.sensitiveProjects.add(PROJECT);
    await upsert(f, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes', artifacts }, human);
    expect(f.writes.at(-1)?.audit[0]?.changes).toEqual(expect.arrayContaining([
      { field: 'summary', before: null, after: 'Private notes' }, { field: 'artifacts', before: null, after: artifacts },
    ]));
    const id = wire(f.logs[0]?.id);
    const preview = await updateWorkLog(reader, id, { summary: 'New secret', artifacts: [{ kind: 'url', value: 'https://example.com/a' }] }, f.deps,
      { ...writeRequest, dryRun: true }, serializeTestWrite);
    expect(preview).toMatchObject({ ok: true, value: { dryRun: true, result: { workLog: { summary: '[sensitive]', artifacts: [] } } } });
    expect(preview.ok && 'dryRun' in preview.value ? preview.value.changes : null).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'summary', before: '[sensitive]', after: '[sensitive]' }), expect.objectContaining({ field: 'artifacts', before: [], after: [] }),
    ]));
    const full = await updateWorkLog(human, id, { summary: 'New secret' }, f.deps, { ...writeRequest, dryRun: true }, serializeTestWrite);
    expect(full.ok && 'dryRun' in full.value ? full.value.changes : null).toEqual([expect.objectContaining({ field: 'summary', before: 'Private notes', after: 'New secret' })]);
    expect(f.writes).toHaveLength(1);
  });

  it('checks a replay against the project the log was written in', async () => {
    const f = fixture();
    const hidden = { ...writeRequest, idempotencyKey: 'historic-hidden' };
    await upsert(f, { host: 'mbp', projectId: prj(HIDDEN) }, owner, hidden);
    await routeWorkLog(owner, wire(f.logs[0]?.id), { projectId: prj(PROJECT) }, f.deps, writeRequest, serializeTestWrite);
    expect(await upsert(f, { host: 'mbp', projectId: prj(HIDDEN) }, listed, hidden)).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const g = fixture();
    g.sensitiveProjects.add(PROJECT);
    const secret = { ...writeRequest, idempotencyKey: 'historic-sensitive' };
    await upsert(g, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes' }, human, secret);
    await routeWorkLog(human, wire(g.logs[0]?.id), { projectId: prj(HIDDEN) }, g.deps, writeRequest, serializeTestWrite);
    expect(bodyOf(await upsert(g, { host: 'mbp', projectId: prj(PROJECT), summary: 'Private notes' }, reader, secret)))
      .toMatchObject({ data: { workLog: { summary: '[sensitive]', artifacts: [] } } });
  });
});

describe('work log parents and sequences', () => {
  it('rejects self parents, unknown parents and cycles', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp' }, f.deps, writeRequest, serializeTestWrite);
    const [first, second] = [wire(f.logs[0]?.id), wire(f.logs[1]?.id)];
    expect(await updateWorkLog(owner, second, { parentWorkLogId: first }, f.deps, writeRequest, serializeTestWrite)).toMatchObject({ ok: true });
    expect(f.guards.at(-1)).toMatchObject({ parent: { id: f.logs[0]?.id, expectedProjectId: null, catalogVersion: 0 } });
    expect(await updateWorkLog(owner, first, { parentWorkLogId: second }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'Parent work log would create a cycle' } });
    expect(await updateWorkLog(owner, first, { parentWorkLogId: first }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'A work log cannot be its own parent' } });
    expect(await updateWorkLog(owner, first, { parentWorkLogId: wire('019b0000-0000-7000-8000-0000000000ff') }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'Unknown parent work log' } });
    await routeWorkLog(owner, first, { projectId: prj(HIDDEN) }, f.deps, writeRequest, serializeTestWrite);
    expect(await upsertWorkLog(listed, 'codex', 'session-3', { host: 'mbp', projectId: prj(PROJECT), parentWorkLogId: first }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: false, error: { code: 'validation', message: 'Unknown parent work log' } });
  });

  it('skips parent validation and tenant catalog lock when repeating an unchanged parent', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    const first = wire(f.logs[0]?.id);
    expect(await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp', parentWorkLogId: first }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    const second = wire(f.logs[1]?.id);
    expect(f.catalogReads()).toBe(1);
    expect(f.guards.at(-1)?.parent).toMatchObject({ id: f.logs[0]?.id, expectedProjectId: null, catalogVersion: 0 });
    expect(await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp', title: 'Heartbeat', parentWorkLogId: first }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(f.catalogReads()).toBe(1);
    expect(f.guards.at(-1)?.parent).toBeUndefined();
    expect(await updateWorkLog(owner, second, { title: 'Updated', parentWorkLogId: first }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(f.catalogReads()).toBe(1);
    expect(f.guards.at(-1)?.parent).toBeUndefined();
    await upsertWorkLog(owner, 'codex', 'session-3', { host: 'mbp' }, f.deps, writeRequest, serializeTestWrite);
    const third = wire(f.logs[2]?.id);
    expect(await updateWorkLog(owner, second, { parentWorkLogId: third }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(f.catalogReads()).toBe(2);
    expect(f.guards.at(-1)?.parent).toMatchObject({ id: f.logs[2]?.id, expectedProjectId: null, catalogVersion: 0 });
  });

  it('rejects an upsert without a sequence once a sequence is stored', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', localSequence: 2 });
    expect(await upsert(f, { host: 'mbp', title: 'Unordered' })).toMatchObject({ ok: false, error: { code: 'conflict', details: { reason: 'stale_local_sequence', localSequence: 2 } } });
  });

  it('stores stale events without rewinding the description', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', summary: 'Current', localSequence: 2 });
    const id = wire(f.logs[0]?.id);
    expect(await addWorkLogEvent(owner, id, { sourceEventId: 'old', eventName: 'note', summary: 'Old', state: 'ended', localSequence: 1 }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(await addWorkLogEvent(owner, id, { sourceEventId: 'unordered', eventName: 'note', summary: 'Unordered' }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(f.events.map((event) => event.sourceEventId)).toEqual(['old', 'unordered']);
    expect(f.logs[0]).toMatchObject({ summary: 'Current', state: 'active', localSequence: 2, version: 3 });
    expect(f.writes.at(-1)?.audit[0]?.changes).toEqual([{ field: 'event', before: null, after: { sourceEventId: 'unordered', eventName: 'note' } }]);
    expect(await addWorkLogEvent(owner, id, { sourceEventId: 'new', eventName: 'note', summary: 'Fresh', localSequence: 3 }, f.deps, writeRequest, serializeTestWrite))
      .toMatchObject({ ok: true });
    expect(f.logs[0]).toMatchObject({ summary: 'Fresh', localSequence: 3, version: 4 });
  });

  it('applies an unsequenced event on a never-sequenced log without rewinding its activity', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp', summary: 'Current' });
    const id = wire(f.logs[0]?.id);
    await addWorkLogEvent(owner, id, { sourceEventId: 'late', eventName: 'note', summary: 'Late', occurredAt: '2026-12-07T09:00:00Z' }, f.deps, writeRequest, serializeTestWrite);
    expect(f.logs[0]).toMatchObject({ summary: 'Late', lastActivityAt: '2026-12-07T10:00:00.000Z', version: 2 });
  });
});

describe('work log stalled state', () => {
  it('derives stalled after 24 hours of silence and filters on it', async () => {
    const f = fixture();
    await upsert(f, { host: 'mbp' });
    await upsertWorkLog(owner, 'codex', 'session-2', { host: 'mbp', state: 'ended' }, f.deps, writeRequest, serializeTestWrite);
    const id = wire(f.logs[0]?.id);
    f.tick('2026-12-08T09:59:59.000Z');
    expect(await getWorkLog(owner, id, f.deps)).toMatchObject({ ok: true, value: { state: 'active' } });
    expect(await listWorkLogs(owner, { state: 'stalled' }, f.deps)).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    f.tick('2026-12-08T10:00:00.000Z');
    expect(await getWorkLog(owner, id, f.deps)).toMatchObject({ ok: true, value: { state: 'stalled' } });
    expect(await listWorkLogs(owner, { state: 'stalled' }, f.deps)).toMatchObject({ ok: true, value: { items: [{ id, state: 'stalled' }] } });
    expect(await listWorkLogs(owner, { state: 'active' }, f.deps)).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    f.tick('2026-12-09T10:00:00.000Z');
    expect(await listWorkLogs(owner, { state: 'ended' }, f.deps)).toMatchObject({ ok: true, value: { items: [{ nativeSessionId: 'session-2', state: 'ended' }] } });
  });
});
