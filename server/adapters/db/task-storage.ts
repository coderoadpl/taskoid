import { sql, type SQL } from 'drizzle-orm';
import { taskSchema } from '@taskoid/domain';
import type { CatalogRow, PlannedWrite } from '#core/index.js';

// Rows written before date specs refused ISO year 0000 still hold it; PostgreSQL only reads that year as 1 BC.
export const yearZeroAsBc = (text: SQL) => sql`regexp_replace(${text}, '^0000(-.*)$', ${'0001\\1 BC'})`;

export const taskRecord = sql`jsonb_build_object('id', id ,'tenantId', tenant_id ,'title', title ,'createdBy', created_by ,'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ,'workspaceId', workspace_id ,'projectId', project_id ,'statusId', status_id ,'statusCategory', status_category ,'sectionId', section_id ,'parentId', parent_id ,'ref', ref ,'description', description ,'priority', priority ,'labelIds', label_ids ,'due', due ,'deadline', deadline ,'start', start ,'durationMinutes', duration_minutes ,'estimate', estimate ,'blocked', blocked ,'blockedReason', blocked_reason ,'assigneeActorId', assignee_actor_id ,'externalRefs', external_refs ,'rank', rank ,'createdByActorId', created_by_actor_id ,'updatedByActorId', updated_by_actor_id ,'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ,'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ,'completedAt', to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ,'cancelledAt', to_char(cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ,'version', version ,'deletionId', deletion_id ,'epicId', epic_id ,'epicLinkSeq', epic_link_seq::text )`;
export const taskCascadeRecord = sql`jsonb_build_object('id', id, 'tenantId', tenant_id, 'parentId', parent_id, 'rank', rank, 'projectId', project_id, 'statusId', status_id, 'statusCategory', status_category, 'sectionId', section_id, 'ref', ref, 'labelIds', label_ids,
 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedByActorId', updated_by_actor_id,
 'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'completedAt', to_char(completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'cancelledAt', to_char(cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version, 'epicId', epic_id, 'epicLinkSeq', epic_link_seq::text)`;
export const readTaskRow = (row: { createdAt: Date; updatedAt: Date; deletedAt: Date | null; completedAt: Date | null; cancelledAt: Date | null; epicLinkSeq: bigint | null }) => taskSchema.parse({ ...row, epicLinkSeq: row.epicLinkSeq?.toString() ?? null,
 createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), deletedAt: row.deletedAt?.toISOString() ?? null, completedAt: row.completedAt?.toISOString() ?? null, cancelledAt: row.cancelledAt?.toISOString() ?? null,
});
const ordered = (plan: PlannedWrite<CatalogRow>, kind: 'task' | 'task-cascade') => JSON.stringify(plan.rows.flatMap((row, index) => row.kind === kind
  ? [{ ...row.value, ord: index + 1, created: plan.audit[index]?.action.endsWith('.create') ?? false, link: row.kind === 'task' ? row.epicLink ?? null : null }] : []));
const quickAdds = (plan: PlannedWrite<CatalogRow>) => JSON.stringify(plan.rows.flatMap((row) => row.kind === 'task' && row.quickAdd
  ? [{ ...row.quickAdd, taskId: row.value.id, createdAt: row.value.createdAt }] : []));
