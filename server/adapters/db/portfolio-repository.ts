import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { epicSchema, projectSchema, statusCategorySchema } from '@taskoid/domain';
import type { PortfolioRepository } from '#core/portfolio-port.js';
import { windowRanges } from './portfolio-window.js';

const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const association = z.object({ projectId: z.uuid(), epicId: z.uuid().nullable() });
const rowSchema = z.object({
  timezone: z.string(), today: date,
  projects: z.array(projectSchema.pick({ id: true, key: true, name: true, color: true, estimateScheme: true })
    .extend({ createdAt: instant, updatedAt: instant })),
  epics: z.array(epicSchema.pick({ id: true, ref: true, name: true, color: true, rank: true, state: true, startOn: true, targetOn: true })
    .extend({ createdAt: date, updatedAt: instant, startedAt: date.nullable(), completedAt: date.nullable(), cancelledAt: date.nullable() })),
  tasks: z.array(association.extend({
    root: z.boolean(), statusCategory: statusCategorySchema, estimate: z.number().nullable(), pointsScheme: z.boolean(), createdOn: date,
    updatedAt: instant, linkSeq: z.string().regex(/^[0-9]+$/).nullable(), blocked: z.boolean(),
  })),
  activity: z.array(association.extend({ firstOn: date, lastActivityAt: instant })),
  ticks: z.array(association.extend({
    id: z.uuid(), at: instant, host: z.string(), nativeSessionId: z.string(), nativeThreadId: z.string().nullable(),
    t3EnvironmentId: z.string().nullable(), t3ThreadId: z.string().nullable(),
    agentKind: z.enum(['claude-code', 'codex', 't3-code', 'antigravity', 'other']),
    state: z.enum(['active', 'idle', 'waiting', 'interrupted', 'failed', 'ended']),
  })),
});
const rowsSchema = z.object({ rows: z.array(rowSchema) });
const timezoneRowsSchema = z.object({ rows: z.array(z.object({ timezone: z.string() })) });

const WORKSPACE_GONE = 'Resolved workspace disappeared before portfolio read';
type QueryExecutor = { execute: (query: SQL) => Promise<unknown> };

const tenantTimezone = async (db: QueryExecutor, tenantId: string) => {
  const row = timezoneRowsSchema.parse(await db.execute(sql`SELECT timezone FROM tenants WHERE id = ${tenantId}`)).rows[0];
  if (row === undefined) throw new Error(WORKSPACE_GONE);
  return row.timezone;
};

