import { and, asc, eq, exists, gt, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { appError, err, projectSchema, sectionSchema, statusSchema } from '@taskoid/domain';
import { catalogSnapshotSchema, type ProjectCatalog } from '#core/index.js';
import { taskRecord, taskWrites } from './task-storage.js';
import { applyWrite } from './write-pipeline.js';
import { findWriteReceipt } from './write-receipt.js';
import type { Db } from './client.js';
import { projects, sections, statuses } from './schema.js';

const dates = (row: { createdAt: Date; updatedAt: Date; archivedAt: Date | null; deletedAt: Date | null }) => ({
  ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), archivedAt: row.archivedAt?.toISOString() ?? null, deletedAt: row.deletedAt?.toISOString() ?? null,
});

const isRankCollision = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === '23505' && 'constraint' in error && typeof error.constraint === 'string' && ['statuses_project_rank_uidx', 'sections_project_rank_uidx'].includes(error.constraint)) return true;
  return 'cause' in error && isRankCollision(error.cause);
};
export const createProjectCatalog = (db: Db): ProjectCatalog => ({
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
    return rows.map((row) => projectSchema.parse(dates(row)));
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
  snapshot: async (tenantId) => {
    const result = await db.execute(sql`SELECT catalog_version AS revision, public_id AS "workspaceId",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'disabledAt', disabled_at)) FROM actors WHERE tenant_id = ${tenantId}), '[]'::jsonb) AS actors,
      COALESCE((SELECT jsonb_object_agg(id::text, next_ref_number) FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL), '{}'::jsonb) AS "refNumbers",
      COALESCE((SELECT jsonb_agg(${taskRecord}) FROM tasks WHERE tenant_id = ${tenantId} AND deleted_at IS NULL), '[]'::jsonb) AS tasks,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'tenantId',tenant_id,'workspaceId',workspace_id,'name',name,'color',color,'rank',rank,'createdAt',to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'updatedAt',to_char(updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'deletedAt',null,'version',version)) FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL), '[]'::jsonb) AS labels,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'name', name, 'archivedAt', to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version, 'parentId', parent_id, 'key', key, 'description', description, 'color', color, 'icon', icon, 'sensitivity', sensitivity, 'isInbox', is_inbox, 'estimateScheme', estimate_scheme)) FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL), '[]'::jsonb) AS projects,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'name', name, 'archivedAt', to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version, 'projectId', project_id, 'category', category, 'color', color, 'rank', rank, 'isDefault', is_default)) FROM statuses WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM projects p WHERE p.id = statuses.project_id AND p.tenant_id = ${tenantId} AND p.deleted_at IS NULL)), '[]'::jsonb) AS statuses,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'name', name, 'archivedAt', to_char(archived_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'deletedAt', to_char(deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'createdAt', to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'updatedAt', to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'version', version, 'projectId', project_id, 'rank', rank)) FROM sections WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM projects p WHERE p.id = sections.project_id AND p.tenant_id = ${tenantId} AND p.deleted_at IS NULL)), '[]'::jsonb) AS sections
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
        SELECT id FROM written_task UNION ALL SELECT id FROM written_label UNION ALL SELECT id FROM written_project UNION ALL SELECT id FROM written_status UNION ALL SELECT id FROM written_section UNION ALL SELECT id FROM deleted_status UNION ALL SELECT id FROM deleted_section
      `, sql`
    ${taskWrites(plan)}
    written_label AS (
      INSERT INTO labels(id,tenant_id,workspace_id,name,color,rank,created_at,updated_at,deleted_at,version)
      SELECT r.id,${plan.tenantId},r."workspaceId",r.name,r.color,r.rank,r."createdAt",r."updatedAt",r."deletedAt",r.version
      FROM jsonb_to_recordset(${JSON.stringify(plan.rows.filter((r) => r.kind === 'label').map((r) => r.value))}::jsonb)
      AS r(id uuid,"workspaceId" uuid,name text,color text,rank text,"createdAt" timestamptz,"updatedAt" timestamptz,"deletedAt" timestamptz,version integer), eligible
      ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,color=EXCLUDED.color,rank=EXCLUDED.rank,updated_at=EXCLUDED.updated_at,deleted_at=EXCLUDED.deleted_at,version=EXCLUDED.version
      WHERE labels.tenant_id=EXCLUDED.tenant_id RETURNING id
    ),
    catalog_revision AS (UPDATE tenants SET catalog_version = catalog_version + 1 WHERE id = ${plan.tenantId} AND EXISTS (SELECT 1 FROM eligible) RETURNING id),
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
      INSERT INTO statuses (id, tenant_id, name, archived_at, deleted_at, created_at, updated_at, version, project_id, category, color, rank, is_default)
      SELECT r."id", ${plan.tenantId}, r."name", r."archivedAt", r."deletedAt", r."createdAt", r."updatedAt", r."version", r."projectId", r."category", r."color", r."rank", r."isDefault" FROM jsonb_to_recordset(
        ${JSON.stringify(plan.rows.filter((row) => row.kind === 'status' && row.operation !== 'delete').map((row) => row.value))}::jsonb
      ) AS r("id" uuid, "tenantId" text, "name" text, "archivedAt" timestamptz, "deletedAt" timestamptz, "createdAt" timestamptz, "updatedAt" timestamptz, "version" integer, "projectId" uuid, "category" text, "color" text, "rank" text, "isDefault" boolean), eligible
      ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, archived_at = EXCLUDED.archived_at, deleted_at = EXCLUDED.deleted_at, updated_at = EXCLUDED.updated_at, version = EXCLUDED.version, project_id = EXCLUDED.project_id, category = EXCLUDED.category, color = EXCLUDED.color, rank = EXCLUDED.rank, is_default = EXCLUDED.is_default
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
      if (isRankCollision(error)) return err(appError('conflict', 'Rank collision; refresh anchors', { reason: 'rank_collision' }));
      throw error;
    }
  },
});
