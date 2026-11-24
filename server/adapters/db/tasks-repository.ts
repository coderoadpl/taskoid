import { and, asc, eq, gt, or, sql } from 'drizzle-orm';

import { taskSchema, type PageKey } from '@taskoid/domain';
import type { TaskRepository } from '#core/index.js';

import { applyWrite } from './write-pipeline.js';
import type { Db } from './client.js';
import { tasks } from './schema.js';

const after = (key: PageKey) => {
  const createdAt = new Date(key.createdAt);
  return or(gt(tasks.createdAt, createdAt), and(eq(tasks.createdAt, createdAt), gt(tasks.id, key.id)));
};

export const createTaskRepository = (db: Db): TaskRepository => ({
  listPageByTenant: async (tenantId, page) => {
    const rows = await db
      .select()
      .from(tasks)
      .where(page.after === null ? eq(tasks.tenantId, tenantId) : and(eq(tasks.tenantId, tenantId), after(page.after)))
      .orderBy(asc(tasks.createdAt), asc(tasks.id))
      .limit(page.limit + 1);
    const items = rows
      .slice(0, page.limit)
      .map((row) => taskSchema.parse({ ...row, createdAt: row.createdAt.toISOString() }));
    const last = items.at(-1);
    return {
      items,
      next: rows.length > page.limit && last !== undefined ? { createdAt: last.createdAt, id: last.id } : null,
    };
  },
  apply: (plan) => applyWrite(db, plan, sql`
    INSERT INTO tasks (id, tenant_id, title, created_by, created_at)
    SELECT r.id::uuid, ${plan.tenantId}, r.title, r."createdBy", r."createdAt"::timestamptz
    FROM jsonb_to_recordset(${JSON.stringify(plan.rows)}::jsonb)
      AS r(id text, title text, "createdBy" text, "createdAt" text), eligible
    RETURNING id
  `),
});
