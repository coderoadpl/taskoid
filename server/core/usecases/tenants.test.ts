import { describe, expect, it } from 'vitest';

import type { Identity, Member, Membership } from '@taskoid/domain';

import type { TenantAccessReader } from '../ports.js';
import { listMyTenants } from './tenants.js';

const identity: Identity = {
  userId: 'u1',
  email: 'demo@example.com',
  name: 'Demo',
  emailVerified: true,
  tenantId: null,
  tenantSlug: null,
  tenantName: null,
  staffRole: null,
  memberId: null,
};

const acme: Membership = {
  tenant: { id: 't-acme', slug: 'acme', name: 'Acme Inc' },
  staffRole: 'owner',
};

const globex: Membership = {
  tenant: { id: 't-globex', slug: 'globex', name: 'Globex' },
  staffRole: 'admin',
};

const fakeTenantAccess = (byUser: Record<string, Membership[]>): TenantAccessReader => ({
  listTenantCreationGrants: async (userId) => byUser[userId] ?? [],
  listTenantsForStaff: async (userId) => byUser[userId] ?? [],
  findStaffGrant: async () => null,
  findMember: async (): Promise<Member | null> => null,
});

describe('listMyTenants', () => {
  it('returns the staff memberships for the caller', async () => {
    const deps = { tenantAccess: fakeTenantAccess({ u1: [acme, globex] }) };

    const result = await listMyTenants({ identity, tenantCreationMode: 'open' }, deps);

    expect(result).toEqual({ ok: true, value: { tenants: [acme, globex], canCreateTenant: true } });
  });

  it('returns an empty list when the caller has no staff grants', async () => {
    const deps = { tenantAccess: fakeTenantAccess({}) };

    const result = await listMyTenants({ identity, tenantCreationMode: 'open' }, deps);

    expect(result).toEqual({ ok: true, value: { tenants: [], canCreateTenant: true } });
  });

  it.each([
    ['open', null, true],
    ['staff', null, false],
    ['staff', 'admin', true],
    ['closed', null, false],
  ] as const)('reports the tenant:create verdict in %s mode', async (mode, staffRole, allowed) => {
    const deps = { tenantAccess: fakeTenantAccess({}) };

    const result = await listMyTenants(
      { identity: { ...identity, staffRole }, tenantCreationMode: mode },
      deps,
    );

    expect(result).toMatchObject({ ok: true, value: { canCreateTenant: allowed } });
  });

  it.each([
    ['open', null],
    ['open', 'owner'],
    ['staff', 'admin'],
  ] as const)(
    'reports canCreateTenant false for an unverified caller in %s mode as %s',
    async (mode, staffRole) => {
      const deps = { tenantAccess: fakeTenantAccess({}) };

      const result = await listMyTenants(
        {
          identity: { ...identity, staffRole, emailVerified: false },
          tenantCreationMode: mode,
        },
        deps,
      );

      expect(result).toMatchObject({ ok: true, value: { canCreateTenant: false } });
    },
  );

  it('enumerates only the calling user, not others', async () => {
    const deps = { tenantAccess: fakeTenantAccess({ other: [acme] }) };

    const result = await listMyTenants({ identity, tenantCreationMode: 'open' }, deps);

    expect(result).toEqual({ ok: true, value: { tenants: [], canCreateTenant: true } });
  });
});
