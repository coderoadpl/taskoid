import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { deriveWorkLogOpen, epicSchema, projectSchema, statusCategorySchema } from '@taskoid/domain';
import type { PortfolioRepository } from '#core/portfolio-port.js';
import type { Db } from './client.js';
import { workLogLinkedTasks, workLogsLinkedToSensitiveProjects, workLogTainted } from './work-log-visibility.js';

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
    threadUrl: z.string().nullable(), cwd: z.string().nullable(), repoRoot: z.string().nullable(),
    mappedEnvironmentId: z.string().nullable(),
  })),
});
const rowsSchema = z.object({ rows: z.array(rowSchema) });

export const createPortfolioRepository = (db: Db): PortfolioRepository => ({
  read: async (tenantId, query, options) => {
    const projectScope = options.projectIds === null ? sql`true` : sql`id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(options.projectIds)}::jsonb))`;
    const untainted = options.includeSensitive ? sql`true` : sql`NOT ${workLogTainted(
      { tenantId: sql`l.tenant_id`, id: sql`l.id`, sensitiveTainted: sql`l.sensitive_tainted` },
      sql`SELECT work_log_id FROM sensitive_log_ids`,
    )}`;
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
        SELECT DISTINCT r.to_task_id
        FROM task_relations r CROSS JOIN LATERAL (
          -- A UUID lookup stays bounded even when the planner underestimates the tenant's task count.
          SELECT tenant_id, deleted_at, status_category, project_id FROM tasks WHERE id = r.from_task_id OFFSET 0
        ) b
        WHERE ${options.withTasks} AND r.tenant_id = ${tenantId} AND r.kind = 'blocks' AND b.tenant_id = r.tenant_id
          AND b.deleted_at IS NULL AND b.status_category NOT IN ('completed','cancelled')
          AND b.project_id IN (SELECT id FROM readable_projects)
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
      ), sensitive_log_ids AS MATERIALIZED (
        ${workLogsLinkedToSensitiveProjects(sql`${tenantId}`)}
      ), visible_log_links AS (
        SELECT DISTINCT t.project_id, t.epic_id, lt.work_log_id
        FROM worklog_tasks lt JOIN readable_tasks t ON t.id = lt.task_id JOIN log_projects p ON p.id = t.project_id
        WHERE ${options.withTicks} AND lt.tenant_id = ${tenantId}
      ), log_activity AS (
        SELECT a.project_id AS "projectId", a.epic_id AS "epicId",
          min((l.started_at AT TIME ZONE w.timezone)::date) AS "firstOn", max(l.last_activity_at) AS "lastActivityAt"
        FROM visible_log_links a JOIN work_logs l ON l.id = a.work_log_id CROSS JOIN workspace w
        WHERE l.tenant_id = ${tenantId}
          AND ((${options.projectIds === null} AND l.project_id IS NULL) OR l.project_id IN (SELECT id FROM log_projects))
          AND ${untainted}
        GROUP BY a.project_id, a.epic_id, w.timezone
      ), window_dates AS (
        SELECT timezone, ${query.from}::date AS first_day, ${query.to}::date + 1 AS after_last_day,
          (${query.from}::date - 1)::timestamp AS left_from,
          least((${query.from}::date + 2)::timestamp, (${query.to}::date + 2)::timestamp) AS left_until,
          greatest((${query.to}::date - 1)::timestamp, least((${query.from}::date + 2)::timestamp, (${query.to}::date + 2)::timestamp)) AS right_from,
          (${query.to}::date + 2)::timestamp AS right_until
        FROM workspace WHERE ${options.withTicks}
      ), edge_strips AS (
        SELECT timezone, first_day, after_last_day, left_from AS strip_from, left_until AS strip_until FROM window_dates
        UNION ALL
        SELECT timezone, first_day, after_last_day, right_from AS strip_from, right_until AS strip_until FROM window_dates WHERE right_from < right_until
      ), changed_hours AS (
        SELECT strip_from, strip_until, timezone, utc_hour
        FROM edge_strips CROSS JOIN LATERAL generate_series(strip_from, strip_until - interval '1 hour', interval '1 hour') AS utc_hour
        WHERE ((utc_hour + interval '1 hour') AT TIME ZONE 'UTC' AT TIME ZONE timezone) - (utc_hour AT TIME ZONE 'UTC' AT TIME ZONE timezone) <> interval '1 hour'
      ), offset_changes AS (
        -- IANA offsets stay shorter than a day and change on whole seconds at most once per hour, so only the two window edges need scanning.
        SELECT strip_from, strip_until, utc_second
        FROM changed_hours CROSS JOIN LATERAL (
          SELECT utc_hour + seconds * interval '1 second' AS utc_second FROM generate_series(1, 3600) AS seconds
          WHERE ((utc_hour + seconds * interval '1 second') AT TIME ZONE 'UTC' AT TIME ZONE timezone)
            - ((utc_hour + (seconds - 1) * interval '1 second') AT TIME ZONE 'UTC' AT TIME ZONE timezone) <> interval '1 second'
          LIMIT 1
        ) AS change
      ), offset_segments AS (
        SELECT segment_start, lead(segment_start, 1, s.strip_until) OVER (PARTITION BY s.strip_from, s.strip_until ORDER BY segment_start) AS segment_end,
          (segment_start AT TIME ZONE 'UTC' AT TIME ZONE s.timezone) - segment_start AS utc_offset, s.first_day, s.after_last_day
        FROM edge_strips s CROSS JOIN LATERAL (
          SELECT s.strip_from AS segment_start
          UNION
          SELECT c.utc_second FROM offset_changes c WHERE c.strip_from = s.strip_from AND c.strip_until = s.strip_until
        ) AS starts
      ), window_ranges AS MATERIALIZED (
        SELECT starts_at AT TIME ZONE 'UTC' AS starts_at, ends_at AT TIME ZONE 'UTC' AS ends_at FROM (
          SELECT greatest(segment_start, first_day - utc_offset) AS starts_at, least(segment_end, after_last_day - utc_offset) AS ends_at
          FROM offset_segments
        ) AS clipped WHERE starts_at < ends_at
        UNION ALL
        SELECT left_until AT TIME ZONE 'UTC' AS starts_at, right_from AT TIME ZONE 'UTC' AS ends_at
        FROM window_dates WHERE left_until < right_from
      ), window_logs AS MATERIALIZED (
        SELECT l.id, l.started_at AS at, l.agent_kind AS "agentKind", l.state, l.host,
          l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId", l.t3_environment_id AS "t3EnvironmentId", l.t3_thread_id AS "t3ThreadId",
          l.thread_url AS "threadUrl", l.cwd, l.repo_root AS "repoRoot",
          (SELECT m.environment_id FROM t3_host_mappings m WHERE m.tenant_id = l.tenant_id AND m.host = l.host AND m.deleted_at IS NULL) AS "mappedEnvironmentId"
        FROM work_logs l
        WHERE l.tenant_id = ${tenantId}
          AND l.started_at < ((${query.to}::date + 2)::timestamp AT TIME ZONE 'UTC')
          AND l.last_activity_at >= ((${query.from}::date - 1)::timestamp AT TIME ZONE 'UTC')
          AND ((${options.projectIds === null} AND l.project_id IS NULL) OR l.project_id IN (SELECT id FROM log_projects))
          AND ${untainted}
          AND EXISTS (SELECT 1 FROM window_ranges r WHERE l.started_at < r.ends_at AND l.last_activity_at >= r.starts_at)
      ), tick_rows AS (
        SELECT a.project_id AS "projectId", a.epic_id AS "epicId", l.*
        FROM window_logs l CROSS JOIN LATERAL (
          SELECT DISTINCT t.project_id, t.epic_id
          FROM ${workLogLinkedTasks({ id: sql`l.id`, tenantId: sql`${tenantId}` })} t
          WHERE ${options.withTasks} AND t.project_id IN (SELECT id FROM log_projects)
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
    if (row === undefined) throw new Error('Resolved workspace disappeared before portfolio read');
    return {
      ...row,
      ticks: row.ticks.map(({ threadUrl, cwd, repoRoot, mappedEnvironmentId, ...tick }) => ({
        ...tick,
        open: deriveWorkLogOpen({ ...tick, threadUrl, cwd, repoRoot }, new Map(mappedEnvironmentId === null ? [] : [[tick.host, mappedEnvironmentId]])),
      })),
    };
  },
});
