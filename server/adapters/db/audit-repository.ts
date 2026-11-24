import { and, asc, eq, gt } from 'drizzle-orm';
import { auditEventSchema } from '@taskoid/domain';
import type { AuditRepository } from '#core/index.js';
import type { Db } from './client.js';
import { auditEvents } from './schema.js';

export const createAuditRepository = (db: Db): AuditRepository => ({
  list: async (tenantId, after, limit) => {
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), gt(auditEvents.seq, BigInt(after))))
      .orderBy(asc(auditEvents.seq)).limit(limit);
    return rows.map((row) => auditEventSchema.parse({ ...row, seq: row.seq.toString(), at: row.at.toISOString() }));
  },
});
