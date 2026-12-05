import { describe, expect, it, vi } from 'vitest';
import { listChanges } from './changes.js';
import type { Ctx } from '../context.js';
import type { ChangeFeed, ChangeRecord } from '../ports.js';

const context: Ctx = { tenantCreationMode: 'open', identity: {
  userId: 'u1', email: 'u@example.test', name: 'User', emailVerified: true,
  tenantId: 't1', tenantSlug: 't1', tenantName: 'Tenant', staffRole: null, memberId: 'm1',
} };

const change = (seq: number, entityType: string, projectId: string | null, extra: Partial<ChangeRecord> = {}): ChangeRecord => ({
  seq: String(seq), entityType, entityId: `${entityType}-${seq}`, action: `${entityType}.update`,
  at: '2026-11-30T10:00:00.000Z', actorId: null, actorKind: null, requestId: `req-${seq}`, projectIds: projectId === null ? [] : [projectId], projectMatch: 'any', taskIds: [], ...extra,
});

const view = ({ seq, entityType, entityId, action, at, actorId, actorKind, taskIds, projectIds }: ChangeRecord) =>
  ({ seq, entityType, entityId, action, at, actorId, actorKind, requestId: null, taskIds, projectId: projectIds[0] ?? null });

const feed = (head: string, rows: ChangeRecord[]) => {
  const replay = vi.fn<ChangeFeed['replay']>(async (_tenantId, after, limit, cutoff) => {
    const missed = rows.filter((row) => BigInt(row.seq) > BigInt(after));
    const expired = missed.some((row) => row.at < cutoff);
    return { head, expired, rows: expired ? [] : missed.slice(0, limit) };
  });
  const headRead = vi.fn<ChangeFeed['head']>(async () => head);
  return { changes: { head: headRead, replay }, replay, headRead, clock: { nowIso: () => '2026-12-03T10:00:00.000Z' } };
};

describe('listChanges authorization', () => {
  it('denies a principal without a membership before touching the feed', async () => {
    const deps = feed('5', []);
    const result = await listChanges({ ...context, identity: { ...context.identity, memberId: null } }, '0', 10, deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.headRead).not.toHaveBeenCalled();
    expect(deps.replay).not.toHaveBeenCalled();
  });

  it('refuses a tenant-less identity without reading', async () => {
    const deps = feed('5', []);
    const result = await listChanges({ ...context, identity: { ...context.identity, tenantId: null, staffRole: 'owner' } }, '0', 10, deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'workspace_not_found' } });
    expect(deps.headRead).not.toHaveBeenCalled();
  });

  it('requires the changes:read token scope', async () => {
    const deps = feed('5', []);
    const identity = { ...context.identity, scopes: ['tasks:read'] };
    expect(await listChanges({ ...context, identity }, '0', 10, deps)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.headRead).not.toHaveBeenCalled();
  });

  it('reads the replay bounds and limit for the caller tenant using the repository clock', async () => {
    const deps = feed('2', [change(1, 'task', 'p1'), change(2, 'label', null)]);
    await listChanges(context, '0', 10, deps);
    expect(deps.headRead).not.toHaveBeenCalled();
    expect(deps.replay).toHaveBeenCalledExactlyOnceWith('t1', '0', 11, '2026-09-04T10:00:00.000Z');
  });
});

describe('listChanges cursor semantics', () => {
  const rows: [ChangeRecord, ChangeRecord, ChangeRecord] = [change(1, 'task', 'p1'), change(2, 'task', 'p1'), change(3, 'label', null)];

  it('answers a missing since with the head and no items', async () => {
    const deps = feed('3', rows);
    expect(await listChanges(context, undefined, 10, deps)).toEqual({ ok: true, value: { items: [], nextSeq: '3', hasMore: false } });
    expect(deps.replay).not.toHaveBeenCalled();
  });

  it('returns changes strictly after since, in order, and stops at the limit', async () => {
    const deps = feed('3', rows);
    const first = await listChanges(context, '0', 2, deps);
    expect(first).toEqual({ ok: true, value: { items: [view(rows[0]), view(rows[1])], nextSeq: '2', hasMore: true } });
    const second = await listChanges(context, '2', 2, deps);
    expect(second).toEqual({ ok: true, value: { items: [view(rows[2])], nextSeq: '3', hasMore: false } });
  });

  it('keeps the cursor when nothing is new', async () => {
    expect(await listChanges(context, '3', 10, feed('3', rows))).toEqual({ ok: true, value: { items: [], nextSeq: '3', hasMore: false } });
  });

  it('requires a snapshot if any missed event predates retention', async () => {
    const deps = feed('3', [rows[0], { ...rows[1], at: '2026-09-04T09:59:59.999Z' }, rows[2]]);
    expect(await listChanges(context, '0', 1, deps)).toMatchObject({ ok: false, error: { code: 'cursor_expired', details: { nextSeq: '3' } } });
    expect(await listChanges(context, '2', 1, deps)).toMatchObject({ ok: true, value: { nextSeq: '3', hasMore: false } });
  });

  it('answers a cursor ahead of the head with cursor_expired and the head', async () => {
    expect(await listChanges(context, '9', 10, feed('3', rows))).toMatchObject({ ok: false, error: { code: 'cursor_expired', details: { nextSeq: '3' } } });
  });

  it('advances past hidden changes so a filtered page never stalls the cursor', async () => {
    const identity = { ...context.identity, projectAccess: { mode: 'listed', projectIds: ['p2'] } as const };
    expect(await listChanges({ ...context, identity }, '0', 2, feed('3', rows))).toEqual({ ok: true, value: { items: [], nextSeq: '2', hasMore: true } });
  });
});

