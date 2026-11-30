import { and, asc, desc, eq, exists, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { auditEventSchema } from '@taskoid/domain';
import type { AuditRepository } from '#core/index.js';
import type { Db } from './client.js';
import { auditEvents, comments, tasks } from './schema.js';

const readEvent = (row: typeof auditEvents.$inferSelect) => auditEventSchema.parse({ ...row, seq: row.seq.toString(), at: row.at.toISOString() });

const publicIdAlphabet = '0123456789abcdefghjkmnpqrstvwxyz';
const publicIdHexHalf = (start: number, length: number, firstBit: number) => {
  const digits = Array.from({ length }, (_, offset) => sql`
    (strpos(${publicIdAlphabet}, substr(${auditEvents.entityId}, ${start + offset}, 1)) - 1)::bit(5)`);
  return sql`lpad(to_hex(substring(${sql.join(digits, sql` || `)} from ${firstBit} for 64)::bit(64)::bigint), 16, '0')`;
};
const commentEntityUuid = sql`CASE WHEN ${auditEvents.entityId} ~ ${`^cmt_[0-7][${publicIdAlphabet}]{25}$`}
  THEN (${publicIdHexHalf(5, 14, 3)} || ${publicIdHexHalf(18, 13, 2)})::uuid END`;

export const createAuditRepository = (db: Db): AuditRepository => ({
  list: async (tenantId, after, limit, projectIds) => {
    const nonComment = ne(auditEvents.entityType, 'comment');
    const visible = projectIds?.length === 0 ? nonComment : or(nonComment, exists(db.select({ id: comments.id }).from(comments)
      .innerJoin(tasks, and(eq(tasks.tenantId, comments.tenantId), eq(tasks.id, comments.taskId)))
      .where(and(eq(comments.tenantId, tenantId), eq(comments.id, commentEntityUuid), isNull(tasks.deletedAt),
        projectIds === undefined ? undefined : inArray(tasks.projectId, projectIds)))));
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), gt(auditEvents.seq, BigInt(after)), visible))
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
  caused: async (tenantId, causeEventId, entityIds) => {
    if (entityIds.length === 0) return [];
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), inArray(auditEvents.entityId, [...entityIds]), eq(auditEvents.causeEventId, causeEventId)));
    return rows.map(readEvent);
  },
});
