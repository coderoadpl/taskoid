import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { relationTaskSchema, taskRelationSchema } from '@taskoid/domain';
import type { CatalogRow, PlannedWrite, ProjectCatalog, TaskRepository } from '#core/index.js';
import type { Db } from './client.js';

const relationRecord = sql`jsonb_build_object('id', r.id, 'workspaceId', r.workspace_id, 'kind', r.kind,
  'fromTaskId', r.from_task_id, 'toTaskId', r.to_task_id, 'createdByActorId', r.created_by_actor_id,
  'createdAt', to_char(r.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
const uuidList = (ids: readonly string[]) => sql`(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;

export const readTaskRelations = (db: Db): TaskRepository['relations'] => async (tenantId, taskIds, blockersOnly = false) => {
  if (taskIds.length === 0) return [];
  const workspace = sql`(SELECT public_id FROM tenants WHERE id = ${tenantId})`;
  const ids = uuidList(taskIds);
  const outgoing = blockersOnly ? sql`` : sql`UNION ALL
    SELECT r.*, r.from_task_id AS task_id, r.to_task_id AS other_id FROM task_relations r WHERE r.workspace_id = ${workspace} AND r.from_task_id IN ${ids}`;
  const result = await db.execute(sql`SELECT r.task_id AS "taskId", ${relationRecord} AS relation,
    jsonb_build_object('id', t.id, 'projectId', t.project_id, 'ref', t.ref, 'title', t.title, 'statusCategory', t.status_category) AS other
    FROM (
      SELECT r.*, r.to_task_id AS task_id, r.from_task_id AS other_id FROM task_relations r
      WHERE r.workspace_id = ${workspace} AND r.to_task_id IN ${ids}
      ${blockersOnly ? sql`AND r.kind = 'blocks'` : sql``}
      ${outgoing}
    ) r JOIN tasks t ON t.id = r.other_id AND t.tenant_id = ${tenantId} AND t.deleted_at IS NULL
    JOIN tasks origin ON origin.id = r.task_id AND origin.tenant_id = ${tenantId} AND origin.deleted_at IS NULL
    ORDER BY t.ref, r.id`);
  return z.object({ rows: z.array(z.object({ taskId: z.uuid(), relation: taskRelationSchema, other: relationTaskSchema })) }).parse(result).rows;
};

type RelationSelection = NonNullable<NonNullable<Parameters<ProjectCatalog['snapshot']>[1]>['relationWrite']>;
export const relationSelection = (tenantId: string, focus: RelationSelection | undefined) => {
  if (!focus) return sql`'[]'::jsonb AS relations, '[]'::jsonb AS "relationEndpoints"`;
  const refs = focus.keys.flatMap((key) => 'ref' in key ? [key.ref] : []);
  const ids = uuidList(focus.keys.flatMap((key) => 'id' in key ? [key.id] : []));
  const match = sql`(id IN ${ids} OR (deleted_at IS NULL AND ref IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(refs)}::jsonb))))`;
  const target = sql`SELECT id FROM tasks WHERE tenant_id = ${tenantId} AND ${match}`;
  const edgeId = focus.relationId ?? null;
  return sql`COALESCE((SELECT jsonb_agg(${relationRecord}) FROM task_relations r WHERE r.workspace_id = tenants.public_id
    AND (r.id = ${edgeId}::uuid OR r.from_task_id IN (${target}) OR r.to_task_id IN (${target}) ${focus.checkGraph ? sql`OR r.kind = 'blocks'` : sql``})), '[]'::jsonb) AS relations,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'projectId', project_id, 'ref', ref,
      'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) FROM tasks WHERE tenant_id = ${tenantId}
      AND (${match} OR id IN (SELECT from_task_id FROM task_relations WHERE workspace_id = tenants.public_id AND id = ${edgeId}::uuid
         UNION SELECT to_task_id FROM task_relations WHERE workspace_id = tenants.public_id AND id = ${edgeId}::uuid))), '[]'::jsonb) AS "relationEndpoints"`;
};

export const relationWrites = (plan: PlannedWrite<CatalogRow>) => {
  const rows = plan.rows.filter((row) => row.kind === 'task_relation');
  return sql`written_relation AS (
    INSERT INTO task_relations (id, workspace_id, kind, from_task_id, to_task_id, created_by_actor_id, created_at)
    SELECT r.id, r."workspaceId", r.kind, r."fromTaskId", r."toTaskId", r."createdByActorId", r."createdAt"
    FROM jsonb_to_recordset(${JSON.stringify(rows.filter((row) => row.operation !== 'delete').map((row) => row.value))}::jsonb)
      AS r(id uuid, "workspaceId" uuid, kind text, "fromTaskId" uuid, "toTaskId" uuid, "createdByActorId" uuid, "createdAt" timestamptz), eligible
    RETURNING id
  ), deleted_relation AS (
    DELETE FROM task_relations WHERE workspace_id = (SELECT public_id FROM tenants WHERE id = ${plan.tenantId})
      AND id IN ${uuidList(rows.filter((row) => row.operation === 'delete').map((row) => row.value.id))} AND EXISTS (SELECT 1 FROM eligible) RETURNING id
  ),`;
};
