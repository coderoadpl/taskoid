import { describe, expect, it, vi } from 'vitest';
import type { Ctx } from '../context.js';
import type { SyncSnapshotReader } from '../ports.js';
import { readSyncSnapshot } from './sync-snapshot.js';

const context: Ctx = { tenantCreationMode: 'open', identity: {
  userId: 'snapshot-user', email: 'sync@example.test', name: 'Snapshot user', emailVerified: true,
  tenantId: 'snapshot-tenant', tenantSlug: 'snapshot-tenant', tenantName: 'Snapshot tenant', staffRole: null, memberId: 'member',
} };

const fixture = () => {
  const data = { seq: '9007199254740993', workspace: null, projects: [], statuses: [], sections: [], labels: [], tasks: [],
    epics: [], comments: [], taskRelations: [] };
  const read = vi.fn<SyncSnapshotReader['read']>(async () => ({ ...data, epicBuckets: [] }));
  return { deps: { syncSnapshots: { read } }, read, data };
};

describe('readSyncSnapshot', () => {
  it('refuses nonmembers and tokens missing the feed scope before reading', async () => {
    const { deps, read } = fixture();
    const attempt = (identity: Ctx['identity']) => readSyncSnapshot({ ...context, identity }, deps);
    expect(await attempt({ ...context.identity, memberId: null })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await attempt({ ...context.identity, scopes: ['tasks:read'] })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await attempt({ ...context.identity, tenantId: null, staffRole: 'owner' })).toMatchObject({ ok: false, error: { code: 'workspace_not_found' } });
    expect(read).not.toHaveBeenCalled();
  });

  it('reads one tenant and preserves the exact head as a decimal string', async () => {
    const { deps, read, data: { seq, ...snapshot } } = fixture();
    expect(await readSyncSnapshot(context, deps)).toEqual({ ok: true, value: { seq, snapshot } });
    expect(read).toHaveBeenCalledExactlyOnceWith('snapshot-tenant', {
      projectIds: null, workspace: true, projects: true, statuses: true, sections: true, labels: true,
      tasks: true, epics: true, comments: true, sensitive: true,
    });
  });

  it('refuses a workspace over the reader budget as payload_too_large with the measured size', async () => {
    const { deps, read } = fixture();
    const overBudget = { rows: 12, bytes: 9000, maxRows: 10, maxBytes: 8192 };
    read.mockResolvedValueOnce({ overBudget });
    expect(await readSyncSnapshot(context, deps)).toEqual({ ok: false, error: {
      code: 'payload_too_large', message: 'The readable workspace is larger than one sync snapshot may carry on this server', details: overBudget,
    } });
  });

  it.each([
    { grant: 'workspace:read', collections: { workspace: true } },
    { grant: 'projects:read', collections: { projects: true, statuses: true, sections: true } },
    { grant: 'labels:read', collections: { labels: true } },
    { grant: 'epics:read', collections: { epics: true } },
    { grant: 'tasks:read', collections: { tasks: true } },
    { grant: 'comments:read', collections: {} },
    { grant: 'sensitive:read', collections: { sensitive: true } },
    { grant: 'projects:update', collections: {} },
  ])('opens only the collections allowed by changes:read and $grant', async ({ grant, collections }) => {
    const { deps, read } = fixture();
    const identity = { ...context.identity, scopes: ['changes:read', grant] };
    expect((await readSyncSnapshot({ ...context, identity }, deps)).ok).toBe(true);
    expect(read).toHaveBeenCalledExactlyOnceWith('snapshot-tenant', {
      projectIds: null, workspace: false, projects: false, statuses: false, sections: false, labels: false,
      tasks: false, epics: false, comments: false, sensitive: false, ...collections,
    });
  });
});
