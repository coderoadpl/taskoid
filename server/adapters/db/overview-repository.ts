import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  colorTokenSchema, deriveWorkLogOpen, encodePublicId, epicStateSchema, PUBLIC_ID_ALPHABET, statusCategorySchema, workLogStateSchema, type PublicIdPrefix,
} from '@taskoid/domain';
import type { OverviewRepository } from '#core/overview-port.js';
import type { Db } from './client.js';
import { yearZeroAsBc } from './task-storage.js';
import { workLogLinkedTasks, workLogsLinkedToSensitiveProjects, workLogVisible } from './work-log-visibility.js';

const logRef = { id: sql`l.id`, tenantId: sql`l.tenant_id` };
const linkedTasks = workLogLinkedTasks(logRef);
const linkedTasksIncludingDeleted = workLogLinkedTasks(logRef, 'including-deleted');

const count = z.number().int().nonnegative();
const instant = z.iso.datetime({ offset: true });
const taskSummary = z.object({ id: z.uuid(), ref: z.string(), title: z.string(), projectId: z.uuid() });
const agentKind = z.enum(['claude-code', 'codex', 't3-code', 'antigravity', 'other']);
const openSource = {
  nativeSessionId: z.string(), nativeThreadId: z.string().nullable(), t3EnvironmentId: z.string().nullable(), t3ThreadId: z.string().nullable(),
  threadUrl: z.string().nullable(), cwd: z.string().nullable(), repoRoot: z.string().nullable(), mappedEnvironmentId: z.string().nullable(),
};
const snapshotSchema = z.object({ rows: z.array(z.object({
  projects: z.array(z.object({
    id: z.uuid(), key: z.string(), name: z.string(), color: colorTokenSchema,
    openCount: count, startedCount: count, nextDueOn: z.iso.date().nullable(), lastActivityAt: instant,
  })),
  epics: z.array(z.object({
    id: z.uuid(), ref: z.string(), name: z.string(), state: epicStateSchema,
    buckets: z.array(z.object({
      root: z.boolean(), statusCategory: statusCategorySchema, pointsScheme: z.boolean(),
      count, estimate: z.number(), unestimated: count,
    })),
  })),
  blocked: z.array(taskSummary.extend({ blocked: z.boolean(), openBlockerCount: count })),
  candidates: z.array(taskSummary.extend({
    hasQuestion: z.boolean(), questionAt: instant.nullable(), reviewStatusId: z.uuid().nullable(), agentStatusAfter: z.string().nullable(), reviewAt: instant.nullable(),
  })),
  activeWorkLogs: z.array(z.object({
    id: z.uuid(), agentKind, projectId: z.uuid().nullable(), taskIds: z.array(z.uuid()), host: z.string(), lastActivityAt: instant, ...openSource,
  })),
  unroutedWorkLogs: z.array(z.object({
    id: z.uuid(), agentKind, state: workLogStateSchema, host: z.string(), title: z.string().nullable(), repositoryUrl: z.string().nullable(),
    lastActivityAt: instant, ...openSource,
  })),
})).length(1) });

const publicId = (prefix: PublicIdPrefix, uuid: string): string => z.string().parse(encodePublicId(prefix, uuid));
const hostEnvironment = (host: string, mappedEnvironmentId: string | null) => new Map(mappedEnvironmentId === null ? [] : [[host, mappedEnvironmentId]]);
const wireTask = <T extends z.output<typeof taskSummary>>(task: T) => ({
  ...task, id: publicId('tsk', task.id), projectId: publicId('prj', task.projectId),
});

export const taskAuditEntityId = (id: SQL) => sql`(
  SELECT 'tsk_' || string_agg(substr(${PUBLIC_ID_ALPHABET}, digit + 1, 1), '' ORDER BY start_bit)
  FROM generate_series(1, 126, 5) AS bits(start_bit)
  CROSS JOIN LATERAL (VALUES (substring(B'00' || ('x' || replace(${id}::text, '-', ''))::bit(128), start_bit, 5)::integer)) AS digits(digit)
)`;

const localDueDate = sql`CASE t.due->>'kind'
  WHEN 'date' THEN ${yearZeroAsBc(sql`t.due->>'date'`)}::date
  WHEN 'instant' THEN (${yearZeroAsBc(sql`t.due->>'at'`)}::timestamptz AT TIME ZONE w.timezone)::date END`;
const formatDueDate = (date: SQL) => sql`CASE WHEN ${date} < DATE '0001-01-01'
  THEN '0000-' || to_char(${date}::timestamp, 'MM-DD') ELSE to_char(${date}::timestamp, 'YYYY-MM-DD') END`;

