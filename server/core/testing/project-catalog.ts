import { appError, encodePublicId, err, ok, type Identity } from '@taskoid/domain';
import type { CatalogDeps, CatalogRow, CatalogSnapshot, ProjectCatalog } from '../project-catalog.js';
import type { PlannedWrite } from '../write.js';

export const catalogFixture = () => {
  let counter = 0;
  const ids = { nextId: () => `019b0000-0000-7000-8000-${String(++counter).padStart(12, '0')}` };
  const identity: Identity = { userId: 'user', name: 'User', email: 'user@example.test', emailVerified: true, tenantId: 'tenant', tenantSlug: 'tenant', tenantName: 'Tenant', memberId: null, staffRole: 'owner',
    actor: { id: ids.nextId(), tenantId: 'tenant', kind: 'human', displayName: 'User', userId: 'user', agentKind: null, hostLabel: null, color: 'gray', disabledAt: null } };
  const state: CatalogSnapshot = { revision: 0, projects: [], statuses: [], sections: [] };
  const writes: PlannedWrite<CatalogRow>[] = [];
  const catalog: ProjectCatalog = {
    snapshot: async (tenantId) => structuredClone({ ...state, projects: state.projects.filter((p) => p.tenantId === tenantId), statuses: state.statuses.filter((p) => p.tenantId === tenantId), sections: state.sections.filter((p) => p.tenantId === tenantId) }),
    replay: async (tenantId, request) => {
      const write = !request.dryRun && request.idempotencyKey !== null ? writes.find((w) => w.tenantId === tenantId && w.request.idempotencyKey === request.idempotencyKey && w.request.principal === request.principal) : undefined;
      return write ? write.request.requestHash === request.requestHash ? ok({ response: write.response, replayed: true }) : err(appError('idempotency_key_reused', 'Reused key')) : ok(null);
    },
    statusReferences: async () => 0,
    apply: async (plan, revision) => {
      if (revision !== state.revision) return err(appError('conflict', 'Stale catalog', { reason: 'workspace_changed' }));
      for (const row of plan.rows) {
        if (row.kind === 'project') state.projects = [...state.projects.filter((p) => p.id !== row.value.id), row.value];
        if (row.kind === 'status') state.statuses = [...state.statuses.filter((p) => p.id !== row.value.id), ...(row.operation === 'delete' ? [] : [row.value])];
        if (row.kind === 'section') state.sections = [...state.sections.filter((p) => p.id !== row.value.id), ...(row.operation === 'delete' ? [] : [row.value])];
      }
      state.revision++;
      writes.push(plan);
      return ok({ response: plan.response, replayed: false });
    },
  };
  const deps: CatalogDeps = { catalog, ids, clock: { nowIso: () => '2026-11-24T00:00:00.000Z' } };
  const ctx = { identity, tenantCreationMode: 'closed' as const };
  const publicId = (kind: 'prj' | 'sts' | 'sec', id: string | undefined) => {
    const value = encodePublicId(kind, id);
    if (!value) throw new Error('Missing fixture id');
    return value;
  };
  return { deps, ctx, state, writes, publicId };
};
