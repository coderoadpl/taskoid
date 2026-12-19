import {
  err,
  forbidden,
  ok,
  workspaceNotFound,
  unauthorized,
  type AppError,
  type Identity,
  type Result,
  type Tenant,
} from '@taskoid/domain';

import type {
  ApiTokenGrant,
  AuthenticatedUser,
  Clock,
  MemberRepository,
  TenantAccessReader,
  TenantDomainRepository,
  TenantRepository,
  WorkspaceRepository,
  IdGenerator,
} from '../ports.js';
import { bindMemberOnSignIn } from './bind-member.js';
import { ensureHumanActor, planHumanActor } from '../actor-plan.js';

export interface TenantRequestInfo {
  /** Host header, may include a port. */
  host: string;
  /** Value of the X-Tenant header, if any. */
  tenantHeader: string | null;
  dryRun?: boolean;
}

export interface ResolveIdentityDeps {
  workspaces: WorkspaceRepository;
  ids: IdGenerator;
  tenantDomains: TenantDomainRepository;
  tenantAccess: TenantAccessReader;
  tenants: TenantRepository;
  members: MemberRepository;
  clock: Clock;
  /** e.g. "localhost" in dev, "tasks.example.com" in prod. */
  baseDomain: string;
}

const stripPort = (host: string): string => host.split(':')[0] ?? host;
const workspaceNotFoundMessage = (slug: string): string =>
  `No tenant "${slug}" or you do not have access to it`;

/**
 * Tenant resolution order (PRD §3.4):
 *  1. exact custom-domain match in tenant_domains,
 *  2. subdomain of the base domain (subdomain = tenant slug),
 *  3. X-Tenant header (CLI and other non-browser clients on the base domain).
 * A request on the bare base domain with no header yields a tenant-less identity.
 */
export const resolveIdentity = async (
  user: AuthenticatedUser | null,
  request: TenantRequestInfo,
  deps: ResolveIdentityDeps,
): Promise<Result<Identity, AppError>> => {
  if (!user) return err(unauthorized());

  const tenant = await resolveTenant(request, deps);
  if (!tenant.ok) return tenant;

  const base: Identity = {
    userId: user.userId,
    email: user.email,
    name: user.name,
    emailVerified: user.emailVerified,
    tenantId: null,
    tenantSlug: null,
    tenantName: null,
    staffRole: null,
    memberId: null,
  };

  if (user.apiToken) return resolveTokenIdentity(base, user.apiToken, tenant.value, deps);
  if (!tenant.value) return ok(base);

  const staffGrant = await deps.tenantAccess.findStaffGrant(user.userId, { tenantId: tenant.value.tenant.id });
  // US-026: a member provisioned with a null userId is claimed on this first
  // authenticated resolution (magic link, social, any method), so an
  // already-bound account short-circuits before the bind read.
  const member =
    (await deps.tenantAccess.findMember(user.userId, tenant.value.tenant.id)) ??
    (request.dryRun ? null : await bindMemberOnSignIn(
      { tenantId: tenant.value.tenant.id, userId: user.userId, email: user.email, emailVerified: user.emailVerified },
      deps,
    ));

  if (!staffGrant && !member) {
    return tenant.value.source === 'custom-domain'
      ? err(forbidden('You do not have access to this tenant'))
      : err(workspaceNotFound(workspaceNotFoundMessage(tenant.value.tenant.slug)));
  }

  const actor = request.dryRun
    ? ok((await deps.workspaces.findActor(tenant.value.tenant.id, user.userId)) ?? planHumanActor(tenant.value.tenant.id, user, deps.ids).result)
    : await ensureHumanActor(tenant.value.tenant.id, user, deps);
  if (!actor.ok) return actor;
  return ok({
    ...base,
    actor: actor.value,
    tenantId: tenant.value.tenant.id,
    tenantSlug: tenant.value.tenant.slug,
    tenantName: tenant.value.tenant.name,
    staffRole: staffGrant?.staffRole ?? null,
    memberId: member?.id ?? null,
    ...(user.authenticatedAt === undefined ? {} : { authenticatedAt: user.authenticatedAt }),
  });
};

type TenantSource = 'custom-domain' | 'slug';

const resolveTokenIdentity = async (
  base: Identity,
  grant: ApiTokenGrant,
  resolved: { tenant: Tenant; source: TenantSource } | null,
  deps: ResolveIdentityDeps,
): Promise<Result<Identity, AppError>> => {
  if (resolved !== null && resolved.tenant.id !== grant.tenantId) {
    return resolved.source === 'custom-domain'
      ? err(forbidden('You do not have access to this tenant'))
      : err(workspaceNotFound(workspaceNotFoundMessage(resolved.tenant.slug)));
  }
  const tenant = resolved?.tenant ?? (await deps.tenants.findById(grant.tenantId));
  if (tenant === null) return err(unauthorized());
  const staffGrant = await deps.tenantAccess.findStaffGrant(base.userId, { tenantId: tenant.id });
  const member = await deps.tenantAccess.findMember(base.userId, tenant.id);
  if (!staffGrant && !member) return err(unauthorized());
  return ok({
    ...base,
    actor: grant.actor,
    tenantId: tenant.id,
    tenantSlug: tenant.slug,
    tenantName: tenant.name,
    staffRole: staffGrant?.staffRole ?? null,
    memberId: member?.id ?? null,
    scopes: grant.scopes,
    projectAccess: grant.projectAccess,
    apiTokenId: grant.tokenId,
  });
};

const resolveTenant = async (
  request: TenantRequestInfo,
  deps: ResolveIdentityDeps,
): Promise<Result<{ tenant: Tenant; source: TenantSource } | null, AppError>> => {
  const host = stripPort(request.host).toLowerCase();

  const customDomain = await deps.tenantDomains.findByDomain(host);
  if (customDomain) {
    const tenant = await deps.tenants.findById(customDomain.tenantId);
    return tenant ? ok({ tenant, source: 'custom-domain' }) : err(workspaceNotFound('Tenant domain is not attached'));
  }

  const slug = subdomainOf(host, deps.baseDomain) ?? request.tenantHeader?.toLowerCase() ?? null;
  if (!slug) return ok(null);

  const tenant = await deps.tenants.findBySlug(slug);
  return tenant ? ok({ tenant, source: 'slug' }) : err(workspaceNotFound(workspaceNotFoundMessage(slug)));
};

const subdomainOf = (host: string, baseDomain: string): string | null => {
  if (host === baseDomain) return null;
  if (!host.endsWith(`.${baseDomain}`)) return null;
  const sub = host.slice(0, -(baseDomain.length + 1));
  // Nested subdomains (a.b.localhost) are not tenant slugs.
  if (sub.includes('.')) return null;
  return sub;
};