export const overviewQuery = (
  tenantId: string,
  access: Parameters<OverviewRepository['read']>[1],
): SQL => {
  const projectScope = access.projectIds === null ? sql`true` : sql`id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(access.projectIds)}::jsonb))`;
  const targetFilter = access.filterProjectId === null ? sql`true` : sql`id = ${access.filterProjectId}::uuid`;
  const targetProjectFilter = (column: SQL) => access.filterProjectId === null ? sql`true` : sql`${column} = ${access.filterProjectId}::uuid`;
  return sql`
      WITH visible_projects AS MATERIALIZED (
        SELECT id, key, name, color, updated_at, archived_at, estimate_scheme
        FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND ${projectScope}
          AND (${access.includeSensitive} OR sensitivity <> 'sensitive')
      ), target_projects AS MATERIALIZED (
        SELECT * FROM visible_projects WHERE ${targetFilter}
      ), target_tasks AS MATERIALIZED (
        SELECT t.id, t.project_id, t.epic_id, t.parent_id, t.title, t.ref, t.status_id, t.status_category, t.blocked,
          t.updated_at, t.due, t.estimate, p.estimate_scheme, p.archived_at
        FROM tasks t JOIN target_projects p ON p.id = t.project_id
        WHERE ${access.withTasks} AND t.tenant_id = ${tenantId} AND t.deleted_at IS NULL
          ${access.filterProjectId === null ? sql`` : sql`AND t.project_id = ${access.filterProjectId}::uuid`}
      ), open_tasks AS MATERIALIZED (
        SELECT * FROM target_tasks
        WHERE status_category NOT IN ('completed','cancelled') AND archived_at IS NULL
      ), project_counts AS MATERIALIZED (
        SELECT t.project_id, count(*) FILTER (WHERE t.status_category NOT IN ('completed','cancelled'))::integer AS "openCount",
          count(*) FILTER (WHERE t.status_category = 'started')::integer AS "startedCount", max(t.updated_at) AS activity,
          min(d.local_date) FILTER (WHERE d.local_date BETWEEN DATE '0001-01-01 BC' AND DATE '9999-12-31') AS next_due
        FROM target_tasks t CROSS JOIN (SELECT timezone FROM tenants WHERE id = ${tenantId}) w
        CROSS JOIN LATERAL (VALUES (CASE WHEN t.status_category NOT IN ('completed','cancelled') THEN ${localDueDate} END)) d(local_date)
        GROUP BY t.project_id
      ), sensitive_log_ids AS MATERIALIZED (
        ${workLogsLinkedToSensitiveProjects(sql`${tenantId}`)}
      ), scoped_logs AS NOT MATERIALIZED (
        SELECT l.* FROM work_logs l WHERE ${access.withWorkLogs} AND l.tenant_id = ${tenantId}
          AND ${workLogVisible({ tenantId: sql`l.tenant_id`, id: sql`l.id`, projectId: sql`l.project_id`, sensitiveTainted: sql`l.sensitive_tainted` }, access,
            sql`SELECT work_log_id FROM sensitive_log_ids`)}
      ), log_activity AS (
        SELECT project_id, max(activity) AS activity FROM (
          SELECT l.project_id, max(l.last_activity_at) AS activity FROM scoped_logs l
          WHERE l.project_id IN (SELECT id FROM target_projects) GROUP BY l.project_id
          UNION ALL
          SELECT t.project_id, max(l.last_activity_at) AS activity FROM scoped_logs l
          JOIN LATERAL ${linkedTasks} t ON t.project_id IN (SELECT id FROM target_projects)
          WHERE ${access.withTasks} GROUP BY t.project_id
        ) log_sources GROUP BY project_id
      ), projects_output AS (
        SELECT p.id, p.key, p.name, p.color, coalesce(c."openCount", 0) AS "openCount",
          coalesce(c."startedCount", 0) AS "startedCount", ${formatDueDate(sql`c.next_due`)} AS "nextDueOn",
          greatest(p.updated_at, c.activity, l.activity) AS "lastActivityAt"
        FROM target_projects p LEFT JOIN project_counts c ON c.project_id = p.id
        LEFT JOIN log_activity l ON l.project_id = p.id WHERE p.archived_at IS NULL
      ), target_epics AS MATERIALIZED (
        SELECT DISTINCT t.epic_id FROM target_tasks t
        WHERE ${access.withEpics} AND t.parent_id IS NULL AND t.epic_id IS NOT NULL
      ), epic_buckets AS (
        ${access.filterProjectId === null
          ? sql`SELECT t.epic_id, true AS root, t.status_category AS "statusCategory", t.estimate_scheme = 'points' AS "pointsScheme",
              count(*)::integer AS count, coalesce(sum(t.estimate), 0)::double precision AS estimate,
              count(*) FILTER (WHERE t.estimate IS NULL)::integer AS unestimated
            FROM target_tasks t WHERE ${access.withEpics} AND t.parent_id IS NULL AND t.epic_id IS NOT NULL GROUP BY 1, 2, 3, 4`
          : sql`SELECT t.epic_id, true AS root, t.status_category AS "statusCategory", p.estimate_scheme = 'points' AS "pointsScheme",
              count(*)::integer AS count, coalesce(sum(t.estimate), 0)::double precision AS estimate,
              count(*) FILTER (WHERE t.estimate IS NULL)::integer AS unestimated
            FROM target_epics te
            JOIN tasks t ON t.tenant_id = ${tenantId} AND t.epic_id = te.epic_id AND t.deleted_at IS NULL AND t.parent_id IS NULL
            JOIN visible_projects p ON p.id = t.project_id
            WHERE ${access.withTasks} AND ${access.withEpics} GROUP BY 1, 2, 3, 4`}
      ), epic_progress AS (
        SELECT epic_id, jsonb_agg(to_jsonb(b) - 'epic_id') AS buckets FROM epic_buckets b GROUP BY epic_id
      ), epics_output AS (
        SELECT e.id, 'E-' || e.ref_number AS ref, e.name, e.state, coalesce(b.buckets, '[]'::jsonb) AS buckets
        FROM epics e LEFT JOIN epic_progress b ON b.epic_id = e.id
        WHERE ${access.withEpics} AND e.tenant_id = ${tenantId} AND e.deleted_at IS NULL
          AND (${access.filterProjectId === null && access.projectIds === null && access.includeSensitive}
            OR e.id IN (SELECT epic_id FROM target_epics))
      ), blocking_relations AS MATERIALIZED (
        SELECT r.from_task_id, r.to_task_id
        FROM task_relations r
        WHERE ${access.withTasks} AND r.tenant_id = ${tenantId} AND r.kind = 'blocks'
      ), open_blockers AS MATERIALIZED (
        SELECT r.to_task_id, count(*)::integer AS total
        FROM blocking_relations r
        JOIN LATERAL (
          SELECT t.project_id, t.tenant_id, t.deleted_at, t.status_category
          FROM tasks t WHERE t.id = r.to_task_id LIMIT 1
        ) t ON t.tenant_id = ${tenantId} AND t.deleted_at IS NULL
          AND t.status_category NOT IN ('completed','cancelled')
        JOIN target_projects tp ON tp.id = t.project_id AND tp.archived_at IS NULL
        JOIN LATERAL (
          SELECT b.project_id, b.tenant_id, b.deleted_at, b.status_category
          FROM tasks b WHERE b.id = r.from_task_id LIMIT 1
        ) b ON b.tenant_id = ${tenantId} AND b.deleted_at IS NULL
          AND b.status_category NOT IN ('completed','cancelled')
        JOIN visible_projects p ON p.id = b.project_id
        GROUP BY r.to_task_id
      ), blocked_output AS (
        SELECT t.id, t.ref, t.title, t.project_id AS "projectId", t.blocked, coalesce(b.total, 0) AS "openBlockerCount"
        FROM open_tasks t LEFT JOIN open_blockers b ON b.to_task_id = t.id
        WHERE t.blocked
        UNION ALL
        SELECT t.id, t.ref, t.title, t.project_id AS "projectId", t.blocked, b.total AS "openBlockerCount"
        FROM open_blockers b
        JOIN LATERAL (
          SELECT t.id, t.ref, t.title, t.project_id, t.blocked, t.tenant_id, t.deleted_at
          FROM tasks t WHERE t.id = b.to_task_id LIMIT 1
        ) t ON t.tenant_id = ${tenantId} AND t.deleted_at IS NULL AND NOT t.blocked
      ), unanswered_questions AS (
        SELECT task_id, min(created_at) AS "questionAt"
        FROM (
          SELECT c.task_id, c.kind, c.created_at,
            bool_or(c.kind = 'answer') OVER (
              PARTITION BY c.task_id
              ORDER BY c.created_at DESC, c.id DESC
              ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
            ) AS has_later_answer
          FROM comments c
          JOIN actors a ON a.id = c.author_actor_id AND a.tenant_id = c.tenant_id
          WHERE ${access.withComments} AND c.tenant_id = ${tenantId} AND c.deleted_at IS NULL
            AND ((c.kind = 'question' AND a.kind = 'agent') OR (c.kind = 'answer' AND a.kind = 'human'))
        ) ordered
        WHERE kind = 'question' AND NOT has_later_answer
        GROUP BY task_id
      ), question_candidates AS (
        SELECT t.id, t.ref, t.title, t.project_id, q."questionAt"
        FROM unanswered_questions q
        JOIN LATERAL (
          SELECT t.id, t.ref, t.title, t.project_id, t.tenant_id, t.deleted_at, t.status_category
          FROM tasks t WHERE t.id = q.task_id LIMIT 1
        ) t ON ${access.withTasks} AND t.tenant_id = ${tenantId} AND t.deleted_at IS NULL
          AND t.status_category NOT IN ('completed','cancelled')
        JOIN target_projects p ON p.id = t.project_id AND p.archived_at IS NULL
      ), review_tasks AS MATERIALIZED (
        SELECT t.id, t.ref, t.title, t.project_id, t.status_id FROM open_tasks t
        WHERE (t.status_id IN (
          SELECT s.id FROM statuses s WHERE s.tenant_id = ${tenantId} AND lower(s.name) = 'review' AND s.deleted_at IS NULL
        )) IS TRUE
      ), review_candidates AS (
        SELECT t.id, t.ref, t.title, t.project_id, t.status_id,
          CASE WHEN a.kind = 'agent' THEN jsonb_path_query_first(last_move.changes, '$[*] ? (@.field == "statusId").after') #>> '{}' END AS "agentStatusAfter",
          CASE WHEN a.kind = 'agent' THEN last_move.at END AS "reviewAt"
        FROM review_tasks t LEFT JOIN LATERAL (
          SELECT e.actor_id, e.changes, e.at FROM audit_events e
          WHERE e.tenant_id = ${tenantId} AND e.entity_type = 'task' AND e.entity_id = ${taskAuditEntityId(sql`t.id`)}
            AND e.changes @> '[{"field":"statusId"}]'::jsonb
          ORDER BY e.seq DESC LIMIT 1
        ) last_move ON true
        LEFT JOIN actors a ON a.id = last_move.actor_id AND a.tenant_id = ${tenantId}
      ), decision_candidates AS (
        SELECT coalesce(q.id, r.id) AS id, coalesce(q.ref, r.ref) AS ref, coalesce(q.title, r.title) AS title,
          coalesce(q.project_id, r.project_id) AS "projectId", q.id IS NOT NULL AS "hasQuestion",
          q."questionAt", r.status_id AS "reviewStatusId", r."agentStatusAfter", r."reviewAt"
        FROM question_candidates q FULL JOIN review_candidates r ON r.id = q.id
      ), logs_output AS (
        SELECT l.id, l.agent_kind AS "agentKind", l.project_id AS "projectId", links.tasks AS "taskIds", l.host,
          l.last_activity_at AS "lastActivityAt", l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId",
          l.t3_environment_id AS "t3EnvironmentId", l.t3_thread_id AS "t3ThreadId", l.thread_url AS "threadUrl", l.cwd, l.repo_root AS "repoRoot",
          m.environment_id AS "mappedEnvironmentId"
        FROM scoped_logs l LEFT JOIN t3_host_mappings m ON m.tenant_id = l.tenant_id AND m.host = l.host AND m.deleted_at IS NULL CROSS JOIN LATERAL (
          SELECT coalesce(jsonb_agg(t.id ORDER BY t.id) FILTER (WHERE ${access.withTasks} AND p.id IS NOT NULL AND t.deleted_at IS NULL AND ${targetProjectFilter(sql`t.project_id`)}), '[]'::jsonb) AS tasks,
            count(*) FILTER (WHERE p.id IS NOT NULL AND t.deleted_at IS NULL) AS visible, count(*) AS total
          FROM ${linkedTasksIncludingDeleted} t LEFT JOIN visible_projects p ON p.id = t.project_id
        ) links
        WHERE l.state = 'active'
          AND (${access.filterProjectId === null
            ? sql`l.project_id IS NOT NULL OR links.visible > 0 OR (${access.withUnrouted} AND links.total = 0)`
            : sql`l.project_id IN (SELECT id FROM target_projects)`})
      ), unrouted_output AS (
        SELECT l.id, l.agent_kind AS "agentKind", l.state, l.host, l.title, l.repository_url AS "repositoryUrl",
          l.last_activity_at AS "lastActivityAt", l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId",
          l.t3_environment_id AS "t3EnvironmentId", l.t3_thread_id AS "t3ThreadId", l.thread_url AS "threadUrl", l.cwd, l.repo_root AS "repoRoot",
          m.environment_id AS "mappedEnvironmentId"
        FROM scoped_logs l LEFT JOIN t3_host_mappings m ON m.tenant_id = l.tenant_id AND m.host = l.host AND m.deleted_at IS NULL
        WHERE ${access.filterProjectId === null && access.withUnrouted} AND l.project_id IS NULL AND NOT EXISTS (
          SELECT 1 FROM ${linkedTasks} t
          WHERE t.project_id NOT IN (SELECT p.id FROM visible_projects p)
        )
        ORDER BY l.last_activity_at DESC, l.id LIMIT ${access.unroutedLimit}
      ) SELECT
        coalesce((SELECT jsonb_agg(p ORDER BY p."lastActivityAt" DESC, p.id) FROM projects_output p), '[]'::jsonb) AS projects,
        coalesce((SELECT jsonb_agg(e ORDER BY e.ref, e.id) FROM epics_output e), '[]'::jsonb) AS epics,
        coalesce((SELECT jsonb_agg(b ORDER BY b.ref, b.id) FROM blocked_output b), '[]'::jsonb) AS blocked,
        coalesce((SELECT jsonb_agg(c ORDER BY c.ref, c.id) FROM decision_candidates c), '[]'::jsonb) AS candidates,
        coalesce((SELECT jsonb_agg(l ORDER BY l."lastActivityAt" DESC, l.id) FROM logs_output l), '[]'::jsonb) AS "activeWorkLogs",
        coalesce((SELECT jsonb_agg(u ORDER BY u."lastActivityAt" DESC, u.id) FROM unrouted_output u), '[]'::jsonb) AS "unroutedWorkLogs"
    `;
};

