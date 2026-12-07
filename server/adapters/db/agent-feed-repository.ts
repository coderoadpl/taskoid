import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { auditSourceSchema, deriveWorkLogOpen, fieldChangeSchema, workLogAgentKindSchema, workLogStateSchema } from '@taskoid/domain';
import type { AgentFeedBound, AgentFeedRepository } from '#core/agent-feed-port.js';
import { publicUuid } from './audit-repository.js';
import type { Db } from './client.js';
import { taskAuditEntityId } from './overview-repository.js';
import { projectInScope, workLogVisible } from './work-log-visibility.js';

const scanned = { at: z.string(), id: z.uuid(), visible: z.boolean() };
const workLogRowsSchema = z.object({ rows: z.array(z.object({
  ...scanned, agentKind: workLogAgentKindSchema, state: workLogStateSchema, host: z.string(), projectId: z.uuid().nullable(),
  title: z.string().nullable(), summary: z.string().nullable(), taskIds: z.array(z.uuid()),
  nativeSessionId: z.string(), nativeThreadId: z.string().nullable(), t3EnvironmentId: z.string().nullable(), t3ThreadId: z.string().nullable(),
  threadUrl: z.string().nullable(), cwd: z.string().nullable(), repoRoot: z.string().nullable(), mappedEnvironmentId: z.string().nullable(),
})) });
const auditRowsSchema = z.object({ rows: z.array(z.object({
  ...scanned, seq: z.string(), action: z.string(), entityType: z.string(), entityId: z.string(), projectId: z.uuid().nullable(),
  actorId: z.uuid(), agentKind: workLogAgentKindSchema, host: z.string().nullable(), source: auditSourceSchema, changes: z.array(fieldChangeSchema),
})) });

