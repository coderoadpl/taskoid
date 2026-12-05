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

const collection = (enabled: boolean, query: SQL) => enabled
  ? sql`COALESCE((SELECT jsonb_agg(value ORDER BY id) FROM (${query}) items), '[]'::jsonb)`
  : sql`'[]'::jsonb`;
const snapshotRows = z.object({ rows: z.tuple([z.object({
  seq: z.string().regex(/^\d+$/), workspace: workspaceSchema.nullable(), projects: z.array(projectSchema),
  statuses: z.array(statusSchema), sections: z.array(sectionSchema), labels: z.array(labelSchema), tasks: z.array(taskSchema),
  epics: z.array(epicSchema), comments: z.array(commentSchema), taskRelations: z.array(taskRelationSchema),
  epicBuckets: z.array(z.object({ epicId: z.uuid(), root: z.boolean(), pointsScheme: z.boolean(),
    statusCategory: statusCategorySchema, count: z.number().int(), estimate: z.number(), unestimated: z.number().int() })),
})]) });

export const createSyncSnapshotReader = (db: Db): SyncSnapshotReader => ({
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
      WHERE t.parent_id IS NULL GROUP BY t.epic_id, p.estimate_scheme = 'points', t.status_category
    ) b), '[]'::jsonb)` : sql`'[]'::jsonb`;
    const workspace = access.workspace ? sql`(SELECT jsonb_build_object('id', public_id, 'tenantId', id, 'slug', slug,
      'name', name, 'timezone', timezone, 'weekStart', week_start, 'locale', locale, 'createdAt', created_at)
      FROM tenants WHERE id = ${tenantId})` : sql`NULL`;
    const result = await db.execute(sql`WITH
      live_projects AS (SELECT * FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${projectScope(sql`id`)}),
      visible_tasks AS (SELECT t.*, p.sensitivity AS project_sensitivity FROM tasks t JOIN live_projects p ON p.id = t.project_id
        WHERE t.tenant_id = ${tenantId} AND t.deleted_at IS NULL)
    SELECT ${changeHead(tenantId)} AS seq, ${workspace} AS workspace,
      ${collection(access.projects, sql`SELECT id, ${projectValue} AS value FROM live_projects`)} AS projects,
      ${collection(access.statuses, sql`SELECT id, ${status} AS value FROM statuses WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND project_id IN (SELECT id FROM live_projects)`)} AS statuses,
      ${collection(access.sections, sql`SELECT id, ${section} AS value FROM sections WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND project_id IN (SELECT id FROM live_projects)`)} AS sections,
      ${collection(access.labels, sql`SELECT id, ${labelRecord} AS value FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL`)} AS labels,
      ${collection(access.tasks, sql`SELECT id, ${taskValue} AS value FROM visible_tasks`)} AS tasks,
      ${collection(access.epics, sql`SELECT id, ${epicRecord} AS value FROM epics WHERE tenant_id = ${tenantId} AND deleted_at IS NULL`)} AS epics,
      ${collection(access.tasks && access.comments, sql`SELECT id, ${comment} AS value FROM comments WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND task_id IN (${commentTasks})`)} AS comments,
      ${collection(access.tasks, sql`SELECT id, ${relation} AS value FROM task_relations WHERE tenant_id = ${tenantId}
        AND from_task_id IN (SELECT id FROM visible_tasks) AND to_task_id IN (SELECT id FROM visible_tasks)`)} AS "taskRelations",
      ${epicBuckets} AS "epicBuckets"`);
    return snapshotRows.parse(result).rows[0];
  },
});
