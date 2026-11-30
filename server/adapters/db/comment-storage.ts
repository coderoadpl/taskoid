import { sql } from 'drizzle-orm';
import type { CatalogRow, PlannedWrite } from '#core/index.js';

const iso = (column: string) => sql`to_char(${sql.raw(column)} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
export const commentSelection = (tenantId: string, id: string | undefined, taskKey: { id: string } | { ref: string } | undefined) => {
  const condition = taskKey === undefined ? sql`id = (SELECT task_id FROM comments WHERE tenant_id = ${tenantId} AND id = ${id ?? null}::uuid)`
    : 'id' in taskKey ? sql`id = ${taskKey.id}::uuid` : sql`ref = ${taskKey.ref}`;
  return sql`
    (SELECT jsonb_build_object('id', id, 'projectId', project_id) FROM tasks WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${condition}) AS "commentTask",
    (SELECT jsonb_build_object('id', id, 'tenantId', tenant_id, 'taskId', task_id, 'kind', kind, 'body', body, 'authorActorId', author_actor_id,
      'createdAt', ${iso('created_at')}, 'editedAt', ${iso('edited_at')}, 'deletedAt', ${iso('deleted_at')}, 'version', version)
      FROM comments WHERE tenant_id = ${tenantId} AND id = ${id ?? null}::uuid) AS comment`;
};

export const commentWrites = (plan: PlannedWrite<CatalogRow>) => sql`
  written_comment AS (
    INSERT INTO comments (id, tenant_id, task_id, kind, body, author_actor_id, created_at, edited_at, deleted_at, version)
    SELECT r.id, ${plan.tenantId}, r."taskId", r.kind, r.body, r."authorActorId", r."createdAt", r."editedAt", r."deletedAt", r.version
    FROM jsonb_to_recordset(${JSON.stringify(plan.rows.flatMap((row) => row.kind === 'comment' ? [row.value] : []))}::jsonb)
      AS r(id uuid, "taskId" uuid, kind text, body text, "authorActorId" uuid, "createdAt" timestamptz, "editedAt" timestamptz, "deletedAt" timestamptz, version integer), eligible
    ON CONFLICT (id) DO UPDATE SET body=EXCLUDED.body, edited_at=EXCLUDED.edited_at, deleted_at=EXCLUDED.deleted_at, version=EXCLUDED.version
    WHERE comments.tenant_id=EXCLUDED.tenant_id AND comments.task_id=EXCLUDED.task_id RETURNING id
  ),`;
