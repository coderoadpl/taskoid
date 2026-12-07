import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { auditSourceSchema, deriveWorkLogOpen, fieldChangeSchema, workLogAgentKindSchema, workLogStateSchema } from '@taskoid/domain';
import type { AgentFeedRepository } from '#core/agent-feed-port.js';
import { publicUuid } from './audit-repository.js';
import type { Db } from './client.js';
import { taskAuditEntityId } from './overview-repository.js';

const instant = z.iso.datetime({ offset: true });
const itemSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('worklog'), id: z.uuid(), occurred: instant, agentKind: workLogAgentKindSchema, state: workLogStateSchema, host: z.string(),
    projectId: z.uuid().nullable(), title: z.string().nullable(), summary: z.string().nullable(), sensitive: z.boolean(), taskIds: z.array(z.uuid()),
    nativeSessionId: z.string(), nativeThreadId: z.string().nullable(), t3EnvironmentId: z.string().nullable(), t3ThreadId: z.string().nullable(),
    threadUrl: z.string().nullable(), cwd: z.string().nullable(), repoRoot: z.string().nullable(), mappedEnvironmentId: z.string().nullable(),
  }),
  z.object({
    kind: z.literal('audit'), id: z.uuid(), occurred: instant, seq: z.string(), action: z.string(), entityType: z.string(), entityId: z.string(),
    projectId: z.uuid().nullable(), actorId: z.uuid(), agentKind: workLogAgentKindSchema, host: z.string().nullable(), source: auditSourceSchema,
    changes: z.array(fieldChangeSchema),
  }),
]);
const resultSchema = z.object({ rows: z.array(z.object({ items: z.array(itemSchema) })).length(1) });

const flag = (value: boolean) => sql`${value}::boolean`;
const taskEntity = publicUuid(sql`s.entity_id`, 'tsk');
const commentEntity = publicUuid(sql`s.entity_id`, 'cmt');
const workLogEntity = publicUuid(sql`s.entity_id`, 'wl');
const projectEntity = publicUuid(sql`s.entity_id`, 'prj');
const commentTaskEntity = taskAuditEntityId(sql`ct.id`);
const movedText = sql`(moved.v #>> '{}')`;
const movedProject = sql`coalesce(${publicUuid(movedText, 'prj')}, CASE WHEN ${movedText} ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN ${movedText}::uuid END)`;

