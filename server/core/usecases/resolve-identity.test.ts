import { fakeWorkspaces } from '../testing/workspaces.js';
import { describe, expect, it } from 'vitest';

import { appError, err, ok, type Member, type Membership, type Tenant, type TenantDomain } from '@taskoid/domain';

import type { MemberRepository, TenantAccessReader, TenantDomainRepository, TenantRepository } from '../ports.js';
import { resolveIdentity } from './resolve-identity.js';
import { planHumanActor } from '../actor-plan.js';

const user = { userId: 'u1', email: 'demo@example.com', name: 'Demo', emailVerified: true };

const acme: Membership = {
  tenant: { id: 't-acme', slug: 'acme', name: 'Acme Inc' },
  staffRole: 'owner',
};

const member: Member = {
  id: 'member-acme',
  tenantId: 't-acme',
  userId: 'u1',
  email: 'demo@example.com',
  displayName: 'Demo',
  tags: [],
  marketingConsents: [],
  externalCustomerIds: [],
  createdAt: '2026-07-11T00:00:00.000Z',
  lastSeenAt: null,
};

const fakeTenantAccess = (memberships: Membership[], members: Member[] = []): TenantAccessReader => ({
  listTenantCreationGrants: async () => memberships,
  listTenantsForStaff: async () => memberships,
  findStaffGrant: async (_userId, lookup) =>
    memberships.find((m) =>
      'tenantId' in lookup ? m.tenant.id === lookup.tenantId : m.tenant.slug === lookup.tenantSlug,
    ) ?? null,
  findMember: async (userId, tenantId) =>
    members.find((candidate) => candidate.tenantId === tenantId && candidate.userId === userId) ?? null,
});

const fakeDomains = (domains: TenantDomain[]): TenantDomainRepository => ({
  findByDomain: async (domain) => domains.find((d) => d.domain === domain) ?? null,
  listVerifiedDomains: async () => domains,
  listByTenant: async (tenantId) => domains.filter((d) => d.tenantId === tenantId),
  findAnyByDomain: async (domain) => domains.find((d) => d.domain === domain) ?? null,
  findByTenantAndDomain: async (tenantId, domain) =>
    domains.find((d) => d.tenantId === tenantId && d.domain === domain) ?? null,
  add: async (input) => input,
  setVerified: async () => null,
  removeByTenantAndDomain: async () => 0,
});

const fakeMembers = (rows: Member[]): MemberRepository => ({
  listByTenant: async (tenantId) => rows.filter((r) => r.tenantId === tenantId),
  findByEmail: async (tenantId, email) =>
    rows.find((r) => r.tenantId === tenantId && r.email === email) ?? null,
  findByTenantAndId: async (tenantId, id) =>
    rows.find((r) => r.tenantId === tenantId && r.id === id) ?? null,
  create: async (member) => {
    rows.push(member);
  },
  update: async (member) => {
    const index = rows.findIndex((r) => r.id === member.id);
    if (index >= 0) rows[index] = member;
  },
  deleteByTenantAndId: async () => 0,
});

const fakeTenants = (tenantList: Tenant[]): TenantRepository => ({
  findById: async (tenantId) => tenantList.find((tenant) => tenant.id === tenantId) ?? null,
  findBySlug: async (slug) => tenantList.find((tenant) => tenant.slug === slug) ?? null,
  createTenantWithOwner: async (input) => ok({
    id: input.tenant.id,
    slug: input.tenant.slug,
    name: input.tenant.name,
  }),
  deleteTenant: async () => undefined,
});

const deps = (
  memberships: Membership[],
  domains: TenantDomain[] = [],
  memberRows: Member[] = [],
  tenantRows: Tenant[] = [acme.tenant],
) => ({
  tenantAccess: fakeTenantAccess(memberships, memberRows),
  tenants: fakeTenants(tenantRows),
  tenantDomains: fakeDomains(domains),
  members: fakeMembers(memberRows),
  clock: { nowIso: () => '2026-07-11T00:00:00.000Z' },
  workspaces: fakeWorkspaces(),
  ids: { nextId: () => '019b0000-0000-7000-8000-000000000001' },
  baseDomain: 'localhost',
});