export const auditSeq = (plan: PlannedWrite<CatalogRow>, ord: SQL) => sql`((SELECT seq FROM counter) - ${plan.audit.length + Number(plan.primaryAudit !== undefined)}::bigint + ${ord})`;
export const taskWrites = (plan: PlannedWrite<CatalogRow>) => sql`
 updated_task AS (
 UPDATE tasks t SET project_id=r."projectId", rank=r.rank, status_id=r."statusId", status_category=r."statusCategory", section_id=r."sectionId", ref=r.ref, label_ids=r."labelIds",
 updated_by_actor_id=r."updatedByActorId", updated_at=r."updatedAt", completed_at=r."completedAt", cancelled_at=r."cancelledAt", version=r.version,
 epic_id=r."epicId", epic_link_seq=CASE WHEN t.epic_id IS DISTINCT FROM r."epicId" THEN ${auditSeq(plan, sql`r.ord`)} ELSE t.epic_link_seq END
 FROM jsonb_to_recordset(${ordered(plan, 'task-cascade')}::jsonb)
 AS r(id uuid,"projectId" uuid,rank text,"statusId" uuid,"statusCategory" text,"sectionId" uuid,ref text,"labelIds" jsonb,"updatedByActorId" uuid,"updatedAt" timestamptz,"completedAt" timestamptz,"cancelledAt" timestamptz,version integer,"epicId" uuid,ord integer), eligible
 WHERE t.id=r.id AND t.tenant_id=${plan.tenantId} AND t.deleted_at IS NULL RETURNING t.id
 ), written_task AS (
 INSERT INTO tasks (id, tenant_id, title, created_by, created_at, workspace_id, project_id, status_id, status_category, section_id, parent_id, ref, description, priority, label_ids, due, deadline, start, duration_minutes, estimate, blocked, blocked_reason, assignee_actor_id, external_refs, rank, created_by_actor_id, updated_by_actor_id, updated_at, deleted_at, completed_at, cancelled_at, version, deletion_id, epic_id, epic_link_seq)
 SELECT r."id", ${plan.tenantId}, r."title", r."createdBy", r."createdAt", r."workspaceId", r."projectId", r."statusId", r."statusCategory", r."sectionId", r."parentId", r."ref", r."description", r."priority", r."labelIds", r."due", r."deadline", r."start", r."durationMinutes", r."estimate", r."blocked", r."blockedReason", r."assigneeActorId", r."externalRefs", r."rank", r."createdByActorId", r."updatedByActorId", r."updatedAt", r."deletedAt", r."completedAt", r."cancelledAt", r."version", r."deletionId",
 r."epicId", CASE WHEN r.link = 'advance' THEN ${auditSeq(plan, sql`r.ord`)}
 WHEN cur.id IS NULL THEN CASE WHEN r."epicId" IS NULL AND r.created THEN NULL ELSE ${auditSeq(plan, sql`r.ord`)} END
 WHEN r.link = 'keep' AND cur.deleted_at IS NOT NULL AND r."deletedAt" IS NULL AND cur.parent_id IS NOT DISTINCT FROM r."parentId" THEN cur.epic_link_seq
 WHEN cur.epic_id IS DISTINCT FROM r."epicId" OR cur.parent_id IS DISTINCT FROM r."parentId" THEN ${auditSeq(plan, sql`r.ord`)} ELSE cur.epic_link_seq END FROM jsonb_to_recordset(${ordered(plan, 'task')}::jsonb)
 AS r("id" uuid, "tenantId" text, "title" text, "createdBy" text, "createdAt" timestamptz, "workspaceId" uuid, "projectId" uuid, "statusId" uuid, "statusCategory" text, "sectionId" uuid, "parentId" uuid, "ref" text, "description" text, "priority" integer, "labelIds" jsonb, "due" jsonb, "deadline" jsonb, "start" jsonb, "durationMinutes" integer, "estimate" double precision, "blocked" boolean, "blockedReason" text, "assigneeActorId" uuid, "externalRefs" jsonb, "rank" text, "createdByActorId" uuid, "updatedByActorId" uuid, "updatedAt" timestamptz, "deletedAt" timestamptz, "completedAt" timestamptz, "cancelledAt" timestamptz, "version" integer, "deletionId" uuid, "epicId" uuid, ord integer, created boolean, link text)
 LEFT JOIN tasks cur ON cur.id=r.id AND cur.tenant_id=${plan.tenantId}, eligible
 ON CONFLICT(id) DO UPDATE SET epic_id=EXCLUDED.epic_id, epic_link_seq=EXCLUDED.epic_link_seq, title=EXCLUDED.title, workspace_id=EXCLUDED.workspace_id, project_id=EXCLUDED.project_id, status_id=EXCLUDED.status_id, status_category=EXCLUDED.status_category, section_id=EXCLUDED.section_id, parent_id=EXCLUDED.parent_id, ref=EXCLUDED.ref, description=EXCLUDED.description, priority=EXCLUDED.priority, label_ids=EXCLUDED.label_ids, due=EXCLUDED.due, deadline=EXCLUDED.deadline, start=EXCLUDED.start, duration_minutes=EXCLUDED.duration_minutes, estimate=EXCLUDED.estimate, blocked=EXCLUDED.blocked, blocked_reason=EXCLUDED.blocked_reason, assignee_actor_id=EXCLUDED.assignee_actor_id, external_refs=EXCLUDED.external_refs, rank=EXCLUDED.rank, updated_by_actor_id=EXCLUDED.updated_by_actor_id, updated_at=EXCLUDED.updated_at, deleted_at=EXCLUDED.deleted_at, completed_at=EXCLUDED.completed_at, cancelled_at=EXCLUDED.cancelled_at, version=EXCLUDED.version, deletion_id=EXCLUDED.deletion_id
 WHERE tasks.tenant_id=EXCLUDED.tenant_id RETURNING id
 ), removed_external_refs AS (
 DELETE FROM task_external_refs e USING eligible WHERE e.tenant_id=${plan.tenantId}
 AND EXISTS(SELECT 1 FROM jsonb_array_elements(${JSON.stringify(plan.rows.filter((r) => r.kind === 'task').map((r) => r.value))}::jsonb) t
 WHERE (t->>'id')::uuid=e.task_id AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(t->'externalRefs') r WHERE r->>'source'=e.source AND r->>'id'=e.external_id)) RETURNING e.id
 ), external_refs AS (
 INSERT INTO task_external_refs(id,tenant_id,source,external_id,task_id)
 SELECT taskoid_uuid_v7(),${plan.tenantId}, e->>'source',e->>'id',(t->>'id')::uuid FROM jsonb_array_elements(${JSON.stringify(plan.rows.filter((r) => r.kind === 'task').map((r) => r.value))}::jsonb) t,
 jsonb_array_elements(t->'externalRefs') e, eligible
 ON CONFLICT(tenant_id,source,external_id) DO UPDATE SET task_id=EXCLUDED.task_id WHERE task_external_refs.task_id=EXCLUDED.task_id RETURNING task_id
 ), written_quick_add AS (
 INSERT INTO task_quick_adds (task_id, tenant_id, original_text, tokens, parser_version, locale, reference_instant, timezone, created_at)
 SELECT r."taskId", ${plan.tenantId}, r."originalText", r.tokens, r."parserVersion", r.locale, r."referenceInstant", r.timezone, r."createdAt"
 FROM jsonb_to_recordset(${quickAdds(plan)}::jsonb) AS r("taskId" uuid, "originalText" text, tokens jsonb, "parserVersion" text, locale text, "referenceInstant" timestamptz, timezone text, "createdAt" timestamptz), eligible
 ON CONFLICT (task_id) DO NOTHING RETURNING task_id
 ), ref_counter AS (
 UPDATE projects p SET next_ref_number=greatest(p.next_ref_number, r.n+1) FROM (
 SELECT (t->>'projectId')::uuid AS id, max(split_part(t->>'ref','-',2)::integer) AS n FROM jsonb_array_elements(${JSON.stringify(plan.rows.filter((r) => r.kind === 'task' || r.kind === 'task-cascade' && r.advanceRefCounter).map((r) => r.value))}::jsonb) t GROUP BY 1
 ) r WHERE p.id=r.id AND p.tenant_id=${plan.tenantId} AND EXISTS(SELECT 1 FROM eligible) RETURNING p.id
 ),
 `;
