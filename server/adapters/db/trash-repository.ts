import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { encodePublicId } from '@taskoid/domain';
import type { MaintenancePort, TrashRepository } from '#core/index.js';
import type { Db } from './client.js';
import { purgeExpiredOAuth } from './oauth-repository.js';

const PREFIX = { task: 'tsk', project: 'prj', label: 'lbl', epic: 'epc', comment: 'cmt' } as const;
const trashRowSchema = z.object({
  entity_type: z.enum(['task', 'project', 'label', 'epic', 'comment']), id: z.uuid(), name: z.string(), ref: z.string().nullable(),
  project_id: z.uuid().nullable(), deleted_at: z.string(), version: z.number().int(),
});
const deleterSchema = z.object({ entity_id: z.string(), actor_id: z.uuid().nullable() });
const countSchema = z.object({ rows: z.array(z.object({ tasks: z.number(), projects: z.number(), labels: z.number(), epics: z.number(), comments: z.number() })) });
const isoMs = (column: string) => sql.raw(`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);

export const createTrashRepository = (db: Db): TrashRepository => ({
  list: async (tenantId, page) => {
    const after = page.after;
    const result = await db.execute(sql`SELECT * FROM (
      SELECT 'task' AS entity_type, id, title AS name, ref, project_id, date_trunc('milliseconds', deleted_at) AS deleted, ${isoMs('deleted_at')} AS deleted_at, version
        FROM tasks WHERE tenant_id = ${tenantId} AND deleted_at IS NOT NULL
      UNION ALL SELECT 'project', id, name, key, NULL::uuid, date_trunc('milliseconds', deleted_at), ${isoMs('deleted_at')}, version
        FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NOT NULL
      UNION ALL SELECT 'label', id, name, NULL, NULL::uuid, date_trunc('milliseconds', deleted_at), ${isoMs('deleted_at')}, version
        FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NOT NULL
      UNION ALL SELECT 'epic', id, name, 'E-' || ref_number, NULL::uuid, date_trunc('milliseconds', deleted_at), ${isoMs('deleted_at')}, version
        FROM epics WHERE tenant_id = ${tenantId} AND deleted_at IS NOT NULL
      UNION ALL SELECT 'comment', c.id, 'Comment on ' || t.ref, t.ref, t.project_id, c.deleted_at, ${isoMs('c.deleted_at')}, c.version
        FROM comments c JOIN tasks t ON t.id = c.task_id AND t.tenant_id = c.tenant_id
        WHERE c.tenant_id = ${tenantId} AND c.deleted_at IS NOT NULL AND t.deleted_at IS NULL
          AND ${page.commentProjectIds === undefined ? sql`true` : sql`t.project_id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(page.commentProjectIds)}::jsonb))`}
    ) trash WHERE ${page.entityType === undefined ? sql`true` : sql`entity_type = ${page.entityType}`}
      AND ${after === null ? sql`true` : sql`(deleted, id) < (${after.deletedAt}::timestamptz, ${after.id}::uuid)`}
      ORDER BY deleted DESC, id DESC LIMIT ${page.limit}`);
    const rows = z.object({ rows: z.array(trashRowSchema) }).parse(result).rows;
    const publicIds = rows.map((row) => encodePublicId(PREFIX[row.entity_type], row.id) ?? '');
    const deleters = rows.length === 0 ? [] : z.object({ rows: z.array(deleterSchema) }).parse(await db.execute(sql`
      SELECT DISTINCT ON (entity_id) entity_id, actor_id FROM audit_events
      WHERE tenant_id = ${tenantId} AND entity_id IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify(publicIds)}::jsonb))
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(changes) c WHERE c->>'field' = 'deletedAt' AND c->'before' = 'null'::jsonb AND c->'after' <> 'null'::jsonb)
      ORDER BY entity_id, seq DESC`)).rows;
    const deletedBy = new Map(deleters.map((row) => [row.entity_id, row.actor_id]));
    return rows.map((row, i) => ({
      entityType: row.entity_type, id: row.id, name: row.name, ref: row.entity_type === 'label' ? null : row.ref, projectId: row.project_id,
      deletedAt: row.deleted_at, deletedByActorId: deletedBy.get(publicIds[i] ?? '') ?? null, version: row.version,
    }));
  },
});

export const createMaintenanceRepository = (db: Db): MaintenancePort => ({
  purgeTrash: async (cutoffIso) => {
    const result = await db.execute(sql`WITH RECURSIVE locked_tenants AS MATERIALIZED (
      SELECT id FROM tenants WHERE id IN (
        SELECT tenant_id FROM tasks WHERE deleted_at < ${cutoffIso}::timestamptz
        UNION SELECT tenant_id FROM labels WHERE deleted_at < ${cutoffIso}::timestamptz
        UNION SELECT tenant_id FROM projects WHERE deleted_at < ${cutoffIso}::timestamptz
        UNION SELECT tenant_id FROM epics WHERE deleted_at < ${cutoffIso}::timestamptz
        UNION SELECT tenant_id FROM comments WHERE deleted_at < ${cutoffIso}::timestamptz
      ) ORDER BY id FOR UPDATE
    ), blocked AS (
      SELECT p.id, p.parent_id FROM tasks p JOIN tasks c ON c.parent_id = p.id
      WHERE p.deleted_at < ${cutoffIso}::timestamptz AND (c.deleted_at IS NULL OR c.deleted_at >= ${cutoffIso}::timestamptz)
      UNION SELECT p.id, p.parent_id FROM blocked b JOIN tasks p ON p.id = b.parent_id WHERE p.deleted_at < ${cutoffIso}::timestamptz
    ), blocked_projects AS (
      SELECT p.id, p.parent_id FROM projects p WHERE p.deleted_at < ${cutoffIso}::timestamptz AND (
        EXISTS (SELECT 1 FROM tasks t WHERE t.tenant_id = p.tenant_id AND t.project_id = p.id AND (t.deleted_at IS NULL OR t.deleted_at >= ${cutoffIso}::timestamptz OR t.id IN (SELECT id FROM blocked)))
        OR EXISTS (SELECT 1 FROM projects c WHERE c.tenant_id = p.tenant_id AND c.parent_id = p.id AND (c.deleted_at IS NULL OR c.deleted_at >= ${cutoffIso}::timestamptz)))
      UNION SELECT p.id, p.parent_id FROM blocked_projects b JOIN projects p ON p.id = b.parent_id WHERE p.deleted_at < ${cutoffIso}::timestamptz
    ), purged_tasks AS (
      DELETE FROM tasks WHERE deleted_at < ${cutoffIso}::timestamptz AND tenant_id IN (SELECT id FROM locked_tenants) AND id NOT IN (SELECT id FROM blocked) RETURNING id, tenant_id
    ), purged_comments AS (
      DELETE FROM comments WHERE deleted_at < ${cutoffIso}::timestamptz AND tenant_id IN (SELECT id FROM locked_tenants)
        AND task_id NOT IN (SELECT id FROM purged_tasks) RETURNING tenant_id
    ), purged_labels AS (
      DELETE FROM labels WHERE deleted_at < ${cutoffIso}::timestamptz AND tenant_id IN (SELECT id FROM locked_tenants) RETURNING tenant_id
    ), purged_projects AS (
      DELETE FROM projects WHERE deleted_at < ${cutoffIso}::timestamptz AND tenant_id IN (SELECT id FROM locked_tenants) AND id NOT IN (SELECT id FROM blocked_projects) RETURNING tenant_id
    ), purged_epics AS (
      DELETE FROM epics WHERE deleted_at < ${cutoffIso}::timestamptz AND tenant_id IN (SELECT id FROM locked_tenants) RETURNING tenant_id
    ), bumped AS (
      UPDATE tenants SET catalog_version = catalog_version + 1
      WHERE id IN (SELECT tenant_id FROM purged_tasks UNION SELECT tenant_id FROM purged_labels UNION SELECT tenant_id FROM purged_projects UNION SELECT tenant_id FROM purged_epics UNION SELECT tenant_id FROM purged_comments) RETURNING id
    ) SELECT (SELECT count(*)::integer FROM purged_tasks) AS tasks, (SELECT count(*)::integer FROM purged_projects) AS projects, (SELECT count(*)::integer FROM purged_labels) AS labels,
      (SELECT count(*)::integer FROM purged_epics) AS epics, (SELECT count(*)::integer FROM purged_comments) AS comments`);
    return countSchema.parse(result).rows[0] ?? { tasks: 0, projects: 0, labels: 0, epics: 0, comments: 0 };
  },
  purgeIdempotencyRecords: async () => {
    await db.execute(sql`SELECT purge_idempotency_records()`);
  },
  purgeExpiredOAuth: (cutoff) => purgeExpiredOAuth(db, cutoff),
});
