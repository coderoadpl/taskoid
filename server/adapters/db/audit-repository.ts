import { and, asc, desc, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { auditEventSchema, decodePublicId } from '@taskoid/domain';
import type { AuditRepository } from '#core/index.js';
import type { Db } from './client.js';
import { auditEvents, comments, tasks } from './schema.js';

const readEvent = (row: typeof auditEvents.$inferSelect) => auditEventSchema.parse({ ...row, seq: row.seq.toString(), at: row.at.toISOString() });

const commentId = (row: typeof auditEvents.$inferSelect) =>
  row.entityType === 'comment' ? decodePublicId('cmt', row.entityId) : null;

const visibleComments = async (db: Db, tenantId: string, ids: string[], projectIds: readonly string[] | undefined) => {
  if (ids.length === 0) return new Set<string>();
  // Trashed comments retain their audit trail while the parent task is live so deletion can be reverted.
  const rows = await db.select({ id: comments.id }).from(tasks)
    .innerJoin(comments, and(eq(comments.tenantId, tasks.tenantId), eq(comments.taskId, tasks.id)))
    .where(and(eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt), inArray(comments.id, ids),
      projectIds === undefined ? undefined : inArray(tasks.projectId, projectIds)));
  return new Set(rows.map(({ id }) => id));
};

export const createAuditRepository = (db: Db): AuditRepository => ({
  list: async (tenantId, after, limit, projectIds) => {
    const hideComments = projectIds?.length === 0;
    const batchSize = hideComments ? limit : Math.max(100, limit);
    const visible: ReturnType<typeof readEvent>[] = [];
    let cursor = BigInt(after);
    while (visible.length < limit) {
      const rows = await db.select().from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), gt(auditEvents.seq, cursor),
          hideComments ? ne(auditEvents.entityType, 'comment') : undefined))
        .orderBy(asc(auditEvents.seq)).limit(batchSize);
      const ids = rows.map(commentId).filter((id) => id !== null);
      const allowed = await visibleComments(db, tenantId, ids, projectIds);
      for (const row of rows) {
        const id = commentId(row);
        if (row.entityType !== 'comment' || (id !== null && allowed.has(id))) visible.push(readEvent(row));
        if (visible.length === limit) return visible;
      }
      const last = rows.at(-1);
      if (last === undefined || rows.length < batchSize) break;
      cursor = last.seq;
    }
    return visible;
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