export const createOverviewRepository = (db: Db): OverviewRepository => ({
  read: async (tenantId, access) => {
    const result = await db.execute(overviewQuery(tenantId, access));
    const [snapshot] = snapshotSchema.parse(result).rows;
    if (!snapshot) throw new Error('Overview query returned no result');
    return {
      projects: snapshot.projects.map((p) => ({ ...p, id: publicId('prj', p.id), lastActivityAt: new Date(p.lastActivityAt).toISOString() })),
      epics: snapshot.epics.map((e) => ({ ...e, id: publicId('epc', e.id) })),
      blocked: snapshot.blocked.map(wireTask),
      needsDecision: snapshot.candidates.flatMap(({ id, ref, title, projectId, hasQuestion, questionAt, reviewStatusId, agentStatusAfter, reviewAt }) => {
        const reasons: ('agentQuestion' | 'agentReview')[] = [];
        const hasReview = reviewStatusId !== null && agentStatusAfter === publicId('sts', reviewStatusId);
        if (hasQuestion) reasons.push('agentQuestion');
        if (hasReview) reasons.push('agentReview');
        if (reasons.length === 0) return [];
        const qAt = hasQuestion && questionAt !== null ? new Date(questionAt).toISOString() : null;
        const rAt = hasReview && reviewAt !== null ? new Date(reviewAt).toISOString() : null;
        const waitingSince = qAt !== null && rAt !== null ? (Date.parse(qAt) <= Date.parse(rAt) ? qAt : rAt) : (qAt ?? rAt);
        return [wireTask({ id, ref, title, projectId, reasons, ...(waitingSince === null ? {} : { waitingSince }) })];
      }),
      activeWorkLogs: snapshot.activeWorkLogs.map(({ id, agentKind, projectId, taskIds, host, lastActivityAt, mappedEnvironmentId, ...source }) => ({
        id: publicId('wl', id), agentKind, projectId: projectId === null ? null : publicId('prj', projectId), host,
        lastActivityAt: new Date(lastActivityAt).toISOString(),
        taskIds: taskIds.map((task) => publicId('tsk', task)),
        open: deriveWorkLogOpen({ ...source, agentKind, host }, hostEnvironment(host, mappedEnvironmentId)),
      })),
      unroutedWorkLogs: snapshot.unroutedWorkLogs.map(({ id, agentKind, state, host, title, repositoryUrl, lastActivityAt, mappedEnvironmentId, ...source }) => ({
        id: publicId('wl', id), agentKind, state, host, title, repoRoot: source.repoRoot, cwd: source.cwd, repositoryUrl,
        lastActivityAt: new Date(lastActivityAt).toISOString(),
        open: deriveWorkLogOpen({ ...source, agentKind, host }, hostEnvironment(host, mappedEnvironmentId)),
      })),
    };
  },
});