export const createPortfolioRepository = (db: QueryExecutor): PortfolioRepository => ({
  read: async (tenantId, query, options) => {
    const projectScope = options.projectIds === null ? sql`true` : sql`id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(options.projectIds)}::jsonb))`;
    let tz = options.withTicks ? await tenantTimezone(db, tenantId) : null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const ranges = tz === null ? [] : windowRanges(query.from, query.to, tz);
      const result = await db.execute(sql`
      WITH workspace AS (
        SELECT timezone, (${options.at}::timestamptz AT TIME ZONE timezone)::date AS today FROM tenants WHERE id = ${tenantId}
      ), readable_projects AS (
        SELECT id, key, name, color, created_at, updated_at, archived_at, sensitivity, estimate_scheme
        FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${projectScope}
      ), log_projects AS (
        SELECT id FROM readable_projects WHERE ${options.includeSensitive} OR sensitivity <> 'sensitive'
      ), active_projects AS (
        SELECT id, key, name, color, created_at AS "createdAt", updated_at AS "updatedAt", estimate_scheme AS "estimateScheme"
        FROM readable_projects WHERE archived_at IS NULL
      ), readable_tasks AS (
        SELECT t.id, t.epic_id, t.project_id, t.parent_id, t.status_category, t.estimate, t.created_at, t.updated_at, t.epic_link_seq, t.blocked,
          p.estimate_scheme = 'points' AS points_scheme
        FROM tasks t JOIN readable_projects p ON p.id = t.project_id
        WHERE ${options.withTasks} AND t.tenant_id = ${tenantId} AND t.deleted_at IS NULL
      ), blocked_tasks AS (
        SELECT DISTINCT r.to_task_id FROM task_relations r JOIN readable_tasks b ON b.id = r.from_task_id
        WHERE r.tenant_id = ${tenantId} AND r.kind = 'blocks' AND b.status_category NOT IN ('completed','cancelled')
      ), task_rows AS (
        SELECT t.project_id AS "projectId", t.epic_id AS "epicId", t.parent_id IS NULL AS root,
          t.status_category AS "statusCategory", t.estimate, t.updated_at AS "updatedAt", t.epic_link_seq::text AS "linkSeq", t.points_scheme AS "pointsScheme",
          (t.created_at AT TIME ZONE w.timezone)::date AS "createdOn",
          (t.status_category NOT IN ('completed','cancelled') AND (t.blocked OR t.id IN (SELECT to_task_id FROM blocked_tasks))) AS blocked
        FROM readable_tasks t CROSS JOIN workspace w
      ), epic_rows AS (
        SELECT e.id, 'E-' || e.ref_number AS ref, e.name, e.color, e.rank, e.state, e.start_on AS "startOn", e.target_on AS "targetOn",
          (e.created_at AT TIME ZONE w.timezone)::date AS "createdAt", e.updated_at AS "updatedAt", (e.started_at AT TIME ZONE w.timezone)::date AS "startedAt",
          (e.completed_at AT TIME ZONE w.timezone)::date AS "completedAt", (e.cancelled_at AT TIME ZONE w.timezone)::date AS "cancelledAt"
        FROM epics e CROSS JOIN workspace w WHERE ${options.withEpics} AND e.tenant_id = ${tenantId} AND e.deleted_at IS NULL
          AND (${options.projectIds === null} OR EXISTS (SELECT 1 FROM readable_tasks t WHERE t.epic_id = e.id))
      ), visible_log_links AS (
        SELECT DISTINCT t.project_id, t.epic_id, lt.work_log_id
        FROM worklog_tasks lt JOIN readable_tasks t ON t.id = lt.task_id JOIN log_projects p ON p.id = t.project_id
        WHERE ${options.withTicks} AND lt.tenant_id = ${tenantId}
      ), log_activity AS (
        SELECT a.project_id AS "projectId", a.epic_id AS "epicId",
          min((l.started_at AT TIME ZONE w.timezone)::date) AS "firstOn", max(l.last_activity_at) AS "lastActivityAt"
        FROM visible_log_links a JOIN work_logs l ON l.id = a.work_log_id CROSS JOIN workspace w
        WHERE l.tenant_id = ${tenantId}
          AND (l.project_id IS NULL OR l.project_id IN (SELECT id FROM log_projects))
        GROUP BY a.project_id, a.epic_id, w.timezone
      ), window_ranges AS MATERIALIZED (
        SELECT to_timestamp("startsAt" / 1000) AS starts_at, to_timestamp("endsAt" / 1000) AS ends_at
        FROM jsonb_to_recordset(${JSON.stringify(ranges)}::jsonb) AS r("startsAt" double precision, "endsAt" double precision)
      ), window_logs AS MATERIALIZED (
        SELECT l.id, l.started_at AS at, l.agent_kind AS "agentKind", l.state, l.host,
          l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId", l.t3_environment_id AS "t3EnvironmentId", l.t3_thread_id AS "t3ThreadId"
        FROM work_logs l
        WHERE l.tenant_id = ${tenantId}
          AND l.started_at < ((${query.to}::date + 2)::timestamp AT TIME ZONE 'UTC')
          AND l.last_activity_at >= ((${query.from}::date - 1)::timestamp AT TIME ZONE 'UTC')
          AND (l.project_id IS NULL OR l.project_id IN (SELECT id FROM log_projects))
          AND EXISTS (SELECT 1 FROM window_ranges r WHERE l.started_at < r.ends_at AND l.last_activity_at >= r.starts_at)
      ), tick_rows AS (
        SELECT a.project_id AS "projectId", a.epic_id AS "epicId", l.*
        FROM window_logs l CROSS JOIN LATERAL (
          SELECT DISTINCT t.project_id, t.epic_id
          -- OFFSET 0 prevents the planner from flattening these key lookups into per-log tenant scans.
          FROM (
            SELECT task_id, tenant_id FROM worklog_tasks WHERE work_log_id = l.id OFFSET 0
          ) lt CROSS JOIN LATERAL (
            SELECT project_id, epic_id, tenant_id FROM tasks WHERE id = lt.task_id AND deleted_at IS NULL OFFSET 0
          ) t
          WHERE ${options.withTasks} AND lt.tenant_id = ${tenantId} AND t.tenant_id = lt.tenant_id
            AND t.project_id IN (SELECT id FROM log_projects)
        ) a
      )
      SELECT timezone, today::text,
        COALESCE((SELECT json_agg(p) FROM active_projects p), '[]'::json) AS projects,
        COALESCE((SELECT json_agg(e ORDER BY e.rank, e.id) FROM epic_rows e), '[]'::json) AS epics,
        COALESCE((SELECT json_agg(t) FROM task_rows t), '[]'::json) AS tasks,
        COALESCE((SELECT json_agg(a) FROM log_activity a), '[]'::json) AS activity,
        COALESCE((SELECT json_agg(t ORDER BY t.at, t.id) FROM tick_rows t), '[]'::json) AS ticks
      FROM workspace`);
      const row = rowsSchema.parse(result).rows[0];
      if (row === undefined) throw new Error(WORKSPACE_GONE);
      if (tz === null || row.timezone === tz) return row;
      tz = row.timezone;
    }
    throw new Error('Workspace timezone changed repeatedly during portfolio read');
  },
});
