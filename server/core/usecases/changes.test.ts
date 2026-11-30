import { describe, expect, it, vi } from 'vitest';
import { listChanges } from './changes.js';
import type { Ctx } from '../context.js';
import type { ChangeFeed, ChangeRecord } from '../ports.js';

const context: Ctx = { tenantCreationMode: 'open', identity: {
  userId: 'u1', email: 'u@example.test', name: 'User', emailVerified: true,
  tenantId: 't1', tenantSlug: 't1', tenantName: 'Tenant', staffRole: null, memberId: 'm1',
} };

const change = (seq: number, entityType: string, projectId: string | null): ChangeRecord => ({
  seq: String(seq), entityType, entityId: `${entityType}-${seq}`, action: `${entityType}.update`,
  at: '2026-11-30T10:00:00.000Z', actorId: null, actorKind: null, projectId,
});

const feed = (head: string, rows: ChangeRecord[]) => {
  const list = vi.fn<ChangeFeed['list']>(async (_tenantId, after, limit) => rows.filter((row) => BigInt(row.seq) > BigInt(after)).slice(0, limit));
  const headRead = vi.fn<ChangeFeed['head']>(async () => head);
  return { changes: { head: headRead, list }, list, headRead };
};

describe('listChanges authorization', () => {
  it('denies a principal without a membership before touching the feed', async () => {
    const deps = feed('5', []);
    const result = await listChanges({ ...context, identity: { ...context.identity, memberId: null } }, '0', 10, deps);
    expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(deps.headRead).not.toHaveBeenCalled();
    expect(deps.list).not.toHaveBeenCalled();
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

  it('reads only the caller tenant', async () => {
    const deps = feed('2', [change(1, 'task', 'p1'), change(2, 'label', null)]);
    await listChanges(context, '0', 10, deps);
    expect(deps.headRead).toHaveBeenCalledExactlyOnceWith('t1');
    expect(deps.list).toHaveBeenCalledExactlyOnceWith('t1', '0', 11);
  });
});

describe('listChanges cursor semantics', () => {
  const rows = [change(1, 'task', 'p1'), change(2, 'task', 'p1'), change(3, 'label', null)];

  it('answers a missing since with the head and no items', async () => {
    const deps = feed('3', rows);
    expect(await listChanges(context, undefined, 10, deps)).toEqual({ ok: true, value: { items: [], nextSeq: '3', hasMore: false } });
    expect(deps.list).not.toHaveBeenCalled();
  });

  it('returns changes strictly after since, in order, and stops at the limit', async () => {
    const deps = feed('3', rows);
    const first = await listChanges(context, '0', 2, deps);
    expect(first).toEqual({ ok: true, value: { items: [rows[0], rows[1]], nextSeq: '2', hasMore: true } });
    const second = await listChanges(context, '2', 2, deps);
    expect(second).toEqual({ ok: true, value: { items: [rows[2]], nextSeq: '3', hasMore: false } });
  });

  it('keeps the cursor when nothing is new', async () => {
    expect(await listChanges(context, '3', 10, feed('3', rows))).toEqual({ ok: true, value: { items: [], nextSeq: '3', hasMore: false } });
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
