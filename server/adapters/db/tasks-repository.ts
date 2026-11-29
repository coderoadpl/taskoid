import { z } from 'zod';
import { labelSchema, taskSchema } from '@taskoid/domain';
import { labelRecord } from './label-storage.js';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { TaskRepository } from '#core/index.js';
import type { Db } from './client.js';
import { tasks } from './schema.js';
import { readTaskRow, taskRecord } from './task-storage.js';
import { readTaskRelations } from './task-relation-storage.js';

export const createTaskRepository = (db: Db): TaskRepository => ({
  relations: readTaskRelations(db),
  find: async (tenantId, key) => {
    const rows = await db.select({ task: taskRecord, labels: sql`COALESCE((SELECT jsonb_agg(label) FROM (SELECT ${labelRecord} AS label FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND id IN (SELECT jsonb_array_elements_text(tasks.label_ids)::uuid)) l), '[]'::jsonb)` })
      .from(tasks).where(and(eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt), 'id' in key ? eq(tasks.id, key.id) : eq(tasks.ref, key.ref))).limit(1);
    return rows[0] ? z.object({ task: taskSchema, labels: z.array(labelSchema) }).parse(rows[0]) : null;
  },
  listPageByTenant: async (tenantId, page) => {
    const rows = await db.select().from(tasks).where(and(
      eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt),
      page.allowedProjectIds === undefined ? undefined : inArray(tasks.projectId, page.allowedProjectIds),
      page.projectId ? eq(tasks.projectId, page.projectId) : undefined,
      page.statusId ? eq(tasks.statusId, page.statusId) : undefined,
      page.labelId ? sql`${tasks.labelIds} @> ${JSON.stringify([page.labelId])}::jsonb` : undefined,
      page.epicId ? eq(tasks.epicId, page.epicId) : undefined,
      page.after === null ? undefined : sql`(date_trunc('milliseconds', ${tasks.createdAt}), ${tasks.id}) > (${page.after.createdAt}::timestamptz, ${page.after.id}::uuid)`,
    )).orderBy(sql`date_trunc('milliseconds', ${tasks.createdAt})`, asc(tasks.id)).limit(page.limit + 1);
    const items = rows.slice(0, page.limit).map(readTaskRow);
    const last = items.at(-1);
    return { items, next: rows.length > page.limit && last ? { createdAt: last.createdAt, id: last.id } : null };
  },
});