describe('resolveIdentity', () => {
  it('returns an actor repair failure without granting an incomplete identity', async () => {
    const dependencies = deps([acme]);
    const failure = err(appError('idempotency_in_progress', 'Actor repair busy'));
    dependencies.workspaces.applyHumanActor = async () => failure;
    expect(await resolveIdentity(user, { host: 'acme.localhost', tenantHeader: null }, dependencies)).toEqual(failure);
  });

  it('never repairs actors during a preview or for a user without access', async () => {
    const dependencies = deps([acme]);
    dependencies.workspaces.applyHumanActor = async () => { throw new Error('Unexpected actor write'); };
    expect(await resolveIdentity(user, { host: 'acme.localhost', tenantHeader: null, dryRun: true }, dependencies)).toMatchObject({
      ok: true, value: { actor: { kind: 'human', tenantId: acme.tenant.id, userId: user.userId, displayName: user.name, disabledAt: null } },
    });
    expect(await dependencies.workspaces.findActor(acme.tenant.id, user.userId)).toBeNull();
    dependencies.tenantAccess = fakeTenantAccess([]);
    for (const dryRun of [true, false]) {
      expect(await resolveIdentity(user, { host: 'acme.localhost', tenantHeader: null, dryRun }, dependencies)).toMatchObject({ ok: false, error: { code: 'workspace_not_found' } });
    }
  });

  it('uses the stored actor during previews even when disabled', async () => {
    const dependencies = deps([acme]);
    const actor = { ...planHumanActor(acme.tenant.id, user, dependencies.ids).result, disabledAt: '2026-07-11T00:00:00.000Z' };
    dependencies.workspaces.findActor = async () => actor;
    dependencies.workspaces.applyHumanActor = async () => { throw new Error('Unexpected actor write'); };
    dependencies.ids.nextId = () => { throw new Error('Unexpected actor planning'); };
    expect(await resolveIdentity(user, { host: 'acme.localhost', tenantHeader: null, dryRun: true }, dependencies)).toMatchObject({ ok: true, value: { actor } });
  });
  it('rejects anonymous requests', async () => {
    const result = await resolveIdentity(null, { host: 'localhost', tenantHeader: null }, deps([]));
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('resolves tenant from subdomain', async () => {
    const result = await resolveIdentity(
      user,
      { host: 'acme.localhost:4711', tenantHeader: null },
      deps([acme]),
    );
    expect(result).toMatchObject({ ok: true, value: { tenantSlug: 'acme', staffRole: 'owner' } });
  });

  it('resolves tenant from X-Tenant header on the base domain', async () => {
    const result = await resolveIdentity(
      user,
      { host: 'localhost:4711', tenantHeader: 'acme' },
      deps([acme]),
    );
    expect(result).toMatchObject({ ok: true, value: { tenantId: 't-acme' } });
  });

  it('resolves tenant from a custom domain and requires membership', async () => {
    const domain: TenantDomain = {
      id: 'd1',
      tenantId: 't-acme',
      domain: 'todo.example.com',
      kind: 'custom',
      verified: true,
    };
    const okResult = await resolveIdentity(
      user,
      { host: 'todo.example.com', tenantHeader: null },
      deps([acme], [domain]),
    );
    expect(okResult).toMatchObject({ ok: true, value: { tenantId: 't-acme' } });

    const denied = await resolveIdentity(
      user,
      { host: 'todo.example.com', tenantHeader: null },
      deps([], [domain]),
    );
    expect(denied).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('resolves member-only identity without staff enumeration rights', async () => {
    const result = await resolveIdentity(
      user,
      { host: 'acme.localhost:4711', tenantHeader: null },
      deps([], [], [member]),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { tenantId: 't-acme', staffRole: null, memberId: 'member-acme' },
    });
  });

  it('binds a provisioned (null userId) member on first sign-in and surfaces its memberId (US-026)', async () => {
    const provisioned: Member = {
      ...member,
      id: 'member-provisioned',
      userId: null,
      email: 'demo@example.com',
    };
    // findMember (by userId) returns null for the unbound row; the members repo
    // still holds it by email, so resolveIdentity binds it and grants access.
    const result = await resolveIdentity(
      user,
      { host: 'acme.localhost:4711', tenantHeader: null },
      deps([], [], [provisioned]),
    );
    expect(result).toMatchObject({
      ok: true,
      value: { tenantId: 't-acme', staffRole: null, memberId: 'member-provisioned' },
    });
  });

  it('denies an unverified sign-up carrying an invitee email and leaves the member unbound, then lets the verified owner claim it', async () => {
    const provisioned: Member = { ...member, id: 'member-provisioned', userId: null, email: 'demo@example.com' };
    const rows = [provisioned];
    const squatter = { ...user, userId: 'u-squatter', emailVerified: false };

    const denied = await resolveIdentity(squatter, { host: 'acme.localhost:4711', tenantHeader: null }, deps([], [], rows));

    expect(denied).toMatchObject({ ok: false, error: { code: 'workspace_not_found' } });
    expect(rows[0]?.userId).toBeNull();

    const claimed = await resolveIdentity(user, { host: 'acme.localhost:4711', tenantHeader: null }, deps([], [], rows));

    expect(claimed).toMatchObject({ ok: true, value: { tenantId: 't-acme', memberId: 'member-provisioned' } });
    expect(rows[0]?.userId).toBe('u1');
  });

  it('returns tenant-less identity on the bare base domain', async () => {
    const result = await resolveIdentity(
      user,
      { host: 'localhost:4711', tenantHeader: null },
      deps([acme]),
    );
    expect(result).toMatchObject({ ok: true, value: { tenantId: null } });
  });

  it('rejects unknown tenants', async () => {
    const result = await resolveIdentity(
      user,
      { host: 'globex.localhost', tenantHeader: null },
      deps([acme]),
    );
    expect(result).toMatchObject({
      ok: false,
      error: {
        code: 'workspace_not_found',
        message: 'No tenant "globex" or you do not have access to it',
      },
    });
  });

  it('rejects a custom domain whose tenant row is missing', async () => {
    const domain: TenantDomain = {
      id: 'd1',
      tenantId: 't-ghost',
      domain: 'todo.example.com',
      kind: 'custom',
      verified: true,
    };
    const result = await resolveIdentity(
      user,
      { host: 'todo.example.com', tenantHeader: null },
      deps([acme], [domain], [], []),
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'workspace_not_found', message: 'Tenant domain is not attached' },
    });
  });

  it('ignores nested subdomains and treats the bare base domain as tenant-less', async () => {
    const result = await resolveIdentity(
      user,
      { host: 'a.b.localhost:4711', tenantHeader: null },
      deps([acme]),
    );
    expect(result).toMatchObject({ ok: true, value: { tenantId: null } });
  });

  it('uses the same workspace_not_found message for unknown and inaccessible slug tenants', async () => {
    const absent = await resolveIdentity(
      user,
      { host: 'acme.localhost', tenantHeader: null },
      deps([], [], [], []),
    );
    const inaccessible = await resolveIdentity(
      user,
      { host: 'acme.localhost', tenantHeader: null },
      deps([]),
    );

    expect(absent).toMatchObject({
      ok: false,
      error: {
        code: 'workspace_not_found',
        message: 'No tenant "acme" or you do not have access to it',
      },
    });
    expect(inaccessible).toEqual(absent);
  });
});

describe('resolveIdentity for an API token principal', () => {
  const agent = {
    id: '019b0000-0000-7000-8000-0000000000aa', tenantId: acme.tenant.id, kind: 'agent' as const, displayName: 'codex@ci',
    userId: null, agentKind: 'codex' as const, hostLabel: 'ci', color: 'gray', disabledAt: null,
  };
  const grant = {
    tokenId: '019b0000-0000-7000-8000-0000000000bb', tenantId: acme.tenant.id, actor: agent,
    scopes: ['tasks:read'], projectAccess: { mode: 'listed' as const, projectIds: ['019b0000-0000-7000-8000-0000000000cc'] },
  };
  const tokenUser = { ...user, apiToken: grant };
  const other: Tenant = { id: 't-other', slug: 'other', name: 'Other' };
  const strict = (memberships: Membership[], tenants: Tenant[] = [acme.tenant, other]) => {
    const dependencies = deps(memberships, [{ id: 'd1', tenantId: other.id, domain: 'other.example', kind: 'custom', verified: true }], [], tenants);
    dependencies.workspaces.applyHumanActor = async () => { throw new Error('Unexpected actor write'); };
    dependencies.workspaces.findActor = async () => { throw new Error('Unexpected actor read'); };
    dependencies.members.update = async () => { throw new Error('Unexpected member bind'); };
    return dependencies;
  };

  it('carries the token actor, scopes and project access on the token tenant', async () => {
    for (const request of [{ host: 'acme.localhost', tenantHeader: null }, { host: 'localhost', tenantHeader: 'acme' }, { host: 'localhost', tenantHeader: null }]) {
      expect(await resolveIdentity(tokenUser, request, strict([acme]))).toEqual(ok({
        userId: user.userId, email: user.email, name: user.name, emailVerified: true, actor: agent,
        tenantId: acme.tenant.id, tenantSlug: 'acme', tenantName: 'Acme Inc', staffRole: 'owner', memberId: null,
        scopes: grant.scopes, projectAccess: grant.projectAccess, apiTokenId: grant.tokenId,
      }));
    }
  });

  it('never reaches another workspace, even one the user belongs to', async () => {
    const both: Membership[] = [acme, { tenant: other, staffRole: 'owner' }];
    expect(await resolveIdentity(tokenUser, { host: 'other.localhost', tenantHeader: null }, strict(both))).toMatchObject({
      ok: false, error: { code: 'workspace_not_found' },
    });
    expect(await resolveIdentity(tokenUser, { host: 'localhost', tenantHeader: 'other' }, strict(both))).toMatchObject({
      ok: false, error: { code: 'workspace_not_found' },
    });
    expect(await resolveIdentity(tokenUser, { host: 'other.example', tenantHeader: null }, strict(both))).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
  });

  it('stops working once the owner loses access or the workspace is gone', async () => {
    expect(await resolveIdentity(tokenUser, { host: 'localhost', tenantHeader: null }, strict([]))).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(await resolveIdentity(tokenUser, { host: 'localhost', tenantHeader: null }, strict([acme], []))).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });
});