describe('listChanges project isolation', () => {
  const rows = [
    change(1, 'task', 'p1'), change(2, 'task', 'p2'), change(3, 'comment', 'p1'), change(4, 'status', 'p2'),
    change(5, 'task_relation', null), change(6, 'label', null), change(7, 'workspace', null), change(8, 'section', 'p1'),
  ];
  const seqs = async (identity: Ctx['identity']) => {
    const result = await listChanges({ ...context, identity }, '0', 50, feed('8', rows));
    return result.ok ? result.value.items.map((item) => item.seq) : result.error.code;
  };

  it('shows everything to a session without a project restriction', async () => {
    expect(await seqs(context.identity)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
  });

  it('hides changes in projects a listed principal cannot read, including unresolved project rows', async () => {
    expect(await seqs({ ...context.identity, projectAccess: { mode: 'listed', projectIds: ['p1'] } })).toEqual(['1', '3', '6', '7', '8']);
  });

  it('keeps unresolved project rows for an all-projects grant', async () => {
    expect(await seqs({ ...context.identity, projectAccess: { mode: 'all_including_future' } })).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
  });

  it('hides comments from a token without comments:read and tasks from one without tasks:read', async () => {
    expect(await seqs({ ...context.identity, scopes: ['changes:read', 'tasks:read'] })).toEqual(['1', '2', '4', '5', '6', '7', '8']);
    expect(await seqs({ ...context.identity, scopes: ['changes:read', 'comments:read'] })).toEqual(['4', '6', '7', '8']);
  });

  it('lets a principal holding only staff roles read the feed', async () => {
    expect(await seqs({ ...context.identity, memberId: null, staffRole: 'admin' })).toHaveLength(8);
  });
});

describe('listChanges cross-project changes', () => {
  const listed = (projectIds: string[]): Ctx['identity'] => ({ ...context.identity, projectAccess: { mode: 'listed', projectIds } });
  const items = async (identity: Ctx['identity'], rows: ChangeRecord[]) => {
    const result = await listChanges({ ...context, identity }, '0', 50, feed(String(rows.length), rows));
    return result.ok ? result.value.items : result.error.code;
  };

  it('shows a move to a reader of either project and names the project that reader can see', async () => {
    const move = change(1, 'task', 'p2', { projectIds: ['p2', 'p1'] });
    expect(await items(listed(['p1']), [move])).toMatchObject([{ seq: '1', projectId: 'p1' }]);
    expect(await items(listed(['p2']), [move])).toMatchObject([{ seq: '1', projectId: 'p2' }]);
    expect(await items(context.identity, [move])).toMatchObject([{ seq: '1', projectId: 'p2' }]);
    expect(await items(listed(['p3']), [move])).toEqual([]);
  });

  it('hides a relation unless the reader can read both endpoint projects', async () => {
    const relation = change(1, 'task_relation', null, { projectIds: ['p1', 'p2'], projectMatch: 'all', taskIds: ['tsk_a', 'tsk_b'] });
    expect(await items(listed(['p1']), [relation])).toEqual([]);
    expect(await items(listed(['p1', 'p2']), [relation])).toMatchObject([{ seq: '1', projectId: 'p1', taskIds: ['tsk_a', 'tsk_b'] }]);
  });

  it('never leaks the internal project list on an item', async () => {
    const result = await listChanges(context, '0', 50, feed('1', [change(1, 'task', 'p1')]));
    const item = result.ok ? result.value.items[0] : undefined;
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty('projectIds');
    expect(item).not.toHaveProperty('projectMatch');
  });

  it('shows the write request id only to the actor who made the change', async () => {
    const me = '018f1234-5678-7000-8000-000000000001';
    const actor = { id: me, tenantId: 't1', kind: 'human' as const, displayName: 'User', userId: 'u1', agentKind: null, hostLabel: null, color: 'blue', disabledAt: null };
    const rows = [change(1, 'task', 'p1', { actorId: me }), change(2, 'task', 'p1', { actorId: '018f1234-5678-7000-8000-000000000002' }), change(3, 'task', 'p1')];
    const requestIds = async (ctx: Ctx) => {
      const result = await listChanges(ctx, '0', 50, feed('3', rows));
      return result.ok ? result.value.items.map((item) => item.requestId) : [];
    };
    expect(await requestIds({ ...context, identity: { ...context.identity, actor } })).toEqual(['req-1', null, null]);
    expect(await requestIds(context)).toEqual([null, null, null]);
  });
});
