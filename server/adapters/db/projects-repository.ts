import { and, asc, count, eq, exists, gt, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appError, decodePublicId, err, projectSchema, sectionSchema, statusSchema } from '@taskoid/domain';
import { catalogSnapshotSchema, type ProjectCatalog } from '#core/index.js';
import { commentSelection, commentWrites } from './comment-storage.js';
import { labelRecord, readLabelRow } from './label-storage.js';
import { taskCascadeRecord, taskRecord, taskWrites } from './task-storage.js';
import { epicRecord, epicWrites, nextEpicNumber } from './epic-storage.js';
import { relationSelection, relationWrites } from './task-relation-storage.js';
import { applyWrite } from './write-pipeline.js';
import { findWriteReceipt } from './write-receipt.js';
import type { Db } from './client.js';
import { labels, projects, sections, statuses, tasks } from './schema.js';

const dates = (row: { createdAt: Date; updatedAt: Date; archivedAt: Date | null; deletedAt: Date | null }) => ({
  ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), archivedAt: row.archivedAt?.toISOString() ?? null, deletedAt: row.deletedAt?.toISOString() ?? null,
});

const isConstraint = (error: unknown, constraints: string[]): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === '23505' && 'constraint' in error && typeof error.constraint === 'string' && constraints.includes(error.constraint)) return true;
  return 'cause' in error && isConstraint(error.cause, constraints);
};
export const createProjectCatalog = (db: Db): ProjectCatalog => ({
  findLabel: async (tenantId, id) => {
    const rows = await db.select().from(labels).where(and(eq(labels.tenantId, tenantId), eq(labels.id, id), isNull(labels.deletedAt))).limit(1);
    return rows[0] ? readLabelRow(rows[0]) : null;
  },
  listLabels: async (tenantId, page) => {
    const after = page.after;
    const rows = await db.select().from(labels).where(and(eq(labels.tenantId, tenantId), isNull(labels.deletedAt),
      after === null ? undefined : sql`(date_trunc('milliseconds', ${labels.createdAt}), ${labels.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
    )).orderBy(sql`date_trunc('milliseconds', ${labels.createdAt})`, asc(labels.id)).limit(page.limit + 1);
    return rows.map(readLabelRow);
  },
  labelNameExists: async (tenantId, name, exceptId, revision) => {
    const result = await db.execute(sql`SELECT EXISTS (
      SELECT 1 FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL
      AND lower(name) = lower(${name}::text) AND id <> ${exceptId}::uuid
    ) AS collision FROM tenants WHERE id = ${tenantId} AND catalog_version = ${revision}`);
    return z.object({ rows: z.array(z.object({ collision: z.boolean() })) }).parse(result).rows[0]?.collision ?? null;
  },
  recordReceipt: (tenantId, revision, resultingIds, request, response) => applyWrite(db,
    { tenantId, result: null, rows: [], audit: [], request, response }, sql`SELECT null::uuid AS id WHERE false`, sql``,
    sql`EXISTS (SELECT 1 FROM tenants WHERE id = ${tenantId} AND catalog_version = ${revision} FOR UPDATE)`, resultingIds),
  findProject: async (tenantId, id) => {
    const rows = await db.select().from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.id, id), isNull(projects.deletedAt))).limit(1);
    return rows[0] ? projectSchema.parse(dates(rows[0])) : null;
  },
  listProjects: async (tenantId, page) => {
    const after = page.after;
    const rows = await db.select().from(projects).where(and(
      eq(projects.tenantId, tenantId), isNull(projects.deletedAt), page.includeArchived ? undefined : isNull(projects.archivedAt),
      after === null ? undefined : sql`(date_trunc('milliseconds', ${projects.createdAt}), ${projects.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
    )).orderBy(sql`date_trunc('milliseconds', ${projects.createdAt})`, asc(projects.id)).limit(page.limit + 1);
    const items = rows.map((row) => projectSchema.parse(dates(row)));
    if (!page.includeOpenTaskCount || items.length === 0) return items;
    const counts = await db.select({ projectId: tasks.projectId, openTaskCount: count() }).from(tasks).where(and(
      eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt),
      inArray(tasks.projectId, items.map(({ id }) => id)),
      notInArray(tasks.statusCategory, ['completed', 'cancelled']),
    )).groupBy(tasks.projectId);
    const byProject = new Map(counts.map(({ projectId, openTaskCount }) => [projectId, openTaskCount]));
    return items.map((project) => ({ ...project, openTaskCount: byProject.get(project.id) ?? 0 }));
  },
  findChild: async (tenantId, kind, id) => {
    const table = kind === 'status' ? statuses : sections;
    const rows = await db.select().from(table).where(and(eq(table.tenantId, tenantId), eq(table.id, id), isNull(table.deletedAt),
      exists(db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, table.projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))),
    )).limit(1);
    const row = rows[0];
    return row ? kind === 'status' ? { kind, value: statusSchema.parse(dates(row)) } : { kind, value: sectionSchema.parse(dates(row)) } : null;
  },
  listChildren: async (tenantId, kind, projectId, page) => {
    const table = kind === 'status' ? statuses : sections;
    const after = page.after;
    const rows = await db.select().from(table).where(and(
      eq(table.tenantId, tenantId), eq(table.projectId, projectId), isNull(table.deletedAt), page.includeArchived ? undefined : isNull(table.archivedAt),
      exists(db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, table.projectId), eq(projects.tenantId, tenantId), isNull(projects.deletedAt)))),
      after === null ? undefined : or(gt(table.rank, after.rank), and(eq(table.rank, after.rank), gt(table.id, after.id))),
    )).orderBy(asc(table.rank), asc(table.id)).limit(page.limit + 1);
    return rows.map((row) => kind === 'status' ? { kind, value: statusSchema.parse(dates(row)) } : { kind, value: sectionSchema.parse(dates(row)) });
  },
  replay: (tenantId, request) => findWriteReceipt(db, tenantId, request),
  snapshot: async (tenantId, selection = {}) => {
    const create = selection.taskCreate;
    const comment = selection.commentWrite;
    const write = selection.taskWrite;
    const bulk = selection.taskBulk;
    const wip = selection.wipCounts;
    const tree = (write && write.tree !== false) || selection.taskTree || !!selection.taskStatusId || !!bulk;
    // A closed UUID range avoids the dominant-parent estimate; OFFSET 0 keeps tenant indexes out of the parent lookup.
    const taskWriteCascade = write && write.descendants !== false ? sql`(WITH RECURSIVE subtree AS (
      SELECT id, ${taskCascadeRecord} AS value FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND (id=${decodePublicId('tsk', write.idOrRef)}::uuid OR ref=${write.idOrRef.toUpperCase()})
      UNION SELECT t.id, t.value FROM subtree s CROSS JOIN LATERAL (
        SELECT id, tenant_id, deleted_at, ${taskCascadeRecord} AS value FROM tasks WHERE parent_id BETWEEN s.id AND s.id OFFSET 0
      ) t WHERE t.tenant_id=${tenantId} AND t.deleted_at IS NULL
    ) SELECT jsonb_agg(value) FROM subtree)` : sql`'[]'::jsonb`;
    const keys = (list: readonly string[]) => sql`(id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(list.flatMap((v) => decodePublicId('tsk', v) ?? []))}::jsonb))
      OR ref IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(list.map((v) => v.toUpperCase()))}::jsonb)))`;
    const bulkTasks = bulk ? sql`(WITH RECURSIVE live_tree AS (
      SELECT id FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND (${keys(bulk.live)}
        OR id IN (SELECT e.task_id FROM task_external_refs e JOIN jsonb_to_recordset(${JSON.stringify(bulk.externalRefs)}::jsonb) AS r(source text, id text) ON e.source = r.source AND e.external_id = r.id WHERE e.tenant_id = ${tenantId}))
      UNION SELECT t.id FROM live_tree s CROSS JOIN LATERAL (
        SELECT id, tenant_id, deleted_at FROM tasks WHERE parent_id=s.id OFFSET 0
      ) t WHERE t.tenant_id=${tenantId} AND t.deleted_at IS NULL
    ), trash_seed AS (
      SELECT id, deletion_id FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NOT NULL AND ${keys(bulk.trashed)}
    ) SELECT jsonb_agg(${taskRecord}) FROM tasks WHERE tenant_id=${tenantId} AND (deleted_at IS NULL AND id IN (SELECT id FROM live_tree)
      OR deleted_at IS NOT NULL AND (id IN (SELECT id FROM trash_seed) OR deletion_id IN (SELECT deletion_id FROM trash_seed WHERE deletion_id IS NOT NULL))))` : null;
    const epic = selection.epicWrite;
    const epicKey = epic?.idOrRef ?? '';
    const epicTarget = epic ? sql`SELECT id, deletion_id FROM epics WHERE tenant_id=${tenantId} AND (deleted_at IS NULL) = ${epic.deletionGroup ? sql`false` : sql`true`}
      AND (id=${decodePublicId('epc', epicKey)}::uuid OR 'E-' || ref_number = ${epicKey.toUpperCase()})` : sql`SELECT NULL::uuid AS id, NULL::uuid AS deletion_id WHERE false`;
    const epicGroups = sql`(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(epic?.groups ?? [])}::jsonb) UNION SELECT deletion_id FROM (${epicTarget}) target WHERE ${epic?.deletionGroup ? sql`true` : sql`false`} AND deletion_id IS NOT NULL)`;
    const epicTasks = epic?.tasks ? sql`(WITH RECURSIVE epic_tree AS (
      SELECT id FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND (epic_id IN (SELECT id FROM (${epicTarget}) target)
        OR id IN (SELECT task_id FROM epic_detachments WHERE tenant_id=${tenantId} AND group_id IN ${epicGroups}))
      UNION SELECT t.id FROM epic_tree s CROSS JOIN LATERAL (SELECT id, tenant_id, deleted_at FROM tasks WHERE parent_id=s.id OFFSET 0) t WHERE t.tenant_id=${tenantId} AND t.deleted_at IS NULL
    ) SELECT jsonb_agg(${taskRecord}) FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND id IN (SELECT id FROM epic_tree))` : null;
    const batch = selection.epicBatch;
    const uuidList = (ids: string[]) => sql`(SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;
    const batchEpicFilter = batch && 'epicIds' in batch ? sql`id IN ${uuidList(batch.epicIds)}` : sql`true`;
    const batchTasks = !batch ? null : 'epicIds' in batch
      ? sql`(SELECT jsonb_agg(${taskRecord}) FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND epic_id IN ${uuidList(batch.epicIds)})`
      : sql`(WITH RECURSIVE batch_tree AS (
        SELECT id FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND id IN ${uuidList(batch.rootIds)}
        UNION SELECT t.id FROM batch_tree b CROSS JOIN LATERAL (SELECT id, tenant_id, deleted_at FROM tasks WHERE parent_id=b.id OFFSET 0) t WHERE t.tenant_id=${tenantId} AND t.deleted_at IS NULL
      ) SELECT jsonb_agg(${taskRecord}) FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND id IN (SELECT id FROM batch_tree))`;
    const epicStates = Boolean(create || write || bulk || epic || selection.epicStates);
    const projectFilter = create ? create.projectId ? sql`id = ${create.projectId}::uuid` : sql`is_inbox` : sql`true`;
    const childFilter = create ? sql`project_id IN (SELECT id FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${projectFilter})` : sql`true`;
    const taskFilter = selection.taskProjectId ? sql`project_id = ${selection.taskProjectId}::uuid`
      : selection.taskStatusId ? sql`status_id = ${selection.taskStatusId}::uuid`
      : selection.taskSectionId ? sql`section_id = ${selection.taskSectionId}::uuid`
      : selection.taskLabelId ? sql`label_ids @> ${JSON.stringify([selection.taskLabelId])}::jsonb`
      : create?.externalRefs.length ? sql`id IN (SELECT e.task_id FROM task_external_refs e JOIN jsonb_to_recordset(${JSON.stringify(create.externalRefs)}::jsonb) AS r(source text, id text) ON e.source = r.source AND e.external_id = r.id WHERE e.tenant_id = ${tenantId})` : sql`false`;
    const result = await db.execute(sql`SELECT catalog_version AS revision, public_id AS "workspaceId",
      ${comment ? commentSelection(tenantId, 'id' in comment ? comment.id : undefined, 'task' in comment ? comment.task : undefined) : sql`NULL AS comment, NULL AS "commentTask"`},
      ${relationSelection(tenantId, selection.relationWrite)},
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'parentId',parent_id,'projectId',project_id,'tenantId',tenant_id,'rank',rank,'statusCategory',status_category,'deletedAt',deleted_at,'ref',ref,'epicId',epic_id)) FROM tasks WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND ${tree ? sql`true` : sql`false`}), '[]'::jsonb) AS "taskTree",
      ${wip ? sql`COALESCE((SELECT jsonb_object_agg(status_id, n) FROM (SELECT t.status_id, count(*)::integer AS n FROM statuses s JOIN tasks t ON t.tenant_id = s.tenant_id AND t.project_id = s.project_id AND t.status_id = s.id
        WHERE s.tenant_id = ${tenantId} AND s.deleted_at IS NULL AND s.wip_limit IS NOT NULL AND t.deleted_at IS NULL AND t.parent_id IS NULL
          AND s.project_id IN (SELECT project_id FROM tasks WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND (id = ${decodePublicId('tsk', wip.idOrRef)}::uuid OR ref = ${wip.idOrRef.toUpperCase()}) UNION ALL SELECT ${wip.projectId}::uuid)
        GROUP BY t.status_id) counts), '{}'::jsonb)` : sql`'{}'::jsonb`} AS "wipCounts",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('taskId',e.task_id,'projectId',COALESCE((SELECT t.project_id FROM tasks t WHERE t.tenant_id=e.tenant_id AND t.id=e.task_id AND t.deleted_at IS NULL),(SELECT t.project_id FROM tasks t WHERE t.tenant_id=e.tenant_id AND t.id=e.task_id AND t.deleted_at IS NOT NULL)),'source',e.source,'id',e.external_id)) FROM task_external_refs e JOIN jsonb_to_recordset(${JSON.stringify(write?.externalRefs ?? bulk?.externalRefs ?? create?.externalRefs ?? [])}::jsonb) r(source text,id text) ON e.source=r.source AND e.external_id=r.id WHERE e.tenant_id=${tenantId}), '[]'::jsonb) AS "externalRefOwners",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'state', state, 'deletedAt', deleted_at)) FROM epics WHERE tenant_id=${tenantId} AND deleted_at IS NULL AND ${epicStates ? sql`true` : sql`false`}), '[]'::jsonb) AS "epicStates",
      COALESCE((SELECT jsonb_agg(${epicRecord}) FROM epics WHERE tenant_id=${tenantId} AND (deleted_at IS NULL OR id IN (SELECT id FROM (${epicTarget}) target)) AND ${epic || batch ? batchEpicFilter : sql`false`}), '[]'::jsonb) AS epics,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('groupId', group_id, 'taskId', task_id, 'linkSeq', link_seq::text)) FROM epic_detachments WHERE tenant_id=${tenantId} AND group_id IN ${epicGroups}), '[]'::jsonb) AS "epicDetachments",
      next_epic_number AS "nextEpicNumber",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', w.id, 'projectId', w.project_id, 'links', COALESCE((SELECT jsonb_agg(jsonb_build_object('taskId', l.task_id, 'relation', l.relation)) FROM worklog_tasks l WHERE l.tenant_id = w.tenant_id AND l.work_log_id = w.id), '[]'::jsonb)))
        FROM work_logs w WHERE w.tenant_id = ${tenantId} AND w.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(selection.workLogs ?? [])}::jsonb))), '[]'::jsonb) AS "workLogs",
      COALESCE((SELECT jsonb_agg(c->>'after') FROM audit_events a CROSS JOIN LATERAL jsonb_array_elements(a.changes) c
        WHERE a.tenant_id = ${tenantId} AND a.entity_id = ${selection.importedAudit?.taskId ?? ''} AND ${selection.importedAudit ? sql`true` : sql`false`}
          AND a.entity_type = 'comment' AND a.action = 'task.imported_audit' AND c->>'field' = 'sourceId'), '[]'::jsonb) AS "importedAuditSourceIds",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'disabledAt', disabled_at)) FROM actors WHERE tenant_id = ${tenantId} AND ${selection.taskWrite || bulk || epic ? sql`true` : create?.assigneeActorId ? sql`id = ${create.assigneeActorId}::uuid` : sql`false`}), '[]'::jsonb) AS actors,
      COALESCE((SELECT jsonb_object_agg(id::text, next_ref_number) FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${projectFilter}), '{}'::jsonb) AS "refNumbers",
      COALESCE(${bulkTasks ?? epicTasks ?? batchTasks ?? sql`(SELECT jsonb_agg(${taskRecord}) FROM tasks WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${write ? sql`(id=${decodePublicId('tsk', write.idOrRef)}::uuid OR ref=${write.idOrRef.toUpperCase()})` : create ? taskFilter : sql`false`})`}, '[]'::jsonb) AS tasks,
      COALESCE(${write ? taskWriteCascade : sql`(SELECT jsonb_agg(${taskCascadeRecord}) FROM tasks WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${create || bulk ? sql`false` : taskFilter})`}, '[]'::jsonb) AS "cascadeTasks",
      ${create || bulk ? sql`COALESCE((SELECT jsonb_object_agg(p.id::text, (SELECT max(rank) FROM tasks WHERE tenant_id = ${tenantId} AND project_id = p.id AND deleted_at IS NULL)) FROM projects p WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${projectFilter} AND EXISTS (SELECT 1 FROM tasks WHERE project_id = p.id AND deleted_at IS NULL)), '{}'::jsonb)` : sql`'{}'::jsonb`} AS "lastTaskRanks",
      ${selection.reservedTaskKeys ? sql`COALESCE((SELECT jsonb_agg(k) FROM (SELECT DISTINCT split_part(ref, '-', 1) AS k FROM tasks WHERE tenant_id = ${tenantId} AND deleted_at IS NULL) keys), '[]'::jsonb)` : sql`'[]'::jsonb`} AS "reservedTaskKeys",
      COALESCE((SELECT jsonb_agg(${labelRecord}) FROM labels WHERE tenant_id = ${tenantId} AND (deleted_at IS NULL OR id = ${selection.trashedLabelId ?? null}::uuid) AND ${create ? sql`id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(create.labelIds)}::jsonb))` : sql`true`}), '[]'::jsonb) AS labels,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'name', name, 'archivedAt', to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version, 'parentId', parent_id, 'key', key, 'description', description, 'color', color, 'icon', icon, 'sensitivity', sensitivity, 'isInbox', is_inbox, 'estimateScheme', estimate_scheme)) FROM projects WHERE tenant_id = ${tenantId} AND (deleted_at IS NULL OR id = ${selection.trashedProjectId ?? null}::uuid) AND ${projectFilter}), '[]'::jsonb) AS projects,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'name', name, 'archivedAt', to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version, 'projectId', project_id, 'category', category, 'color', color, 'rank', rank, 'isDefault', is_default, 'wipLimit', wip_limit)) FROM statuses WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${childFilter} AND EXISTS (SELECT 1 FROM projects p WHERE p.id = statuses.project_id AND p.tenant_id = ${tenantId} AND p.deleted_at IS NULL)), '[]'::jsonb) AS statuses,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'name', name, 'archivedAt', to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version, 'projectId', project_id, 'rank', rank)) FROM sections WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${childFilter} AND EXISTS (SELECT 1 FROM projects p WHERE p.id = sections.project_id AND p.tenant_id = ${tenantId} AND p.deleted_at IS NULL)), '[]'::jsonb) AS sections
      FROM tenants WHERE id = ${tenantId}`);
    const rows = z.object({ rows: z.array(catalogSnapshotSchema) }).parse(result).rows;
    return rows[0] ?? catalogSnapshotSchema.parse({ revision: 0, projects: [], statuses: [], sections: [] });
  },
  statusReferences: async (tenantId, statusId) => {
    const result = await db.execute(sql`SELECT count(*)::integer AS count FROM tasks WHERE tenant_id = ${tenantId} AND status_id = ${statusId}::uuid AND deleted_at IS NULL`);
    return z.object({ rows: z.array(z.object({ count: z.number() })) }).parse(result).rows[0]?.count ?? 0;
  },
  apply: async (plan, revision) => {
    try {
      return await applyWrite(db, plan, sql`
        SELECT id FROM written_comment UNION ALL SELECT id FROM written_task UNION ALL SELECT id FROM updated_task UNION ALL SELECT id FROM written_epic UNION ALL SELECT id FROM written_label UNION ALL SELECT id FROM written_project UNION ALL SELECT id FROM written_status UNION ALL SELECT id FROM written_section UNION ALL SELECT id FROM deleted_status UNION ALL SELECT id FROM deleted_section UNION ALL SELECT id FROM written_relation UNION ALL SELECT id FROM deleted_relation
      `, sql`
    ${taskWrites(plan)}
    ${epicWrites(plan)}
    ${relationWrites(plan)}
    ${commentWrites(plan)}
    written_label AS (
      INSERT INTO labels(id,tenant_id,workspace_id,name,color,rank,created_at,updated_at,deleted_at,version)
      SELECT r.id,${plan.tenantId},r."workspaceId",r.name,r.color,r.rank,r."createdAt",r."updatedAt",r."deletedAt",r.version
      FROM jsonb_to_recordset(${JSON.stringify(plan.rows.filter((r) => r.kind === 'label').map((r) => r.value))}::jsonb)
      AS r(id uuid,"workspaceId" uuid,name text,color text,rank text,"createdAt" timestamptz,"updatedAt" timestamptz,"deletedAt" timestamptz,version integer), eligible
      ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,color=EXCLUDED.color,rank=EXCLUDED.rank,updated_at=EXCLUDED.updated_at,deleted_at=EXCLUDED.deleted_at,version=EXCLUDED.version
      WHERE labels.tenant_id=EXCLUDED.tenant_id RETURNING id
    ),
    catalog_revision AS (UPDATE tenants SET catalog_version = catalog_version + 1, next_epic_number = greatest(next_epic_number, ${nextEpicNumber(plan)}) WHERE id = ${plan.tenantId} AND EXISTS (SELECT 1 FROM eligible) RETURNING id),
    deleted_status AS (
      DELETE FROM statuses WHERE tenant_id = ${plan.tenantId} AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(plan.rows.filter((row) => row.kind === 'status' && row.operation === 'delete').map((row) => row.value.id))}::jsonb)) AND EXISTS (SELECT 1 FROM eligible) RETURNING id
    ),
    deleted_section AS (
      DELETE FROM sections WHERE tenant_id = ${plan.tenantId} AND id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(plan.rows.filter((row) => row.kind === 'section' && row.operation === 'delete').map((row) => row.value.id))}::jsonb)) AND EXISTS (SELECT 1 FROM eligible) RETURNING id
    ),
    written_project AS (
      INSERT INTO projects (id, tenant_id, name, archived_at, deleted_at, created_at, updated_at, version, parent_id, key, description, color, icon, sensitivity, is_inbox, estimate_scheme)
      SELECT r."id", ${plan.tenantId}, r."name", r."archivedAt", r."deletedAt", r."createdAt", r."updatedAt", r."version", r."parentId", r."key", r."description", r."color", r."icon", r."sensitivity", r."isInbox", r."estimateScheme" FROM jsonb_to_recordset(
        ${JSON.stringify(plan.rows.filter((row) => row.kind === 'project').map((row) => row.value))}::jsonb
      ) AS r("id" uuid, "tenantId" text, "name" text, "archivedAt" timestamptz, "deletedAt" timestamptz, "createdAt" timestamptz, "updatedAt" timestamptz, "version" integer, "parentId" uuid, "key" text, "description" text, "color" text, "icon" text, "sensitivity" text, "isInbox" boolean, "estimateScheme" text), eligible
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, archived_at = EXCLUDED.archived_at, deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at, version = EXCLUDED.version, parent_id = EXCLUDED.parent_id, key = EXCLUDED.key, description = EXCLUDED.description, color = EXCLUDED.color, icon = EXCLUDED.icon, sensitivity = EXCLUDED.sensitivity, is_inbox = EXCLUDED.is_inbox, estimate_scheme = EXCLUDED.estimate_scheme
      WHERE projects.tenant_id = EXCLUDED.tenant_id RETURNING id
    ),
    written_status AS (
      INSERT INTO statuses (id, tenant_id, name, archived_at, deleted_at, created_at, updated_at, version, project_id, category, color, rank, is_default, wip_limit)
      SELECT r."id", ${plan.tenantId}, r."name", r."archivedAt", r."deletedAt", r."createdAt", r."updatedAt", r."version", r."projectId", r."category", r."color", r."rank", r."isDefault", r."wipLimit" FROM jsonb_to_recordset(
        ${JSON.stringify(plan.rows.filter((row) => row.kind === 'status' && row.operation !== 'delete').map((row) => row.value))}::jsonb
      ) AS r("id" uuid, "tenantId" text, "name" text, "archivedAt" timestamptz, "deletedAt" timestamptz, "createdAt" timestamptz, "updatedAt" timestamptz, "version" integer, "projectId" uuid, "category" text, "color" text, "rank" text, "isDefault" boolean, "wipLimit" integer), eligible
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, archived_at = EXCLUDED.archived_at, deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at, version = EXCLUDED.version, project_id = EXCLUDED.project_id, category = EXCLUDED.category, color = EXCLUDED.color, rank = EXCLUDED.rank, is_default = EXCLUDED.is_default, wip_limit = EXCLUDED.wip_limit
      WHERE statuses.tenant_id = EXCLUDED.tenant_id RETURNING id
    ),
    written_section AS (
      INSERT INTO sections (id, tenant_id, name, archived_at, deleted_at, created_at, updated_at, version, project_id, rank)
      SELECT r."id", ${plan.tenantId}, r."name", r."archivedAt", r."deletedAt", r."createdAt", r."updatedAt", r."version", r."projectId", r."rank" FROM jsonb_to_recordset(
        ${JSON.stringify(plan.rows.filter((row) => row.kind === 'section' && row.operation !== 'delete').map((row) => row.value))}::jsonb
      ) AS r("id" uuid, "tenantId" text, "name" text, "archivedAt" timestamptz, "deletedAt" timestamptz, "createdAt" timestamptz, "updatedAt" timestamptz, "version" integer, "projectId" uuid, "rank" text), eligible
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, archived_at = EXCLUDED.archived_at, deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at, version = EXCLUDED.version, project_id = EXCLUDED.project_id, rank = EXCLUDED.rank
      WHERE sections.tenant_id = EXCLUDED.tenant_id RETURNING id
    ),
      `, sql`EXISTS (SELECT 1 FROM tenants WHERE id = ${plan.tenantId} AND catalog_version = ${revision} FOR UPDATE)`);
    } catch (error) {
      if (isConstraint(error, ['labels_live_name_uidx'])) return err(appError('conflict', 'Label name is already in use'));
      if (isConstraint(error, ['statuses_project_rank_uidx', 'sections_project_rank_uidx', 'labels_live_rank_uidx', 'tasks_live_rank_uidx', 'epics_live_rank_uidx'])) return err(appError('conflict', 'Rank collision; refresh anchors', { reason: 'rank_collision' }));
      throw error;
    }
  },
});
