import { describe, expect, it, vi } from 'vitest';
import { encodePublicId, type Identity } from '@taskoid/domain';
import { decodeAgentFeedCursor, encodeAgentFeedCursor, encodeCursor, type AgentFeedPage } from '@taskoid/contract';
import type { AgentFeedAuditRecord, AgentFeedBound, AgentFeedRepository, AgentFeedWorkLogRecord } from '../agent-feed-port.js';
import type { Ctx } from '../context.js';
import { readAgentFeed } from './agent-feed.js';

const PROJECT = '019b0000-0000-7000-8000-0000000000a1';
const OTHER = '019b0000-0000-7000-8000-0000000000a2';
const LOG = '019b0000-0000-7000-8000-0000000000b1';
const EVENT = '019b0000-0000-7000-8000-0000000000c1';
const ACTOR = '019b0000-0000-7000-8000-0000000000d1';
const TASK = '019b0000-0000-7000-8000-0000000000e1';
const NOW = '2026-12-07T12:00:00.000Z';
const uuid = (n: number) => `019b0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

const identity: Identity = {
  userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
  tenantId: 'workspace', tenantSlug: 'workspace', tenantName: 'Workspace', staffRole: 'owner', memberId: null,
};
const ctx = (patch: Partial<Identity> = {}): Ctx => ({ tenantCreationMode: 'closed', identity: { ...identity, ...patch } });
const listed = (scopes: string[]) => ctx({ projectAccess: { mode: 'listed', projectIds: [PROJECT] }, scopes });

const workLog: AgentFeedWorkLogRecord = {
  kind: 'worklog', id: LOG, at: '2026-12-07T11:30:00.123456Z', agentKind: 'codex', state: 'active', host: 'mac', projectId: PROJECT,
  title: 'Session', summary: 'Plan', taskIds: [TASK], open: { kind: 'copy', text: 'session-1', label: 'Codex session id' },
};
const audit: AgentFeedAuditRecord = {
  kind: 'audit', id: EVENT, at: '2026-12-07T11:00:00.000000Z', seq: '7', action: 'task.update', entityType: 'task',
  entityId: encodePublicId('tsk', TASK) ?? '', projectId: PROJECT, actorId: ACTOR, agentKind: 'claude-code', host: 'mac', source: 'hook',
  changes: [{ field: 'title', before: 'Old', after: 'New' }],
};

const descending = <T extends { at: string; id: string }>(left: T, right: T) =>
  left.at === right.at ? (left.id < right.id ? 1 : -1) : (left.at < right.at ? 1 : -1);
const beneath = (after: AgentFeedBound | null) => (row: { at: string; id: string }) => after === null || row.at < after.at
  || (row.at === after.at && (after.inclusive ? row.id <= after.id : row.id < after.id));
const scanOf = <T extends { at: string; id: string }>(rows: T[], hidden: ReadonlySet<string>) =>
  async (_tenantId: string, _access: unknown, _filter: unknown, after: AgentFeedBound | null, batch: number) => {
    const candidates = [...rows].sort(descending).filter(beneath(after)).slice(0, batch);
    const last = candidates.at(-1);
    return { items: candidates.filter((row) => !hidden.has(row.id)), last: candidates.length === batch && last ? { at: last.at, id: last.id } : null };
  };
const fixture = (logs: AgentFeedWorkLogRecord[] = [workLog], audits: AgentFeedAuditRecord[] = [audit], hidden: ReadonlySet<string> = new Set()) => ({
  agentFeed: {
    scanWorkLogs: vi.fn<AgentFeedRepository['scanWorkLogs']>(scanOf(logs, hidden)),
    scanAudit: vi.fn<AgentFeedRepository['scanAudit']>(scanOf(audits, hidden)),
  },
  clock: { nowIso: () => NOW },
});
type Deps = ReturnType<typeof fixture>;

const walk = async (deps: Deps, limit: number, cursor?: string, seen: AgentFeedPage['items'] = []): Promise<AgentFeedPage['items']> => {
  const result = await readAgentFeed(ctx(), { limit: String(limit), ...(cursor === undefined ? {} : { cursor }) }, deps);
  if (!result.ok) throw new Error(result.error.message);
  const items = [...seen, ...result.value.items];
  return result.value.nextCursor === null ? items : walk(deps, limit, result.value.nextCursor, items);
};

describe('readAgentFeed', () => {
  it('authorizes before touching the repository', async () => {
    const deps = fixture();
    expect(await readAgentFeed(ctx({ staffRole: null }), {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['worklogs:read', 'audit:read'] }), {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['projects:read'] }), {}, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['projects:read', 'audit:read'] }), { kind: 'worklog' }, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read'] }), { kind: 'audit' }, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.agentFeed.scanWorkLogs).not.toHaveBeenCalled();
    expect(deps.agentFeed.scanAudit).not.toHaveBeenCalled();
  });

  it('rejects invalid queries and cursors as validation errors', async () => {
    const deps = fixture();
    const pageCursor = encodeCursor({ createdAt: '2026-12-07T11:00:00.000Z', id: EVENT });
    const rolledCursor = encodeAgentFeedCursor({ at: '2026-02-31T00:00:00.000000Z', kind: 'audit', id: EVENT });
    for (const query of [{ limit: '0' }, { limit: '201' }, { kind: 'comment' }, { cursor: 'not-a-cursor' }, { cursor: pageCursor }, { cursor: rolledCursor }, { projectId: 'prj_bad' }, { extra: '1' }]) {
      expect(await readAgentFeed(ctx(), query, deps)).toMatchObject({ ok: false, error: { code: 'validation' } });
    }
    expect(deps.agentFeed.scanWorkLogs).not.toHaveBeenCalled();
    expect(deps.agentFeed.scanAudit).not.toHaveBeenCalled();
  });

  it('passes decoded filters and the workspace access to both scans', async () => {
    const deps = fixture();
    const query = { agentKind: 'codex', host: 'mac', projectId: encodePublicId('prj', PROJECT), unrouted: 'false', limit: '10' };
    expect((await readAgentFeed(ctx(), query, deps)).ok).toBe(true);
    const access = { projectIds: null, includeSensitive: true, withUnrouted: true, withWorkLogs: true, withTasks: true, withComments: true };
    const filter = { agentKind: 'codex', host: 'mac', projectId: PROJECT, unrouted: false };
    expect(deps.agentFeed.scanWorkLogs).toHaveBeenCalledWith('workspace', access, filter, null, 100);
    expect(deps.agentFeed.scanAudit).toHaveBeenCalledWith('workspace', access, filter, null, 100);
  });

  it('limits an action filter or kind=audit to audit items and kind=worklog to work logs', async () => {
    const deps = fixture();
    await readAgentFeed(ctx(), { action: 'task.update' }, deps);
    await readAgentFeed(ctx(), { kind: 'audit' }, deps);
    expect(deps.agentFeed.scanWorkLogs).not.toHaveBeenCalled();
    await readAgentFeed(ctx(), { kind: 'worklog' }, deps);
    expect(deps.agentFeed.scanAudit).toHaveBeenCalledTimes(2);
    expect(deps.agentFeed.scanWorkLogs).toHaveBeenCalledTimes(1);
    expect(deps.agentFeed.scanAudit.mock.calls[0]?.[2]).toEqual({ action: 'task.update' });
  });

  it('returns an empty page without a read when the filters leave nothing readable', async () => {
    const deps = fixture();
    const empty = { ok: true, value: { items: [], nextCursor: null } };
    expect(await readAgentFeed(listed(['projects:read', 'worklogs:read']), { unrouted: 'true' }, deps)).toEqual(empty);
    expect(await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read', 'audit:read'] }), { unrouted: 'true' }, deps)).toEqual(empty);
    expect(await readAgentFeed(listed(['projects:read', 'worklogs:read']), { projectId: encodePublicId('prj', OTHER) }, deps)).toEqual(empty);
    expect(await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read'] }), { action: 'task.update' }, deps)).toEqual(empty);
    expect(deps.agentFeed.scanWorkLogs).not.toHaveBeenCalled();
    expect(deps.agentFeed.scanAudit).not.toHaveBeenCalled();
  });

  it('withholds unrouted WorkLogs from a listed token and from a token without sensitive:read', async () => {
    const deps = fixture();
    await readAgentFeed(listed(['projects:read', 'worklogs:read', 'audit:read']), {}, deps);
    await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read', 'audit:read', 'tasks:read'] }), {}, deps);
    expect(deps.agentFeed.scanWorkLogs.mock.calls.map(([, access]) => access)).toEqual([
      { projectIds: [PROJECT], includeSensitive: false, withUnrouted: false, withWorkLogs: true, withTasks: false, withComments: false },
      { projectIds: null, includeSensitive: false, withUnrouted: false, withWorkLogs: true, withTasks: true, withComments: false },
    ]);
  });

  it('presents public ids, millisecond instants and the display state', async () => {
    const stale = { ...workLog, id: OTHER, at: '2026-12-06T11:00:00.000000Z', summary: 'Plain' };
    const result = await readAgentFeed(ctx({ scopes: ['projects:read', 'worklogs:read', 'audit:read'] }), {}, fixture([workLog, stale]));
    expect(result).toMatchObject({ ok: true, value: { nextCursor: null, items: [
      { kind: 'worklog', id: encodePublicId('wl', LOG), occurredAt: '2026-12-07T11:30:00.123Z', projectId: encodePublicId('prj', PROJECT),
        taskIds: [encodePublicId('tsk', TASK)], summary: 'Plan', displayState: 'active' },
      { kind: 'audit', id: encodePublicId('aud', EVENT), occurredAt: '2026-12-07T11:00:00.000Z', actorId: encodePublicId('act', ACTOR),
        projectId: encodePublicId('prj', PROJECT), seq: '7' },
      { kind: 'worklog', summary: 'Plain', displayState: 'stalled' },
    ] } });
    expect(result.ok && result.value.items.some((item) => 'at' in item)).toBe(false);
  });

  it('keeps scanning past unreadable candidates until the page is full', async () => {
    const hiddenEvents = Array.from({ length: 150 }, (_, n) => ({ ...audit, id: uuid(1000 + n), at: '2026-12-07T11:59:00.000000Z' }));
    const visible = Array.from({ length: 3 }, (_, n) => ({ ...audit, id: uuid(2000 + n), at: `2026-12-07T10:0${n}:00.000000Z` }));
    const deps = fixture([], [...hiddenEvents, ...visible], new Set(hiddenEvents.map((event) => event.id)));
    const result = await readAgentFeed(ctx(), { kind: 'audit', limit: '2' }, deps);
    expect(result.ok && result.value.items.map((item) => item.id)).toEqual([encodePublicId('aud', uuid(2002)), encodePublicId('aud', uuid(2001))]);
    expect(result.ok && result.value.nextCursor !== null).toBe(true);
    expect(deps.agentFeed.scanAudit.mock.calls.map(([, , , after]) => after)).toEqual([
      null, { at: '2026-12-07T11:59:00.000000Z', id: uuid(1050), inclusive: false },
    ]);
  });

  it('breaks same-instant ties on kind then id across page boundaries', async () => {
    const at = '2026-12-07T11:00:00.000001Z';
    const logs = [1, 2, 3].map((n) => ({ ...workLog, id: uuid(n), at }));
    const audits = [1, 2, 3].map((n) => ({ ...audit, id: uuid(n), at }));
    const older = { ...audit, id: uuid(9), at: '2026-12-07T11:00:00.000000Z' };
    for (const limit of [1, 2, 4]) {
      const items = await walk(fixture(logs, [...audits, older]), limit);
      expect(items.map((item) => [item.kind, item.id])).toEqual([
        ...[3, 2, 1].map((n) => ['worklog', encodePublicId('wl', uuid(n))]),
        ...[3, 2, 1, 9].map((n) => ['audit', encodePublicId('aud', uuid(n))]),
      ]);
    }
  });

  it('encodes the next cursor from the last item at microsecond precision', async () => {
    const second = { ...audit, id: uuid(77), at: '2026-12-07T10:00:00.000000Z' };
    const result = await readAgentFeed(ctx(), { limit: '1', kind: 'audit' }, fixture([], [audit, second]));
    expect(result.ok && result.value.nextCursor !== null && decodeAgentFeedCursor(result.value.nextCursor)).toEqual({ at: audit.at, kind: 'audit', id: EVENT });
  });
});
