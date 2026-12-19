import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  commentSchema, epicSchema, labelSchema, projectSchema, sectionSchema, statusCategorySchema, statusSchema,
  taskRelationSchema, taskSchema, workspaceSchema,
} from '@taskoid/domain';
import type { SyncSnapshotReader } from '#core/index.js';
import { changeHead } from './change-feed-repository.js';
import type { Db } from './client.js';
import { epicRecord } from './epic-storage.js';
import { labelRecord } from './label-storage.js';
import { taskRecord } from './task-storage.js';

const iso = (column: SQL) => sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const catalogFields = sql`'id', id, 'tenantId', tenant_id, 'name', name, 'version', version,
  'archivedAt', ${iso(sql`archived_at`)}, 'deletedAt', NULL, 'createdAt', ${iso(sql`created_at`)}, 'updatedAt', ${iso(sql`updated_at`)}`;
const project = sql`jsonb_build_object(${catalogFields}, 'parentId', parent_id, 'key', key, 'description', description,
  'color', color, 'icon', icon, 'sensitivity', sensitivity, 'isInbox', is_inbox, 'estimateScheme', estimate_scheme)`;
const status = sql`jsonb_build_object(${catalogFields}, 'projectId', project_id, 'category', category, 'color', color,
  'rank', rank, 'isDefault', is_default, 'wipLimit', wip_limit)`;
const section = sql`jsonb_build_object(${catalogFields}, 'projectId', project_id, 'rank', rank)`;
const comment = sql`jsonb_build_object('id', id, 'tenantId', tenant_id, 'taskId', task_id, 'kind', kind, 'body', body,
  'authorActorId', author_actor_id, 'createdAt', ${iso(sql`created_at`)}, 'editedAt', ${iso(sql`edited_at`)}, 'deletedAt', NULL, 'version', version)`;
const relation = sql`jsonb_build_object('id', id, 'workspaceId', workspace_id, 'kind', kind, 'fromTaskId', from_task_id,
  'toTaskId', to_task_id, 'createdByActorId', created_by_actor_id, 'createdAt', ${iso(sql`created_at`)})`;

const size = (column: SQL) => sql`COALESCE(octet_length(${column}), 0)`;

export interface SyncSnapshotBudget {
  maxRows: number;
  maxBytes: number;
}

const SYNC_SNAPSHOT_BUDGET: SyncSnapshotBudget = { maxRows: 100_000, maxBytes: 64 * 1024 * 1024 };

interface Part {
  enabled: boolean;
  from: SQL;
  value: SQL;
  overhead: number;
  bytes: SQL;
}

const fits = sql`(SELECT fits FROM budget)`;
const collection = (part: Part) => part.enabled
  ? sql`COALESCE((SELECT jsonb_agg(value ORDER BY id) FROM (SELECT id, ${part.value} AS value ${part.from}) items WHERE ${fits}), '[]'::jsonb)`
  : sql`'[]'::jsonb`;
const measure = (part: Part) => sql`SELECT count(*) AS rows, COALESCE(sum(${part.overhead}::integer + ${part.bytes}), 0) AS bytes ${part.from}`;

const snapshotRows = z.object({ rows: z.tuple([z.object({
  seq: z.string().regex(/^\d+$/), snapshotRows: z.number().int(), snapshotBytes: z.number(), withinBudget: z.boolean(),
  workspace: workspaceSchema.nullable(), projects: z.array(projectSchema),
  statuses: z.array(statusSchema), sections: z.array(sectionSchema), labels: z.array(labelSchema), tasks: z.array(taskSchema),
  epics: z.array(epicSchema), comments: z.array(commentSchema), taskRelations: z.array(taskRelationSchema),
  epicBuckets: z.array(z.object({ epicId: z.uuid(), root: z.boolean(), pointsScheme: z.boolean(),
    statusCategory: statusCategorySchema, count: z.number().int(), estimate: z.number(), unestimated: z.number().int() })),
})]) });