export const createAgentFeedRepository = (db: Db): AgentFeedRepository => ({
  read: async (tenantId, access, filter, page) => {
    const listed = access.projectIds !== null;
    const restricted = flag(listed || !access.includeSensitive);
    const notListed = flag(!listed);
    const projectScope = access.projectIds === null ? sql`true`
      : sql`p.id IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(access.projectIds)}::jsonb))`;
    const cursor = (occurred: SQL, id: SQL) => page.after === null ? sql`true`
      : sql`(date_trunc('milliseconds', ${occurred}), ${id}) < (${page.after.createdAt}::timestamptz, ${page.after.id}::uuid)`;
    const unroutedLog = filter.unrouted === undefined ? sql`true` : filter.unrouted ? sql`l.project_id IS NULL` : sql`l.project_id IS NOT NULL`;
    const unroutedAudit = filter.unrouted === undefined ? sql`true`
      : filter.unrouted ? sql`x.entity_type = 'work_log' AND x.found AND x.project_id IS NULL` : sql`x.project_id IS NOT NULL`;
    const result = await db.execute(sql`
      WITH allowed_projects AS (
        SELECT p.id, p.sensitivity FROM projects p
        WHERE p.tenant_id = ${tenantId} AND p.deleted_at IS NULL AND ${projectScope}
      ), readable_projects AS (
        SELECT ap.id FROM allowed_projects ap WHERE ${flag(access.includeSensitive)} OR ap.sensitivity = 'normal'
      ), log_items AS (
        SELECT 'worklog' AS kind, l.id, date_trunc('milliseconds', l.last_activity_at) AS occurred, l.agent_kind AS "agentKind", l.state, l.host,
          l.project_id AS "projectId", l.title, l.summary, coalesce(ap.sensitivity = 'sensitive', false) AS sensitive,
          l.native_session_id AS "nativeSessionId", l.native_thread_id AS "nativeThreadId", l.t3_environment_id AS "t3EnvironmentId",
          l.t3_thread_id AS "t3ThreadId", l.thread_url AS "threadUrl", l.cwd, l.repo_root AS "repoRoot", m.environment_id AS "mappedEnvironmentId",
          (SELECT coalesce(jsonb_agg(t.id ORDER BY t.id), '[]'::jsonb)
            FROM worklog_tasks lt JOIN tasks t ON t.id = lt.task_id AND t.tenant_id = lt.tenant_id AND t.deleted_at IS NULL
            WHERE ${flag(access.withTasks)} AND lt.tenant_id = l.tenant_id AND lt.work_log_id = l.id
              AND t.project_id IN (SELECT r.id FROM readable_projects r)) AS "taskIds"
        FROM work_logs l LEFT JOIN allowed_projects ap ON ap.id = l.project_id
          LEFT JOIN t3_host_mappings m ON m.tenant_id = l.tenant_id AND m.host = l.host AND m.deleted_at IS NULL
        WHERE ${flag(access.workLogItems)} AND l.tenant_id = ${tenantId}
          AND CASE WHEN l.project_id IS NULL THEN ${notListed} ELSE ap.id IS NOT NULL END
          AND (${filter.agentKind ?? null}::text IS NULL OR l.agent_kind = ${filter.agentKind ?? null})
          AND (${filter.host ?? null}::text IS NULL OR l.host = ${filter.host ?? null})
          AND (${filter.projectId ?? null}::uuid IS NULL OR l.project_id = ${filter.projectId ?? null}::uuid)
          AND ${unroutedLog} AND ${cursor(sql`l.last_activity_at`, sql`l.id`)}
        ORDER BY occurred DESC, l.id DESC LIMIT ${page.limit + 1}
      ), audit_scope AS (
        SELECT e.id, e.tenant_id, e.seq, e.at, e.action, e.entity_type, e.entity_id, e.host, e.source, e.changes,
          a.id AS actor_id, a.agent_kind, a.host_label
        FROM audit_events e JOIN actors a ON a.id = e.actor_id AND a.tenant_id = e.tenant_id AND a.kind = 'agent'
        WHERE ${flag(access.auditItems)} AND e.tenant_id = ${tenantId}
          AND (${filter.action ?? null}::text IS NULL OR e.action = ${filter.action ?? null})
          AND (${filter.agentKind ?? null}::text IS NULL OR a.agent_kind = ${filter.agentKind ?? null})
          AND (${filter.host ?? null}::text IS NULL OR coalesce(e.host, a.host_label) = ${filter.host ?? null})
          AND ${cursor(sql`e.at`, sql`e.id`)}
      ), audit_attributed AS (
        SELECT s.*, target.found IS NOT NULL AS found, target.project_id, target.history_entity_id
        FROM audit_scope s LEFT JOIN LATERAL (
          SELECT true AS found, tk.project_id, s.entity_id AS history_entity_id FROM tasks tk
            WHERE tk.deleted_at IS NULL AND s.entity_type = 'task' AND tk.tenant_id = s.tenant_id AND tk.id = ${taskEntity}
          UNION ALL
          SELECT true, ct.project_id, ${commentTaskEntity} FROM comments c
            JOIN tasks ct ON ct.id = c.task_id AND ct.tenant_id = c.tenant_id AND ct.deleted_at IS NULL
            WHERE c.deleted_at IS NULL AND s.entity_type = 'comment' AND c.tenant_id = s.tenant_id AND c.id = ${commentEntity}
          UNION ALL
          SELECT true, wl.project_id, s.entity_id FROM work_logs wl
            WHERE s.entity_type = 'work_log' AND wl.tenant_id = s.tenant_id AND wl.id = ${workLogEntity}
          UNION ALL
          SELECT true, pr.id, NULL FROM projects pr
            WHERE pr.deleted_at IS NULL AND s.entity_type = 'project' AND pr.tenant_id = s.tenant_id AND pr.id = ${projectEntity}
          LIMIT 1
        ) target ON true
      ), audit_visible AS (
        SELECT x.*, (NOT ${restricted} OR (x.found
          AND CASE WHEN x.project_id IS NULL THEN x.entity_type = 'work_log' AND ${notListed}
            ELSE x.project_id IN (SELECT r.id FROM readable_projects r) END
          AND NOT EXISTS (
            SELECT 1 FROM audit_events h CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS ch(value)
              CROSS JOIN LATERAL (VALUES ('before', ch.value -> 'before'), ('after', ch.value -> 'after')) AS moved(side, v)
            WHERE h.tenant_id = x.tenant_id AND h.entity_id = x.history_entity_id AND ch.value ->> 'field' = 'projectId'
              AND NOT (h.action = 'work_log.create' AND moved.side = 'before' AND jsonb_typeof(moved.v) = 'null')
              AND NOT coalesce(CASE WHEN jsonb_typeof(moved.v) = 'null' THEN ${notListed}
                ELSE ${movedProject} IN (SELECT r.id FROM readable_projects r) END, false)
          ))) AS attributed
        FROM audit_attributed x
      ), audit_items AS (
        SELECT 'audit' AS kind, x.id, date_trunc('milliseconds', x.at) AS occurred, x.seq::text AS seq, x.action,
          x.entity_type AS "entityType", x.entity_id AS "entityId", CASE WHEN x.found THEN x.project_id END AS "projectId",
          x.actor_id AS "actorId", x.agent_kind AS "agentKind", coalesce(x.host, x.host_label) AS host, x.source, x.changes
        FROM audit_visible x
        WHERE CASE x.entity_type
            WHEN 'task' THEN ${flag(access.withTasks)} AND x.attributed
            WHEN 'comment' THEN ${flag(access.withComments)} AND x.attributed
            WHEN 'work_log' THEN ${flag(access.withWorkLogs)} AND x.attributed
            WHEN 'project' THEN x.attributed
            WHEN 't3_host_mapping' THEN ${flag(access.withWorkLogs)} AND ${notListed}
            WHEN 'workspace' THEN ${notListed}
            WHEN 'actor' THEN ${notListed}
            WHEN 'label' THEN ${notListed}
            ELSE NOT ${restricted} END
          AND (${filter.projectId ?? null}::uuid IS NULL OR (x.found AND x.project_id = ${filter.projectId ?? null}::uuid))
          AND ${unroutedAudit}
        ORDER BY occurred DESC, x.id DESC LIMIT ${page.limit + 1}
      ), feed AS (
        SELECT li.occurred, li.id, to_jsonb(li) AS item FROM log_items li
        UNION ALL
        SELECT ai.occurred, ai.id, to_jsonb(ai) FROM audit_items ai
        ORDER BY occurred DESC, id DESC LIMIT ${page.limit + 1}
      )
      SELECT coalesce((SELECT jsonb_agg(f.item ORDER BY f.occurred DESC, f.id DESC) FROM feed f), '[]'::jsonb) AS items
    `);
    const rows = resultSchema.parse(result).rows[0]?.items ?? [];
    const items = rows.slice(0, page.limit).map((row) => {
      const occurredAt = new Date(row.occurred).toISOString();
      if (row.kind === 'audit') {
        const { kind, id, seq, action, entityType, entityId, projectId, actorId, agentKind, host, source, changes } = row;
        return { kind, id, seq, occurredAt, action, entityType, entityId, projectId, actorId, agentKind, host, source, changes };
      }
      const { kind, id, agentKind, state, host, projectId, title, summary, sensitive, taskIds, mappedEnvironmentId, ...source } = row;
      const hosts = new Map(mappedEnvironmentId === null ? [] : [[host, mappedEnvironmentId]]);
      return {
        kind, id, occurredAt, agentKind, state, host, projectId, title, summary, sensitive, taskIds,
        open: deriveWorkLogOpen({ ...source, agentKind, host }, hosts),
      };
    });
    const last = items.at(-1);
    return { items, next: rows.length > page.limit && last ? { createdAt: last.occurredAt, id: last.id } : null };
  },
});
