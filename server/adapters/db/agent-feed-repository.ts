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
const relationEntity = publicUuid(sql`s.entity_id`, 'rel');
const projectRef = (text: SQL) => sql`coalesce(${publicUuid(text, 'prj')}, CASE WHEN ${text} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ${text}::uuid END)`;
const movedProject = projectRef(sql`(moved.v #>> '{}')`);
const recordedProject = sql`(SELECT ${projectRef(sql`(rp.v #>> '{}')`)} FROM jsonb_array_elements(s.changes) AS rc(value)
  CROSS JOIN LATERAL (VALUES (1, rc.value -> 'after'), (2, rc.value -> 'before')) AS rp(side, v)
  WHERE rc.value ->> 'field' = 'projectId' AND jsonb_typeof(rp.v) = 'string' ORDER BY rp.side LIMIT 1)`;
const linkedTask = publicUuid(sql`(link.v ->> 'taskId')`, 'tsk');
const endpointTask = publicUuid(sql`(ep.v #>> '{}')`, 'tsk');
const recordedEndpoint = (field: 'fromTaskId' | 'toTaskId') => sql`(SELECT ${endpointTask} FROM (
    SELECT 0 AS origin, 0::bigint AS seq, rc.value FROM jsonb_array_elements(s.changes) AS rc(value)
    UNION ALL
    SELECT 1, ce.seq, rc.value FROM audit_events ce CROSS JOIN LATERAL jsonb_array_elements(ce.changes) AS rc(value)
      WHERE ce.tenant_id = s.tenant_id AND ce.entity_type = 'task_relation' AND ce.entity_id = s.entity_id AND ce.action = 'task_relation.create'
  ) known CROSS JOIN LATERAL (VALUES (1, known.value -> 'after'), (2, known.value -> 'before')) AS ep(side, v)
  WHERE known.value ->> 'field' = ${field} AND jsonb_typeof(ep.v) = 'string'
  ORDER BY known.origin, known.seq DESC, ep.side LIMIT 1)`;
const lastRecordedProject = sql`(SELECT ${projectRef(sql`(hp.v #>> '{}')`)} FROM audit_events hs
  CROSS JOIN LATERAL jsonb_array_elements(hs.changes) AS hsc(value)
  CROSS JOIN LATERAL (VALUES (1, hsc.value -> 'after'), (2, hsc.value -> 'before')) AS hp(side, v)
  WHERE hs.tenant_id = s.tenant_id AND hs.entity_type = s.entity_type AND hs.entity_id = s.entity_id
    AND hsc.value ->> 'field' = 'projectId' AND jsonb_typeof(hp.v) = 'string'
  ORDER BY hs.seq DESC, hp.side LIMIT 1)`;
const sideText = sql`(side.v #>> '{}')`;
const everySide = (readable: SQL) => sql`NOT EXISTS (
  SELECT 1 FROM (VALUES (ch.value -> 'before'), (ch.value -> 'after')) AS side(v) WHERE jsonb_typeof(side.v) <> 'null' AND NOT coalesce(${readable}, false)
)`;
const newestFirst = (at: SQL, id: SQL) => sql`${at} DESC NULLS LAST, ${id} DESC NULLS LAST`;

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
        ORDER BY ${newestFirst(sql`l.last_activity_at`, sql`l.id`)} LIMIT ${batch}
      )
      SELECT ${microseconds(sql`l.last_activity_at`)} AS at, l.id,
        ${workLogVisible({ tenantId: sql`l.tenant_id`, id: sql`l.id`, projectId: sql`l.project_id`, sensitiveTainted: sql`l.sensitive_tainted` }, access)} AS visible,
        l.agent_kind AS "agentKind", l.state, l.host, l.project_id AS "projectId", l.title, l.summary,
        l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId", l.t3_environment_id AS "t3EnvironmentId",
        l.t3_thread_id AS "t3ThreadId", l.thread_url AS "threadUrl", l.cwd, l.repo_root AS "repoRoot", m.environment_id AS "mappedEnvironmentId",
        (SELECT coalesce(jsonb_agg(t.id ORDER BY t.id), '[]'::jsonb)
          FROM worklog_tasks lt JOIN tasks t ON t.id = lt.task_id AND t.tenant_id = lt.tenant_id AND t.deleted_at IS NULL
          WHERE ${flag(access.withTasks)} AND lt.tenant_id = l.tenant_id AND lt.work_log_id = l.id
            AND t.project_id IN (SELECT r.id FROM readable_projects r)) AS "taskIds"
      FROM candidates l
        LEFT JOIN t3_host_mappings m ON m.tenant_id = l.tenant_id AND m.host = l.host AND m.deleted_at IS NULL
      ORDER BY ${newestFirst(sql`l.last_activity_at`, sql`l.id`)}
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
    const projectHistoryReadable = (entityId: SQL) => sql`NOT EXISTS (
      SELECT 1 FROM audit_events h CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS hc(value)
        CROSS JOIN LATERAL (VALUES ('before', hc.value -> 'before'), ('after', hc.value -> 'after')) AS moved(side, v)
      WHERE h.tenant_id = x.tenant_id AND h.entity_id = ${entityId} AND hc.value ->> 'field' = 'projectId'
        AND NOT (h.action LIKE '%.create' AND moved.side = 'before' AND jsonb_typeof(moved.v) = 'null')
        AND NOT coalesce(CASE WHEN jsonb_typeof(moved.v) = 'null' THEN ${withUnrouted}
          ELSE ${movedProject} IN ${readable} END, false)
    )`;
    const relationEnds = sql`(
      SELECT ${endpointTask} AS task_id FROM jsonb_array_elements(x.changes) AS rc(value)
        CROSS JOIN LATERAL (VALUES (rc.value -> 'before'), (rc.value -> 'after')) AS ep(v)
        WHERE rc.value ->> 'field' IN ('fromTaskId', 'toTaskId') AND jsonb_typeof(ep.v) <> 'null'
      UNION ALL
      SELECT ends.task_id FROM (VALUES (x.from_task_id), (x.to_task_id)) AS ends(task_id)
    )`;
    const relationReadable = sql`(x.from_task_id IS NOT NULL AND x.to_task_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM ${relationEnds} edge WHERE NOT EXISTS (
        SELECT 1 FROM tasks rt WHERE rt.tenant_id = x.tenant_id AND rt.deleted_at IS NULL AND rt.id = edge.task_id AND rt.project_id IN ${readable}
          AND ${projectHistoryReadable(taskAuditEntityId(sql`rt.id`))}
      )
    ))`;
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
        ORDER BY ${newestFirst(sql`e.at`, sql`e.id`)} LIMIT ${batch}
      ), attributed AS (
        SELECT s.*, rel.from_task_id, rel.to_task_id,
          target.found IS NOT NULL AS found, target.project_id, target.history_entity_id, coalesce(target.log_visible, true) AS log_visible
        FROM candidates s LEFT JOIN LATERAL (
          SELECT coalesce((SELECT tr.from_task_id FROM task_relations tr WHERE tr.tenant_id = s.tenant_id AND tr.id = ${relationEntity}),
              ${recordedEndpoint('fromTaskId')}) AS from_task_id,
            coalesce((SELECT tr.to_task_id FROM task_relations tr WHERE tr.tenant_id = s.tenant_id AND tr.id = ${relationEntity}),
              ${recordedEndpoint('toTaskId')}) AS to_task_id
          WHERE s.entity_type = 'task_relation'
        ) rel ON true LEFT JOIN LATERAL (
          SELECT true AS found, tk.project_id, s.entity_id AS history_entity_id, NULL::boolean AS log_visible FROM tasks tk
            WHERE tk.deleted_at IS NULL AND s.entity_type = 'task' AND tk.tenant_id = s.tenant_id AND tk.id = ${taskEntity}
          UNION ALL
          SELECT true, ct.project_id, ${commentTaskEntity}, NULL FROM comments c
            JOIN tasks ct ON ct.id = c.task_id AND ct.tenant_id = c.tenant_id AND ct.deleted_at IS NULL
            WHERE c.deleted_at IS NULL AND s.entity_type = 'comment' AND c.tenant_id = s.tenant_id AND c.id = ${commentEntity}
          UNION ALL
          SELECT true, wl.project_id, s.entity_id,
            ${workLogVisible({ tenantId: sql`wl.tenant_id`, id: sql`wl.id`, projectId: sql`wl.project_id`, sensitiveTainted: sql`wl.sensitive_tainted` }, access)} FROM work_logs wl
            WHERE s.entity_type = 'work_log' AND wl.tenant_id = s.tenant_id AND wl.id = ${workLogEntity}
          UNION ALL
          SELECT true, pr.id, NULL, NULL FROM projects pr
            WHERE pr.deleted_at IS NULL AND s.entity_type = 'project' AND pr.tenant_id = s.tenant_id AND pr.id = ${projectEntity}
          UNION ALL
          SELECT true, catalog.project_id, NULL, NULL FROM (SELECT coalesce(CASE s.entity_type
              WHEN 'status' THEN (SELECT st.project_id FROM statuses st WHERE st.tenant_id = s.tenant_id AND st.id = ${statusEntity})
              WHEN 'section' THEN (SELECT sc.project_id FROM sections sc WHERE sc.tenant_id = s.tenant_id AND sc.id = ${sectionEntity}) END,
            ${recordedProject}, ${lastRecordedProject}) AS project_id) catalog
            WHERE s.entity_type IN ('status', 'section') AND catalog.project_id IS NOT NULL
          UNION ALL
          SELECT true, ft.project_id, NULL, NULL FROM tasks ft
            JOIN tasks tt ON tt.tenant_id = ft.tenant_id AND tt.id = rel.to_task_id AND tt.deleted_at IS NULL AND tt.project_id = ft.project_id
            WHERE s.entity_type = 'task_relation' AND ft.tenant_id = s.tenant_id AND ft.id = rel.from_task_id AND ft.deleted_at IS NULL
          LIMIT 1
        ) target ON true
      ), judged AS (
        SELECT x.*, (NOT ${restricted} OR (x.found AND x.log_visible
          AND CASE WHEN x.project_id IS NULL THEN x.entity_type = 'work_log' AND ${withUnrouted}
            ELSE x.project_id IN ${readable} END
          AND ${projectHistoryReadable(sql`x.history_entity_id`)})) AS attributed
        FROM attributed x
      )
      SELECT ${microseconds(sql`x.at`)} AS at, x.id, coalesce(CASE x.entity_type
          WHEN 'task' THEN ${flag(access.withTasks)} AND x.attributed
          WHEN 'comment' THEN ${flag(access.withComments)} AND x.attributed
          WHEN 'work_log' THEN ${flag(access.withWorkLogs)} AND x.attributed
          WHEN 'project' THEN x.attributed
          WHEN 'status' THEN x.attributed
          WHEN 'section' THEN x.attributed
          WHEN 'task_relation' THEN ${flag(access.withTasks)} AND (NOT ${restricted} OR ${relationReadable})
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
        CASE WHEN x.entity_type NOT IN ('work_log', 'project') THEN x.changes ELSE coalesce((
          SELECT jsonb_agg(ch.value ORDER BY ch.position) FROM jsonb_array_elements(x.changes) WITH ORDINALITY AS ch(value, position)
          WHERE CASE
            WHEN x.entity_type = 'work_log' AND ch.value ->> 'field' = 'tasks' THEN ${flag(access.withTasks)} AND NOT EXISTS (
              SELECT 1 FROM (VALUES (ch.value -> 'before'), (ch.value -> 'after')) AS link(v)
              WHERE jsonb_typeof(link.v) <> 'null' AND NOT EXISTS (
                SELECT 1 FROM tasks lt WHERE lt.tenant_id = x.tenant_id AND lt.deleted_at IS NULL
                  AND lt.id = ${linkedTask} AND lt.project_id IN ${readable} AND ${projectHistoryReadable(taskAuditEntityId(sql`lt.id`))}
              )
            )
            WHEN x.entity_type = 'work_log' AND ch.value ->> 'field' = 'parentWorkLogId' THEN NOT ${restricted} OR ${everySide(sql`EXISTS (
              SELECT 1 FROM work_logs pl WHERE pl.tenant_id = x.tenant_id AND pl.id = ${publicUuid(sideText, 'wl')}
                AND ${workLogVisible({ tenantId: sql`pl.tenant_id`, id: sql`pl.id`, projectId: sql`pl.project_id`, sensitiveTainted: sql`pl.sensitive_tainted` }, access)}
                AND ${projectHistoryReadable(sideText)}
            )`)}
            WHEN x.entity_type = 'project' AND ch.value ->> 'field' = 'parentId' THEN NOT ${restricted} OR ${everySide(sql`${projectRef(sideText)} IN ${readable}`)}
            ELSE true END
        ), '[]'::jsonb) END AS changes
      FROM judged x
      ORDER BY ${newestFirst(sql`x.at`, sql`x.id`)}
    `);
    const rows = auditRowsSchema.parse(result).rows;
    const items = rows.filter((row) => row.visible).map(({ at, id, seq, action, entityType, entityId, projectId, actorId, agentKind, host, source, changes }) => ({
      kind: 'audit' as const, at, id, seq, action, entityType, entityId, projectId, actorId, agentKind, host, source, changes,
    }));
    return { items, last: lastScanned(rows, batch) };
  },
});