const flag = (value: boolean) => sql`${value}::boolean`;
const microseconds = (at: SQL) => sql`to_char(${at} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const below = (at: SQL, id: SQL, after: AgentFeedBound | null) => after === null ? sql`true`
  : after.inclusive ? sql`(${at}, ${id}) <= (${after.at}::timestamptz, ${after.id}::uuid)`
    : sql`(${at}, ${id}) < (${after.at}::timestamptz, ${after.id}::uuid)`;
const lastScanned = <T extends { at: string; id: string }>(rows: T[], batch: number) => {
  const last = rows.at(-1);
  return rows.length >= batch && last ? { at: last.at, id: last.id } : null;
};

const taskEntity = publicUuid(sql`s.entity_id`, 'tsk');
const commentEntity = publicUuid(sql`s.entity_id`, 'cmt');
const workLogEntity = publicUuid(sql`s.entity_id`, 'wl');
const projectEntity = publicUuid(sql`s.entity_id`, 'prj');
const statusEntity = publicUuid(sql`s.entity_id`, 'sts');
const sectionEntity = publicUuid(sql`s.entity_id`, 'sec');
const commentTaskEntity = taskAuditEntityId(sql`ct.id`);
const movedText = sql`(moved.v #>> '{}')`;
const movedProject = sql`coalesce(${publicUuid(movedText, 'prj')}, CASE WHEN ${movedText} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ${movedText}::uuid END)`;
const linkedTask = publicUuid(sql`(link.v ->> 'taskId')`, 'tsk');

export const createAgentFeedRepository = (db: Db): AgentFeedRepository => ({
  scanWorkLogs: async (tenantId, access, filter, after, batch) => {
    const unrouted = filter.unrouted === undefined ? sql`true` : filter.unrouted ? sql`l.project_id IS NULL` : sql`l.project_id IS NOT NULL`;
    const result = await db.execute(sql`
      WITH readable_projects AS (
        SELECT p.id FROM projects p
        WHERE p.tenant_id = ${tenantId} AND p.deleted_at IS NULL AND ${projectInScope(sql`p.id`, access)}
          AND (${flag(access.includeSensitive)} OR p.sensitivity <> 'sensitive')
      ), candidates AS (
        SELECT l.* FROM work_logs l
        WHERE l.tenant_id = ${tenantId}
          AND (${filter.agentKind ?? null}::text IS NULL OR l.agent_kind = ${filter.agentKind ?? null})
          AND (${filter.host ?? null}::text IS NULL OR l.host = ${filter.host ?? null})
          AND (${filter.projectId ?? null}::uuid IS NULL OR l.project_id = ${filter.projectId ?? null}::uuid)
          AND ${unrouted} AND ${below(sql`l.last_activity_at`, sql`l.id`, after)}
        ORDER BY l.last_activity_at DESC, l.id DESC LIMIT ${batch}
      )
      SELECT ${microseconds(sql`l.last_activity_at`)} AS at, l.id,
        ${workLogVisible({ tenantId: sql`l.tenant_id`, id: sql`l.id`, projectId: sql`l.project_id` }, access)} AS visible,
        l.agent_kind AS "agentKind", l.state, l.host, l.project_id AS "projectId", l.title, l.summary,
        l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId", l.t3_environment_id AS "t3EnvironmentId",
        l.t3_thread_id AS "t3ThreadId", l.thread_url AS "threadUrl", l.cwd, l.repo_root AS "repoRoot", m.environment_id AS "mappedEnvironmentId",
        (SELECT coalesce(jsonb_agg(t.id ORDER BY t.id), '[]'::jsonb)
          FROM worklog_tasks lt JOIN tasks t ON t.id = lt.task_id AND t.tenant_id = lt.tenant_id AND t.deleted_at IS NULL
          WHERE ${flag(access.withTasks)} AND lt.tenant_id = l.tenant_id AND lt.work_log_id = l.id
            AND t.project_id IN (SELECT r.id FROM readable_projects r)) AS "taskIds"
      FROM candidates l
        LEFT JOIN t3_host_mappings m ON m.tenant_id = l.tenant_id AND m.host = l.host AND m.deleted_at IS NULL
      ORDER BY l.last_activity_at DESC, l.id DESC
    `);
    const rows = workLogRowsSchema.parse(result).rows;
    const items = rows.filter((row) => row.visible).map((row) => {
      const { at, id, agentKind, state, host, projectId, title, summary, taskIds, mappedEnvironmentId, ...source } = row;
      const hosts = new Map(mappedEnvironmentId === null ? [] : [[host, mappedEnvironmentId]]);
      return {
        kind: 'worklog' as const, id, at, agentKind, state, host, projectId, title, summary, taskIds,
        open: deriveWorkLogOpen({ ...source, agentKind, host }, hosts),
      };
    });
    return { items, last: lastScanned(rows, batch) };
  },

  scanAudit: async (tenantId, access, filter, after, batch) => {
    const restricted = flag(access.projectIds !== null || !access.includeSensitive);
    const notListed = flag(access.projectIds === null);
    const withUnrouted = flag(access.withUnrouted);
    const readable = sql`(SELECT r.id FROM readable_projects r)`;
    const unrouted = filter.unrouted === undefined ? sql`true`
      : filter.unrouted ? sql`x.entity_type = 'work_log' AND x.found AND x.project_id IS NULL` : sql`x.project_id IS NOT NULL`;
    const result = await db.execute(sql`
      WITH readable_projects AS (
        SELECT p.id FROM projects p
        WHERE p.tenant_id = ${tenantId} AND p.deleted_at IS NULL AND ${projectInScope(sql`p.id`, access)}
          AND (${flag(access.includeSensitive)} OR p.sensitivity <> 'sensitive')
      ), candidates AS (
        SELECT e.id, e.tenant_id, e.seq, e.at, e.action, e.entity_type, e.entity_id, e.host, e.source, e.changes,
          a.id AS actor_id, a.agent_kind, a.host_label
        FROM audit_events e JOIN actors a ON a.id = e.actor_id AND a.tenant_id = e.tenant_id AND a.kind = 'agent'
        WHERE e.tenant_id = ${tenantId}
          AND (${filter.action ?? null}::text IS NULL OR e.action = ${filter.action ?? null})
          AND (${filter.agentKind ?? null}::text IS NULL OR a.agent_kind = ${filter.agentKind ?? null})
          AND (${filter.host ?? null}::text IS NULL OR coalesce(e.host, a.host_label) = ${filter.host ?? null})
          AND ${below(sql`e.at`, sql`e.id`, after)}
        ORDER BY e.at DESC, e.id DESC LIMIT ${batch}
      ), attributed AS (
        SELECT s.*, target.found IS NOT NULL AS found, target.project_id, target.history_entity_id, coalesce(target.log_visible, true) AS log_visible
        FROM candidates s LEFT JOIN LATERAL (
          SELECT true AS found, tk.project_id, s.entity_id AS history_entity_id, NULL::boolean AS log_visible FROM tasks tk
            WHERE tk.deleted_at IS NULL AND s.entity_type = 'task' AND tk.tenant_id = s.tenant_id AND tk.id = ${taskEntity}
          UNION ALL
          SELECT true, ct.project_id, ${commentTaskEntity}, NULL FROM comments c
            JOIN tasks ct ON ct.id = c.task_id AND ct.tenant_id = c.tenant_id AND ct.deleted_at IS NULL
            WHERE c.deleted_at IS NULL AND s.entity_type = 'comment' AND c.tenant_id = s.tenant_id AND c.id = ${commentEntity}
          UNION ALL
          SELECT true, wl.project_id, s.entity_id,
            ${workLogVisible({ tenantId: sql`wl.tenant_id`, id: sql`wl.id`, projectId: sql`wl.project_id` }, access)} FROM work_logs wl
            WHERE s.entity_type = 'work_log' AND wl.tenant_id = s.tenant_id AND wl.id = ${workLogEntity}
          UNION ALL
          SELECT true, pr.id, NULL, NULL FROM projects pr
            WHERE pr.deleted_at IS NULL AND s.entity_type = 'project' AND pr.tenant_id = s.tenant_id AND pr.id = ${projectEntity}
          UNION ALL
          SELECT true, st.project_id, NULL, NULL FROM statuses st
            WHERE s.entity_type = 'status' AND st.tenant_id = s.tenant_id AND st.id = ${statusEntity}
          UNION ALL
          SELECT true, sc.project_id, NULL, NULL FROM sections sc
            WHERE s.entity_type = 'section' AND sc.tenant_id = s.tenant_id AND sc.id = ${sectionEntity}
          LIMIT 1
        ) target ON true
      ), judged AS (
        SELECT x.*, (NOT ${restricted} OR (x.found AND x.log_visible
          AND CASE WHEN x.project_id IS NULL THEN x.entity_type = 'work_log' AND ${withUnrouted}
            ELSE x.project_id IN ${readable} END
          AND NOT EXISTS (
            SELECT 1 FROM audit_events h CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS ch(value)
              CROSS JOIN LATERAL (VALUES ('before', ch.value -> 'before'), ('after', ch.value -> 'after')) AS moved(side, v)
            WHERE h.tenant_id = x.tenant_id AND h.entity_id = x.history_entity_id AND ch.value ->> 'field' = 'projectId'
              AND NOT (h.action LIKE '%.create' AND moved.side = 'before' AND jsonb_typeof(moved.v) = 'null')
              AND NOT coalesce(CASE WHEN jsonb_typeof(moved.v) = 'null' THEN ${withUnrouted}
                ELSE ${movedProject} IN ${readable} END, false)
          ))) AS attributed
        FROM attributed x
      )
      SELECT ${microseconds(sql`x.at`)} AS at, x.id, coalesce(CASE x.entity_type
          WHEN 'task' THEN ${flag(access.withTasks)} AND x.attributed
          WHEN 'comment' THEN ${flag(access.withComments)} AND x.attributed
          WHEN 'work_log' THEN ${flag(access.withWorkLogs)} AND x.attributed
          WHEN 'project' THEN x.attributed
          WHEN 'status' THEN x.attributed
          WHEN 'section' THEN x.attributed
          WHEN 't3_host_mapping' THEN ${flag(access.withWorkLogs)} AND ${notListed}
          WHEN 'workspace' THEN ${notListed}
          WHEN 'actor' THEN ${notListed}
          WHEN 'label' THEN ${notListed}
          ELSE NOT ${restricted} END
        AND (${filter.projectId ?? null}::uuid IS NULL OR (x.found AND x.project_id = ${filter.projectId ?? null}::uuid))
        AND ${unrouted}, false) AS visible,
        x.seq::text AS seq, x.action, x.entity_type AS "entityType", x.entity_id AS "entityId",
        CASE WHEN x.found THEN x.project_id END AS "projectId", x.actor_id AS "actorId", x.agent_kind AS "agentKind",
        coalesce(x.host, x.host_label) AS host, x.source,
        CASE WHEN x.entity_type <> 'work_log' THEN x.changes ELSE coalesce((
          SELECT jsonb_agg(ch.value ORDER BY ch.position) FROM jsonb_array_elements(x.changes) WITH ORDINALITY AS ch(value, position)
          WHERE ch.value ->> 'field' IS DISTINCT FROM 'tasks' OR (${flag(access.withTasks)} AND NOT EXISTS (
            SELECT 1 FROM (VALUES (ch.value -> 'before'), (ch.value -> 'after')) AS link(v)
            WHERE jsonb_typeof(link.v) <> 'null' AND NOT EXISTS (
              SELECT 1 FROM tasks lt WHERE lt.tenant_id = x.tenant_id AND lt.deleted_at IS NULL
                AND lt.id = ${linkedTask} AND lt.project_id IN ${readable}
            )
          ))
        ), '[]'::jsonb) END AS changes
      FROM judged x
      ORDER BY x.at DESC, x.id DESC
    `);
    const rows = auditRowsSchema.parse(result).rows;
    const items = rows.filter((row) => row.visible).map(({ at, id, seq, action, entityType, entityId, projectId, actorId, agentKind, host, source, changes }) => ({
      kind: 'audit' as const, at, id, seq, action, entityType, entityId, projectId, actorId, agentKind, host, source, changes,
    }));
    return { items, last: lastScanned(rows, batch) };
  },
});
