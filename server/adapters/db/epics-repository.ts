import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { epicSchema, statusCategorySchema } from '@taskoid/domain';
import type { EpicRepository } from '#core/index.js';
import type { Db } from './client.js';
import { epicRecord } from './epic-storage.js';

const epicRowsSchema = z.object({ rows: z.array(z.object({ epic: epicSchema })) });
const bucketRowsSchema = z.object({ rows: z.array(z.object({
  epicId: z.uuid(), root: z.boolean(), statusCategory: statusCategorySchema, pointsScheme: z.boolean(), count: z.number().int(), estimate: z.number(), unestimated: z.number().int(),
})) });

export const createEpicRepository = (db: Db): EpicRepository => ({
  list: async (tenantId, page) => epicRowsSchema.parse(await db.execute(sql`SELECT ${epicRecord} AS epic FROM epics
    WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND ${page.state === undefined ? sql`true` : sql`state = ${page.state}`}
      AND ${page.after === null ? sql`true` : sql`(rank, id) > (${page.after.rank} COLLATE "C", ${page.after.id}::uuid)`}
    ORDER BY rank, id LIMIT ${page.limit}`)).rows.map(({ epic }) => epic),
  find: async (tenantId, key) => epicRowsSchema.parse(await db.execute(sql`SELECT ${epicRecord} AS epic FROM epics
    WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND ${'id' in key ? sql`id = ${key.id}::uuid` : sql`ref_number = ${key.refNumber}`} LIMIT 1`)).rows[0]?.epic ?? null,
  progress: async (tenantId, epicIds, projectIds) => bucketRowsSchema.parse(await db.execute(sql`SELECT t.epic_id AS "epicId", t.parent_id IS NULL AS root,
      t.status_category AS "statusCategory", p.estimate_scheme = 'points' AS "pointsScheme", count(*)::integer AS count,
      COALESCE(sum(t.estimate), 0)::double precision AS estimate, (count(*) FILTER (WHERE t.estimate IS NULL))::integer AS unestimated
    FROM tasks t JOIN projects p ON p.id = t.project_id AND p.tenant_id = t.tenant_id
    WHERE t.tenant_id=${tenantId} AND t.deleted_at IS NULL AND p.deleted_at IS NULL AND t.parent_id IS NULL
      AND t.epic_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(epicIds)}::jsonb))
      AND ${projectIds === null ? sql`true` : sql`t.project_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(projectIds)}::jsonb))`}
    GROUP BY 1, 2, 3, 4`)).rows,
});
