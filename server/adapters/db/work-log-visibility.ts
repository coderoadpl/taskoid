import { sql, type SQL } from 'drizzle-orm';
import type { WorkLogVisibility } from '#core/work-log-visibility.js';

export const projectInScope = (projectId: SQL, access: WorkLogVisibility) => access.projectIds === null ? sql`true`
  : sql`${projectId} IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(access.projectIds)}::jsonb))`;

interface TaintedLog { tenantId: SQL; id: SQL; sensitiveTainted: SQL }

// OFFSET 0 keeps tenant and visibility filters from turning bounded UUID lookups into repeated scans.
export const workLogLinkedTasks = (log: Pick<TaintedLog, 'tenantId' | 'id'>, liveness: 'live' | 'including-deleted' = 'live') => sql`(
  SELECT t.id, t.project_id, t.epic_id, t.deleted_at
  FROM (
    SELECT task_id, tenant_id FROM worklog_tasks WHERE work_log_id = ${log.id} OFFSET 0
  ) lt CROSS JOIN LATERAL (
    SELECT id, tenant_id, project_id, epic_id, deleted_at FROM tasks WHERE id = lt.task_id OFFSET 0
  ) t
  WHERE lt.tenant_id = ${log.tenantId} AND t.tenant_id = lt.tenant_id
    AND (${liveness === 'including-deleted'}::boolean OR t.deleted_at IS NULL)
)`;

const sensitiveLogLinks = sql`
  FROM worklog_tasks vl
    JOIN tasks vt ON vt.id = vl.task_id AND vt.tenant_id = vl.tenant_id
    JOIN projects vtp ON vtp.id = vt.project_id AND vtp.tenant_id = vt.tenant_id
  WHERE vtp.sensitivity = 'sensitive'
`;

export const workLogsLinkedToSensitiveProjects = (tenantId: SQL) => sql`
  SELECT vl.work_log_id ${sensitiveLogLinks} AND vl.tenant_id = ${tenantId}
`;

export const workLogTainted = (log: TaintedLog, sensitiveLogIds?: SQL) => {
  const linkedToSensitiveProject = sensitiveLogIds === undefined ? sql`EXISTS (
    SELECT 1 ${sensitiveLogLinks} AND vl.tenant_id = ${log.tenantId} AND vl.work_log_id = ${log.id}
  )` : sql`${log.id} IN (${sensitiveLogIds})`;
  return sql`(${log.sensitiveTainted} OR ${linkedToSensitiveProject})`;
};

export const workLogVisible = (log: TaintedLog & { projectId: SQL }, access: WorkLogVisibility, sensitiveLogIds?: SQL) => sql`(
  CASE WHEN ${log.projectId} IS NULL THEN ${access.withUnrouted}::boolean
    ELSE EXISTS (
      SELECT 1 FROM projects vp
      WHERE vp.tenant_id = ${log.tenantId} AND vp.id = ${log.projectId} AND vp.deleted_at IS NULL
        AND ${projectInScope(sql`vp.id`, access)} AND (${access.includeSensitive}::boolean OR vp.sensitivity <> 'sensitive')
    ) END
  AND (${access.includeSensitive}::boolean OR NOT ${workLogTainted(log, sensitiveLogIds)})
)`;
