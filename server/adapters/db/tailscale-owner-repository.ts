import { and, eq, isNull, ne, notExists } from 'drizzle-orm';
import { actorSchema, type Actor } from '@taskoid/domain';
import type { TailscaleOwnerReader } from '#core/tailscale-owner-port.js';
import type { Db } from './client.js';
import { actors, members, tenantAdmins, tenantDomains, tenants, user } from './schema.js';

const parseActor = (row: typeof actors.$inferSelect): Actor =>
  actorSchema.parse({ ...row, disabledAt: row.disabledAt?.toISOString() ?? null });

export const createTailscaleOwnerReader = (db: Db): TailscaleOwnerReader => ({
  findOwner: async (workspaceId, userId, host) => {
    const mismatchedDomain = db.select({ id: tenantDomains.id }).from(tenantDomains)
      .where(and(eq(tenantDomains.domain, host), ne(tenantDomains.tenantId, tenants.id)));
    const [row] = await db.select({
      userId: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified,
      tenantId: tenants.id, tenantSlug: tenants.slug, tenantName: tenants.name, memberId: members.id, actor: actors,
    }).from(tenants)
      .innerJoin(tenantAdmins, and(eq(tenantAdmins.tenantId, tenants.id), eq(tenantAdmins.userId, userId), eq(tenantAdmins.role, 'owner')))
      .innerJoin(user, eq(user.id, tenantAdmins.userId))
      .innerJoin(actors, and(eq(actors.tenantId, tenants.id), eq(actors.userId, user.id), eq(actors.kind, 'human'), isNull(actors.disabledAt)))
      .leftJoin(members, and(eq(members.tenantId, tenants.id), eq(members.userId, user.id)))
      .where(and(eq(tenants.publicId, workspaceId), notExists(mismatchedDomain)));
    return row ? { ...row, staffRole: 'owner', actor: parseActor(row.actor) } : null;
  },
  findAgent: async (tenantId, kind, host) => {
    const [row] = await db.select().from(actors).where(and(eq(actors.tenantId, tenantId),
      eq(actors.kind, 'agent'), eq(actors.agentKind, kind), eq(actors.hostLabel, host), isNull(actors.disabledAt)));
    return row ? parseActor(row) : null;
  },
});
