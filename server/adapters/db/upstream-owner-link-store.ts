import { and, eq } from 'drizzle-orm';

import type { IdGenerator, UpstreamOwnerLinkStore } from '#core/index.js';

import type { Db } from './client.js';
import { account, tenantAdmins, tenantDomains, tenants, user } from './schema.js';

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
    if (change.link === 'created') {
      const written = await db
        .insert(account)
        .values({ id: ids.nextId(), accountId: target.subject, providerId, userId: target.userId })
        .onConflictDoNothing({ target: [account.providerId, account.accountId] })
        .returning({ id: account.id });
      if (written.length === 0) return;
    }
    if (change.host === 'created') {
      await db
        .insert(tenantDomains)
        .values({ id: ids.nextId(), tenantId, domain: target.host, kind: 'custom', verified: true })
        .onConflictDoNothing({ target: tenantDomains.domain });
    }
    if (change.host === 'verified') {
      await db
        .update(tenantDomains)
        .set({ verified: true })
        .where(and(eq(tenantDomains.tenantId, tenantId), eq(tenantDomains.domain, target.host)));
    }
  },
});
