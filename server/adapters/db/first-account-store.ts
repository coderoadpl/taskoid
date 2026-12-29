import { and, count, eq, isNull, sql } from 'drizzle-orm';

import type { FirstAccountStore } from '#core/index.js';

import type { Db } from './client.js';
import { actors, auditEvents, tenantAdmins, tenantDomains, tenants, user } from './schema.js';
import { applyWorkspaceProvision } from './workspace-repository.js';

const countRows = async (db: Db): Promise<{ users: number; workspaces: number }> => {
  const [users] = await db.select({ total: count() }).from(user);
  const [workspaces] = await db.select({ total: count() }).from(tenants);
  return { users: users?.total ?? 0, workspaces: workspaces?.total ?? 0 };
};

export const createFirstAccountStore = (db: Db): FirstAccountStore => ({
  read: (marker) =>
    db.transaction(
      async (tx) => {
        const [provisioned] = await tx
          .select({
            userId: user.id,
            email: user.email,
            tenantId: tenants.id,
            workspaceId: tenants.publicId,
            workspaceSlug: tenants.slug,
          })
          .from(auditEvents)
          .innerJoin(tenants, eq(tenants.id, auditEvents.tenantId))
          .innerJoin(user, eq(user.id, auditEvents.actorUserId))
          .innerJoin(
            tenantAdmins,
            and(eq(tenantAdmins.tenantId, tenants.id), eq(tenantAdmins.userId, user.id), eq(tenantAdmins.role, 'owner')),
          )
          .innerJoin(
            actors,
            and(
              eq(actors.tenantId, tenants.id),
              eq(actors.userId, user.id),
              eq(actors.kind, 'human'),
              isNull(actors.disabledAt),
            ),
          )
          .where(
            and(
              eq(auditEvents.action, 'workspace.create'),
              eq(auditEvents.source, 'system'),
              eq(auditEvents.requestId, marker),
            ),
          )
          .limit(1);
        return { ...(await countRows(tx)), provisioned: provisioned ?? null };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    ),
  createIfEmpty: (account, plan) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`LOCK TABLE ${user}, ${tenants} IN SHARE ROW EXCLUSIVE MODE`);
      const { users, workspaces } = await countRows(tx);
      if (users > 0 || workspaces > 0) return;
      await tx.insert(user).values({ ...account, emailVerified: true });
      const applied = await applyWorkspaceProvision(tx, plan);
      if (!applied.ok) throw new Error(`The first workspace was not provisioned: ${applied.error.code}`);
    }),
});

/** The host the web app opens the workspace on: a bare base domain names no workspace by itself. */
export const createWorkspaceHostStore = (db: Db) => ({
  attach: ({ id, tenantId, host }: { id: string; tenantId: string; host: string }): Promise<boolean> =>
    db.transaction(async (tx) => {
      await tx
        .insert(tenantDomains)
        .values({ id, tenantId, domain: host, kind: 'custom', verified: true })
        .onConflictDoNothing({ target: tenantDomains.domain });
      const held = await tx
        .update(tenantDomains)
        .set({ verified: true })
        .where(and(eq(tenantDomains.domain, host), eq(tenantDomains.tenantId, tenantId)))
        .returning({ id: tenantDomains.id });
      return held.length > 0;
    }),
});
