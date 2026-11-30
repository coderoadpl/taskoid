import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { commentSchema } from '@taskoid/domain';
import type { CommentRepository } from '#core/index.js';
import type { Db } from './client.js';
import { comments, tasks } from './schema.js';

export const createCommentRepository = (db: Db): CommentRepository => ({
  listByTask: async (tenantId, taskId, projectId, page) => {
    const { after, limit } = page;
    const rows = await db.select({ comment: comments }).from(comments)
      .innerJoin(tasks, and(eq(tasks.id, comments.taskId), eq(tasks.tenantId, comments.tenantId), eq(tasks.projectId, projectId), isNull(tasks.deletedAt)))
      .where(and(eq(comments.tenantId, tenantId), eq(comments.taskId, taskId), isNull(comments.deletedAt),
        after === null ? undefined : sql`(${comments.createdAt}, ${comments.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`))
      .orderBy(asc(comments.createdAt), asc(comments.id)).limit(limit + 1);
    const items = rows.slice(0, limit).map(({ comment }) => commentSchema.parse({ ...comment, createdAt: comment.createdAt.toISOString(),
      editedAt: comment.editedAt?.toISOString() ?? null, deletedAt: null }));
    const last = items.at(-1);
    return { items, next: rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null };
  },
});
