import type { Identity } from './identity.js';

/**
 * The capability model: one entry per aggregate action the tenant-scoped
 * use-cases perform. A use-case names its capability; `decide` answers whether a
 * principal holds it. The list is closed — a new use-case that names a
 * capability absent here does not typecheck, which is the intended nudge.
 */
export const CAPABILITIES = [
  'project:read',
  'project:create',
  'project:update',
  'project:archive',
  'project:delete',
  'status:read',
  'status:write',
  'section:read',
  'section:write',
  'workspace:read',
  'workspace:update',
  'todo:read',
  'label:read',
  'label:write',
  'epic:read',
  'epic:write',
  'epic:create',
  'task:read',
  'comment:read',
  'comment:create',
  'comment:update',
  'comment:delete',
  'worklog:read',
  'worklog:write',
  'audit:read',
  'change:read',
  'task:write',
  'task:update',
  'task:complete',
  'task:delete',
  'trash:read',
  'audit:revert',
  'todo:write',
  'card:read',
  'card:write',
  'member:read',
  'member:write',
  'member:remove',
  'member:export',
  'staff:read',
  'staff:grant',
  'staff:revoke',
  'domain:read',
  'domain:write',
  'tenant:create',
  'token:manage',
  'token:self-issue',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/**
 * The principal an identity acts as. The two staff roles are DISTINCT principals
 * (`owner`, `admin`) — FR-8 is the first capability where they diverge: only an
 * owner may grant/revoke admin access, while both share every collaborative and
 * customer-management capability. `member` is an end-customer membership (no
 * staff grant); a `visitor` is any authenticated identity with neither — no staff
 * grant and no membership, which is exactly the tenant-less identity (base
 * domain, no tenant selected).
 */
export const PRINCIPALS = ['owner', 'admin', 'member', 'visitor'] as const;

export type Principal = (typeof PRINCIPALS)[number];

export const TENANT_CREATION_MODES = ['open', 'staff', 'closed'] as const;

export type TenantCreationMode = (typeof TENANT_CREATION_MODES)[number];

export type Verdict = { allowed: true } | { allowed: false; reason: string };

export const principalOf = (identity: Identity): Principal => {
  if (identity.staffRole === 'owner') return 'owner';
  if (identity.staffRole === 'admin') return 'admin';
  if (identity.memberId !== null) return 'member';
  return 'visitor';
};

/**
 * The one mode-dependent grant row. `Record<TenantCreationMode, …>` makes it a
 * compile error to add a mode without deciding, here, who may create tenants
 * under it. `tenant:create` makes the caller owner: `open` grants tenant-less
 * visitor self-service, `staff` limits creation to existing owners/admins
 * across the instance, and `closed` grants it to nobody — the empty list is
 * denied by the ordinary default-deny rule, not a special case.
 */
const TENANT_CREATION_GRANTS: Record<TenantCreationMode, readonly Principal[]> = {
  open: ['owner', 'admin', 'visitor'],
  staff: ['owner', 'admin'],
  closed: [],
};

/**
 * The whole policy as data: a capability lists exactly the principals it is
 * granted to. Default-deny — a principal absent from the list is denied, there
 * is no wildcard-allow. The returned `Record<Capability, …>` makes it a compile
 * error to add a capability without deciding, here, who may exercise it.
 *
 * Baseline demo policy: staff (owner AND admin) get read+write on every
 * tenant-scoped aggregate; members are full collaborators on the boards (todos,
 * cards); tenant administration is not a member capability; `tenant:create` is
 * the mode-selected row above. (Listing one's own memberships is a self-scoped
 * read gated by authentication, not a capability — see §Authorization.)
 *
 * The `member:*` capabilities are STAFF-ONLY (owner+admin), deliberately not
 * granted to the `member` principal: members are the END CUSTOMERS this
 * aggregate is about, managed BY tenant staff, not editors of the customer roster
 * (PRD §3.4, FR-22 — owners/admins export and remove members). Granting a member
 * `member:read` would let one customer enumerate the tenant's customer list; the
 * self-scoped read a customer legitimately gets (their own profile) rides
 * `/api/me`, which carries no capability. `member:remove` is split from
 * `member:write` so a future policy can let admins edit profiles while reserving
 * destructive removal for owners without reopening the capability set.
 *
 * The `staff:*` capabilities are the FR-8 admin-grant surface — the first place
 * `owner` and `admin` diverge. `staff:read` (list the staff roster) is granted to
 * BOTH staff roles, but `staff:grant`/`staff:revoke` are OWNER-ONLY: an admin can
 * run the tenant but cannot mint or remove other staff. This is why staff is two
 * principals, not one — an `admin` in the list below is simply absent from the
 * grant/revoke rows, and default-deny does the rest.
 *
 * The `domain:*` capabilities are the FR custom-domain surface (US-019): reading
 * the tenant's attached domains is staff-readable (`owner+admin`), but attaching,
 * verifying and removing a domain are OWNER-ONLY (`domain:write`) — the same
 * owner/admin split as the staff-grant rows, since a custom domain is a
 * tenant-configuration change an admin runs the tenant without.
 */
export const grantsFor = (
  tenantCreationMode: TenantCreationMode,
): Record<Capability, readonly Principal[]> => ({
  'project:read': ['owner', 'admin', 'member'],
  'project:create': ['owner', 'admin', 'member'],
  'project:update': ['owner', 'admin', 'member'],
  'project:archive': ['owner', 'admin', 'member'],
  'project:delete': ['owner', 'admin', 'member'],
  'status:read': ['owner', 'admin', 'member'],
  'status:write': ['owner', 'admin', 'member'],
  'section:read': ['owner', 'admin', 'member'],
  'section:write': ['owner', 'admin', 'member'],
  'workspace:read': ['owner', 'admin', 'member'],
  'workspace:update': ['owner'],
  'todo:read': ['owner', 'admin', 'member'],
  'audit:read': ['owner', 'admin'],
  'change:read': ['owner', 'admin', 'member'],
  'label:read': ['owner', 'admin', 'member'],
  'label:write': ['owner', 'admin', 'member'],
  'epic:read': ['owner', 'admin', 'member'],
  'epic:write': ['owner', 'admin', 'member'],
  'epic:create': ['owner', 'admin', 'member'],
  'task:read': ['owner', 'admin', 'member'],
  'comment:read': ['owner', 'admin', 'member'],
  'comment:create': ['owner', 'admin', 'member'],
  'comment:update': ['owner', 'admin', 'member'],
  'comment:delete': ['owner', 'admin', 'member'],
  'worklog:read': ['owner', 'admin', 'member'],
  'worklog:write': ['owner', 'admin', 'member'],
  'task:write': ['owner', 'admin', 'member'],
  'task:update': ['owner', 'admin', 'member'],
  'task:complete': ['owner', 'admin', 'member'],
  'task:delete': ['owner', 'admin', 'member'],
  'trash:read': ['owner', 'admin', 'member'],
  'audit:revert': ['owner', 'admin', 'member'],
  'todo:write': ['owner', 'admin', 'member'],
  'card:read': ['owner', 'admin', 'member'],
  'card:write': ['owner', 'admin', 'member'],
  'member:read': ['owner', 'admin'],
  'member:write': ['owner', 'admin'],
  'member:remove': ['owner', 'admin'],
  'member:export': ['owner', 'admin'],
  'staff:read': ['owner', 'admin'],
  'staff:grant': ['owner'],
  'staff:revoke': ['owner'],
  'domain:read': ['owner', 'admin'],
  'domain:write': ['owner'],
  'tenant:create': TENANT_CREATION_GRANTS[tenantCreationMode],
  'token:manage': ['owner', 'admin', 'member'],
  'token:self-issue': ['owner', 'admin', 'member'],
});

/**
 * Capabilities that additionally require a verified email address (owner
 * decision 2026-08-02, "soft verification"). Everything else works the moment an
 * account exists — unverified sign-in, boards, todos, membership — so the only
 * thing an unconfirmed address cannot do is mint a new tenant, the one action
 * that creates a durable instance-level object under an address nobody proved.
 * Keeping it here rather than in the use-case means the same rule answers both
 * the `authorize` gate and the reported `canCreateTenant` verdict.
 */
const VERIFIED_EMAIL_CAPABILITIES: readonly Capability[] = ['tenant:create'];

export const decide = (
  identity: Identity,
  capability: Capability,
  tenantCreationMode: TenantCreationMode,
): Verdict => {
  if (capability === 'workspace:update' && identity.actor?.kind !== 'human') {
    return { allowed: false, reason: 'Workspace settings require a human session' };
  }
  if (capability === 'token:manage' && identity.scopes !== undefined) {
    return { allowed: false, reason: 'Token management requires a human session' };
  }
  const principal = principalOf(identity);
  if (!grantsFor(tenantCreationMode)[capability].includes(principal)) {
    return { allowed: false, reason: `${capability} is not permitted for ${principal}` };
  }
  return VERIFIED_EMAIL_CAPABILITIES.includes(capability) && !identity.emailVerified
    ? { allowed: false, reason: `${capability} requires a verified email address` }
    : { allowed: true };
};
