import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';

import type { IdGenerator, UpstreamOwnerLinkStore } from '#core/index.js';

import type { Db } from './client.js';
import { account, tenantAdmins, tenantDomains, tenants, user } from './schema.js';

const linkConflictSchema = z.object({
  code: z.literal('23505'),
  constraint: z.enum(['account_provider_subject_uidx', 'account_together_user_uidx', 'tenant_domains_domain_uidx']),
});

const isLinkConflict = (error: unknown): boolean =>
  linkConflictSchema.safeParse(error).success ||
  (error instanceof Error && error.cause !== undefined && isLinkConflict(error.cause));

export const createUpstreamOwnerLinkStore = (
  db: Db,
  { providerId, ids }: { providerId: string; ids: IdGenerator },
): UpstreamOwnerLinkStore => ({
  read: async (target) => {
    const [users, workspaces, subjectLinks, ownerLinks, hosts] = await Promise.all([
      db.select({ id: user.id }).from(user).where(eq(user.id, target.userId)),
      db.select({ id: tenants.id }).from(tenants).where(eq(tenants.publicId, target.workspaceId)),
      db
        .select({ userId: account.userId })
        .from(account)
        .where(and(eq(account.providerId, providerId), eq(account.accountId, target.subject))),
      db
        .select({ subject: account.accountId })
        .from(account)
        .where(and(eq(account.providerId, providerId), eq(account.userId, target.userId))),
      db
        .select({ tenantId: tenantDomains.tenantId, verified: tenantDomains.verified })
        .from(tenantDomains)
        .where(eq(tenantDomains.domain, target.host)),
    ]);
    const tenantId = workspaces[0]?.id ?? null;
    const ownerGrants =
      tenantId === null
        ? []
        : await db
            .select({ id: tenantAdmins.id })
            .from(tenantAdmins)
            .where(
              and(
                eq(tenantAdmins.tenantId, tenantId),
                eq(tenantAdmins.userId, target.userId),
                eq(tenantAdmins.role, 'owner'),
              ),
            );
    return {
      userExists: users.length > 0,
      tenantId,
      ownsWorkspace: ownerGrants.length > 0,
      subjectUserIds: subjectLinks.map((link) => link.userId),
      ownerSubjects: ownerLinks.map((link) => link.subject),
      host: hosts[0] ?? null,
    };
  },
  apply: async (target, tenantId, change) => {
    try {
      await db.execute(sql`
        WITH host_change AS (
          INSERT INTO tenant_domains (id, tenant_id, domain, kind, verified)
          SELECT ${ids.nextId()}, ${tenantId}, ${target.host}, 'custom', true WHERE ${change.host === 'created'}
          RETURNING id
        ), host_verified AS (
          UPDATE tenant_domains SET verified = true
          WHERE ${change.host === 'verified'} AND tenant_id = ${tenantId} AND domain = ${target.host}
          RETURNING id
        )
        INSERT INTO account (id, account_id, provider_id, user_id, updated_at)
        SELECT ${ids.nextId()}, ${target.subject}, ${providerId}, ${target.userId}, now()
        WHERE ${change.link === 'created'}
          AND (${change.host === 'unchanged'} OR EXISTS (SELECT 1 FROM host_change UNION ALL SELECT 1 FROM host_verified))
      `);
    } catch (error) {
      if (!isLinkConflict(error)) throw error;
    }
  },
});
