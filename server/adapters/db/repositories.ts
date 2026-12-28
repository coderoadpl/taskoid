import { applyWorkspaceProvision } from './workspace-repository.js';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import { appError, err, ok, memberSchema, staffRoleSchema, type Membership, type StaffRole } from '@taskoid/domain';
import type {
  HealthPort,
  TenantAccessReader,
  TenantDomainRepository,
  TenantRepository,
  TodoRepository,
} from '#core/index.js';

import type { Db } from './client.js';
import { createMigrationStatusReader } from './migration-status.js';
import { members, tenantAdmins, tenantDomains, tenants, todos } from './schema.js';

const parseStaffRole = (raw: string): StaffRole | null => {
  const parsed = staffRoleSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
};

export const createTodoRepository = (db: Db): TodoRepository => ({
  listByTenant: async (tenantId) =>
    db.select().from(todos).where(eq(todos.tenantId, tenantId)).orderBy(asc(todos.createdAt)),
  create: async (todo) => {
    await db.insert(todos).values(todo);
  },
});

export const createTenantDomainRepository = (db: Db): TenantDomainRepository => ({
  findByDomain: async (domain) => {
    const rows = await db
      .select()
      .from(tenantDomains)
      .where(and(eq(tenantDomains.domain, domain), eq(tenantDomains.verified, true)))
      .limit(1);
    return rows[0] ?? null;
  },
  listVerifiedDomains: async () =>
    db.select().from(tenantDomains).where(eq(tenantDomains.verified, true)),
  listByTenant: async (tenantId) =>
    db
      .select()
      .from(tenantDomains)
      .where(eq(tenantDomains.tenantId, tenantId))
      .orderBy(asc(tenantDomains.domain)),
  findAnyByDomain: async (domain) => {
    const rows = await db
      .select()
      .from(tenantDomains)
      .where(eq(tenantDomains.domain, domain))
      .limit(1);
    return rows[0] ?? null;
  },
  findByTenantAndDomain: async (tenantId, domain) => {
    const rows = await db
      .select()
      .from(tenantDomains)
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.domain, domain)))
      .limit(1);
    return rows[0] ?? null;
  },
  add: async (input) => {
    await db.insert(tenantDomains).values(input);
    return input;
  },
  setVerified: async (tenantId, domain, verified) => {
    const rows = await db
      .update(tenantDomains)
      .set({ verified })
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.domain, domain)))
      .returning();
    return rows[0] ?? null;
  },
  removeByTenantAndDomain: async (tenantId, domain) => {
    const removed = await db
      .delete(tenantDomains)
      .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.domain, domain)))
      .returning({ id: tenantDomains.id });
    return removed.length;
  },
});

const workspaceNameConflictSchema = z.object({
  code: z.literal('23505'),
  constraint: z.enum(['tenant_domains_domain_uidx', 'tenants_slug_unique', 'tenants_slug_uidx']),
});

export const createTenantRepository = (db: Db): TenantRepository => ({
  findById: async (tenantId) => {
    const rows = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return rows[0] ?? null;
  },
  findBySlug: async (slug) => {
    const rows = await db.select().from(tenants).where(eq(tenants.slug, slug)).limit(1);
    return rows[0] ?? null;
  },
  // MUST-ATOMIC (§Transactions): one single-statement CTE inserts the tenant and
  // its founding owner grant in a single database round-trip, identical on
  // node-postgres and neon-http (no multi-statement transaction needed). A tenant
  // therefore never exists without an owner, even under a mid-operation failure.
  createTenantWithOwner: async (input) => {
    try {
      const applied = await applyWorkspaceProvision(db, input.plan);
      return applied.ok ? ok({ id: input.tenant.id, slug: input.tenant.slug, name: input.tenant.name }) : applied;
    } catch (error) {
      const conflict = workspaceNameConflictSchema.safeParse(error instanceof Error && error.cause ? error.cause : error);
      if (conflict.success) return err(appError('conflict', 'Workspace slug or managed domain is already in use'));
      throw error;
    }
  },
  // Tenant-scoped delete; admins/members/todos/cards/domains cascade via their
  // ON DELETE CASCADE tenant FKs, so no explicit child deletes are needed.
  deleteTenant: async (tenantId) => {
    await db.delete(tenants).where(eq(tenants.id, tenantId));
  },
});

export const createTenantAccessReader = (db: Db): TenantAccessReader => {
  const baseQuery = () =>
    db
      .select({
        id: tenants.id,
        slug: tenants.slug,
        name: tenants.name,
        staffRole: tenantAdmins.role,
      })
      .from(tenantAdmins)
      .innerJoin(tenants, eq(tenantAdmins.tenantId, tenants.id))
      .orderBy(asc(tenants.name), asc(tenants.id))
      .$dynamic();

  const toMembership = (row: {
    id: string;
    slug: string;
    name: string;
    staffRole: string;
  }): Membership | null => {
    const staffRole = parseStaffRole(row.staffRole);
    return staffRole ? { tenant: { id: row.id, slug: row.slug, name: row.name }, staffRole } : null;
  };

  return {
    listTenantCreationGrants: async (userId) => {
      const rows = await baseQuery().where(and(eq(tenantAdmins.userId, userId), eq(tenantAdmins.automaticPersonalOwner, false)));
      return rows.flatMap((row) => { const membership = toMembership(row); return membership ? [membership] : []; });
    },
    listTenantsForStaff: async (userId) => {
      const rows = await baseQuery().where(eq(tenantAdmins.userId, userId));
      const memberships: Membership[] = [];
      for (const row of rows) {
        const membership = toMembership(row);
        if (membership) memberships.push(membership);
      }
      return memberships;
    },
    findStaffGrant: async (userId, lookup) => {
      const tenantCondition =
        'tenantId' in lookup ? eq(tenants.id, lookup.tenantId) : eq(tenants.slug, lookup.tenantSlug);
      const rows = await baseQuery()
        .where(and(eq(tenantAdmins.userId, userId), tenantCondition))
        .limit(1);
      const row = rows[0];
      return row ? toMembership(row) : null;
    },
    findMember: async (userId, tenantId) => {
      const rows = await db
        .select()
        .from(members)
        .where(and(eq(members.userId, userId), eq(members.tenantId, tenantId)))
        .limit(1);
      // Parse at the boundary: the marketing_consents jsonb stores an untyped
      // channel string that the domain schema narrows to MarketingChannel.
      return rows[0] ? memberSchema.parse(rows[0]) : null;
    },
  };
};

export const createHealthPort = (db: Db, migrationsSchema: string): HealthPort => ({
  pingDatabase: async () => {
    try {
      await db.execute(sql`select 1`);
      return true;
    } catch {
      return false;
    }
  },
  migrationStatus: createMigrationStatusReader(db, migrationsSchema),
});
