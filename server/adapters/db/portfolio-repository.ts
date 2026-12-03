import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { epicSchema, projectSchema, statusCategorySchema } from '@taskoid/domain';
import type { PortfolioRepository } from '#core/portfolio-port.js';
import type { Db } from './client.js';

const date = z.iso.date();
const instant = z.iso.datetime({ offset: true });
const association = z.object({ projectId: z.uuid(), epicId: z.uuid().nullable() });
const rowSchema = z.object({
  timezone: z.string(), today: date,
  projects: z.array(projectSchema.pick({ id: true, key: true, name: true, color: true, estimateScheme: true })
    .extend({ createdAt: instant, updatedAt: instant })),
  epics: z.array(epicSchema.pick({ id: true, ref: true, name: true, color: true, rank: true, state: true, startOn: true, targetOn: true })
    .extend({ createdAt: date, startedAt: date.nullable(), completedAt: date.nullable(), cancelledAt: date.nullable() })),
  tasks: z.array(association.extend({
    root: z.boolean(), statusCategory: statusCategorySchema, estimate: z.number().nullable(), createdOn: date,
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

export const createPortfolioRepository = (db: Db): PortfolioRepository => ({
  read: async (tenantId, query, options) => {
    const projectScope = options.projectIds === null ? sql`true` : sql`id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(options.projectIds)}::jsonb))`;
    const result = await db.execute(sql`
      WITH workspace AS (
        SELECT timezone, (${options.at}::timestamptz AT TIME ZONE timezone)::date AS today FROM tenants WHERE id = ${tenantId}
      ), active_projects AS (
        SELECT id, key, name, color, created_at AS "createdAt", updated_at AS "updatedAt", estimate_scheme AS "estimateScheme"
        FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND archived_at IS NULL AND ${projectScope}
          AND (${options.includeSensitive} OR sensitivity <> 'sensitive')
      ), live_tasks AS (
        SELECT t.id, t.epic_id, t.project_id, t.parent_id, t.status_category, t.estimate, t.created_at, t.updated_at, t.epic_link_seq, t.blocked
        FROM tasks t JOIN active_projects p ON p.id = t.project_id
        WHERE ${options.withTasks} AND t.tenant_id = ${tenantId} AND t.deleted_at IS NULL
      ), task_rows AS (
        SELECT t.project_id AS "projectId", t.epic_id AS "epicId", t.parent_id IS NULL AS root,
          t.status_category AS "statusCategory", t.estimate, t.updated_at AS "updatedAt", t.epic_link_seq::text AS "linkSeq",
          (t.created_at AT TIME ZONE w.timezone)::date AS "createdOn",
          (t.status_category NOT IN ('completed','cancelled') AND (t.blocked OR EXISTS (
            SELECT 1 FROM task_relations r JOIN live_tasks b ON b.id = r.from_task_id
            WHERE r.tenant_id = ${tenantId} AND r.to_task_id = t.id AND r.kind = 'blocks' AND b.status_category NOT IN ('completed','cancelled')
          ))) AS blocked
        FROM live_tasks t CROSS JOIN workspace w
      ), epic_rows AS (
        SELECT e.id, 'E-' || e.ref_number AS ref, e.name, e.color, e.rank, e.state, e.start_on AS "startOn", e.target_on AS "targetOn",
          (e.created_at AT TIME ZONE w.timezone)::date AS "createdAt", (e.started_at AT TIME ZONE w.timezone)::date AS "startedAt",
          (e.completed_at AT TIME ZONE w.timezone)::date AS "completedAt", (e.cancelled_at AT TIME ZONE w.timezone)::date AS "cancelledAt"
        FROM epics e CROSS JOIN workspace w WHERE ${options.withEpics} AND e.tenant_id = ${tenantId} AND e.deleted_at IS NULL
          AND (${options.projectIds === null && options.includeSensitive} OR EXISTS (SELECT 1 FROM live_tasks t WHERE t.epic_id = e.id))
      ), visible_log_links AS (
        SELECT DISTINCT t.project_id, t.epic_id, lt.work_log_id
        FROM worklog_tasks lt JOIN live_tasks t ON t.id = lt.task_id
        WHERE ${options.withTicks} AND lt.tenant_id = ${tenantId}
      ), linked_logs AS (
        SELECT a.project_id AS "projectId", a.epic_id AS "epicId", l.id, l.started_at AS at,
          (l.started_at AT TIME ZONE w.timezone)::date AS day, l.last_activity_at AS "lastActivityAt", l.agent_kind AS "agentKind", l.state, l.host,
          l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId", l.t3_environment_id AS "t3EnvironmentId", l.t3_thread_id AS "t3ThreadId"
        FROM visible_log_links a JOIN work_logs l ON l.id = a.work_log_id CROSS JOIN workspace w
        WHERE l.tenant_id = ${tenantId}
          AND (l.project_id IS NULL OR EXISTS (SELECT 1 FROM active_projects p WHERE p.id = l.project_id))
      ), log_activity AS (
        SELECT "projectId", "epicId", min(day) AS "firstOn", max("lastActivityAt") AS "lastActivityAt"
        FROM linked_logs GROUP BY "projectId", "epicId"
      ), tick_rows AS (
        SELECT "projectId", "epicId", id, at, "agentKind", state, host, "nativeSessionId", "nativeThreadId", "t3EnvironmentId", "t3ThreadId"
        FROM linked_logs WHERE day BETWEEN ${query.from}::date AND ${query.to}::date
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
    return row;
  },
});
