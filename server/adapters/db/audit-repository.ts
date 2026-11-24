import { and, asc, desc, eq, gt } from 'drizzle-orm';
import { auditEventSchema } from '@taskoid/domain';
import type { AuditRepository } from '#core/index.js';
import type { Db } from './client.js';
import { auditEvents } from './schema.js';

const readEvent = (row: typeof auditEvents.$inferSelect) => auditEventSchema.parse({ ...row, seq: row.seq.toString(), at: row.at.toISOString() });

export const createAuditRepository = (db: Db): AuditRepository => ({
  list: async (tenantId, after, limit) => {
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), gt(auditEvents.seq, BigInt(after))))
      .orderBy(asc(auditEvents.seq)).limit(limit);
    return rows.map(readEvent);
  },
  find: async (tenantId, id) => {
    const rows = await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.id, id))).limit(1);
    return rows[0] ? readEvent(rows[0]) : null;
  },
  latestFor: async (tenantId, entityId) => {
    const rows = await db.select({ id: auditEvents.id }).from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityId, entityId))).orderBy(desc(auditEvents.seq)).limit(1);
    return rows[0]?.id ?? null;
  },
});
