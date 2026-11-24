import { and, asc, eq, gt, or, sql } from 'drizzle-orm';

import { __SINGULAR_CAMEL__Schema, type PageKey } from '@taskoid/domain';
import type { __SINGULAR_PASCAL__Repository } from '#core/index.js';

import { applyWrite } from './write-pipeline.js';
import type { Db } from './client.js';
import { __PLURAL_CAMEL__ } from './schema.js';

const after = (key: PageKey) => {
  const createdAt = new Date(key.createdAt);
  return or(gt(__PLURAL_CAMEL__.createdAt, createdAt), and(eq(__PLURAL_CAMEL__.createdAt, createdAt), gt(__PLURAL_CAMEL__.id, key.id)));
};

export const create__SINGULAR_PASCAL__Repository = (db: Db): __SINGULAR_PASCAL__Repository => ({
  listPageByTenant: async (tenantId, page) => {
    const rows = await db
      .select()
      .from(__PLURAL_CAMEL__)
      .where(page.after === null ? eq(__PLURAL_CAMEL__.tenantId, tenantId) : and(eq(__PLURAL_CAMEL__.tenantId, tenantId), after(page.after)))
      .orderBy(asc(__PLURAL_CAMEL__.createdAt), asc(__PLURAL_CAMEL__.id))
      .limit(page.limit + 1);
    const items = rows
      .slice(0, page.limit)
      .map((row) => __SINGULAR_CAMEL__Schema.parse({ ...row, createdAt: row.createdAt.toISOString() }));
    const last = items.at(-1);
    return {
      items,
      next: rows.length > page.limit && last !== undefined ? { createdAt: last.createdAt, id: last.id } : null,
    };
  },
  apply: (plan) => applyWrite(db, plan, sql`
    INSERT INTO __PLURAL_SNAKE__ (id, tenant_id, title, created_by, created_at)
    SELECT r.id::uuid, ${plan.tenantId}, r.title, r."createdBy", r."createdAt"::timestamptz
    FROM jsonb_to_recordset(${JSON.stringify(plan.rows)}::jsonb)
      AS r(id text, title text, "createdBy" text, "createdAt" text), eligible
    RETURNING id
  `),
});