export const createSyncSnapshotReader = (db: Db, budget: SyncSnapshotBudget = SYNC_SNAPSHOT_BUDGET): SyncSnapshotReader => ({
  read: async (tenantId, access) => {
    const projectScope = (column: SQL) => access.projectIds === null ? sql`true`
      : sql`${column} IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(access.projectIds)}::jsonb))`;
    const projectValue = access.sensitive ? project : sql`${project} || CASE WHEN sensitivity = 'sensitive'
      THEN jsonb_build_object('description', '[sensitive]') ELSE '{}'::jsonb END`;
    const taskValue = access.sensitive ? taskRecord : sql`${taskRecord} || CASE WHEN project_sensitivity = 'sensitive'
      THEN jsonb_build_object('description', '[sensitive]', 'externalRefs', '[]'::jsonb,
        'blockedReason', CASE WHEN blocked_reason IS NOT NULL THEN '[sensitive]' END) ELSE '{}'::jsonb END`;
    const commentTasks = access.sensitive ? sql`SELECT id FROM visible_tasks`
      : sql`SELECT id FROM visible_tasks WHERE project_sensitivity <> 'sensitive'`;
    const epicBuckets = access.tasks && access.epics ? sql`COALESCE((SELECT jsonb_agg(to_jsonb(b)) FROM (
      SELECT t.epic_id AS "epicId", true AS root, p.estimate_scheme = 'points' AS "pointsScheme", t.status_category AS "statusCategory",
        count(*)::integer AS count, COALESCE(sum(t.estimate), 0)::double precision AS estimate,
        (count(*) FILTER (WHERE t.estimate IS NULL))::integer AS unestimated
      FROM visible_tasks t JOIN live_projects p ON p.id = t.project_id
      JOIN epics e ON e.id = t.epic_id AND e.tenant_id = t.tenant_id AND e.deleted_at IS NULL
      WHERE t.parent_id IS NULL AND ${fits} GROUP BY t.epic_id, p.estimate_scheme = 'points', t.status_category
    ) b), '[]'::jsonb)` : sql`'[]'::jsonb`;
    const workspace = access.workspace ? sql`(SELECT jsonb_build_object('id', public_id, 'tenantId', id, 'slug', slug,
      'name', name, 'timezone', timezone, 'weekStart', week_start, 'locale', locale, 'createdAt', created_at)
      FROM tenants WHERE id = ${tenantId})` : sql`NULL`;
    const parts = {
      projects: { enabled: access.projects, from: sql`FROM live_projects`, value: projectValue, overhead: 512,
        bytes: sql`${size(sql`name`)} + ${size(sql`description`)}` },
      statuses: { enabled: access.statuses, overhead: 384, bytes: size(sql`name`), value: status,
        from: sql`FROM statuses WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND project_id IN (SELECT id FROM live_projects)` },
      sections: { enabled: access.sections, overhead: 384, bytes: size(sql`name`), value: section,
        from: sql`FROM sections WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND project_id IN (SELECT id FROM live_projects)` },
      labels: { enabled: access.labels, overhead: 384, bytes: size(sql`name`), value: labelRecord,
        from: sql`FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL` },
      tasks: { enabled: access.tasks, from: sql`FROM visible_tasks`, value: taskValue, overhead: 1024,
        bytes: sql`${size(sql`title`)} + ${size(sql`description`)} + ${size(sql`blocked_reason`)} + ${size(sql`external_refs::text`)} + ${size(sql`label_ids::text`)}` },
      epics: { enabled: access.epics, overhead: 768, bytes: sql`${size(sql`name`)} + ${size(sql`description`)}`, value: epicRecord,
        from: sql`FROM epics WHERE tenant_id = ${tenantId} AND deleted_at IS NULL` },
      comments: { enabled: access.tasks && access.comments, overhead: 384, bytes: size(sql`body`), value: comment,
        from: sql`FROM comments WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND task_id IN (${commentTasks})` },
      taskRelations: { enabled: access.tasks, overhead: 384, bytes: sql`0`, value: relation,
        from: sql`FROM task_relations WHERE tenant_id = ${tenantId}
          AND from_task_id IN (SELECT id FROM visible_tasks) AND to_task_id IN (SELECT id FROM visible_tasks)` },
    } satisfies Record<string, Part>;
    const measured = Object.values(parts).filter((part) => part.enabled).map(measure);
    const sizes = measured.length === 0 ? sql`SELECT 0 AS rows, 0 AS bytes` : sql.join(measured, sql` UNION ALL `);
    const result = await db.execute(sql`WITH
      live_projects AS (SELECT * FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${projectScope(sql`id`)}),
      visible_tasks AS (SELECT t.*, p.sensitivity AS project_sensitivity FROM tasks t JOIN live_projects p ON p.id = t.project_id
        WHERE t.tenant_id = ${tenantId} AND t.deleted_at IS NULL),
      totals AS (SELECT COALESCE(sum(rows), 0) AS rows, COALESCE(sum(bytes), 0) AS bytes FROM (${sizes}) sizes),
      budget AS (SELECT rows::integer AS rows, bytes::double precision AS bytes,
        rows <= ${budget.maxRows}::bigint AND bytes <= ${budget.maxBytes}::bigint AS fits FROM totals)
    SELECT ${changeHead(tenantId)} AS seq, (SELECT rows FROM budget) AS "snapshotRows", (SELECT bytes FROM budget) AS "snapshotBytes", ${fits} AS "withinBudget",
      ${workspace} AS workspace,
      ${collection(parts.projects)} AS projects,
      ${collection(parts.statuses)} AS statuses,
      ${collection(parts.sections)} AS sections,
      ${collection(parts.labels)} AS labels,
      ${collection(parts.tasks)} AS tasks,
      ${collection(parts.epics)} AS epics,
      ${collection(parts.comments)} AS comments,
      ${collection(parts.taskRelations)} AS "taskRelations",
      ${epicBuckets} AS "epicBuckets"`);
    const { snapshotRows: rows, snapshotBytes: bytes, withinBudget, ...snapshot } = snapshotRows.parse(result).rows[0];
    return withinBudget ? snapshot : { overBudget: { rows, bytes, maxRows: budget.maxRows, maxBytes: budget.maxBytes } };
  },
});
