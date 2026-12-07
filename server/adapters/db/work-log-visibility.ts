import { sql, type SQL } from 'drizzle-orm';
import type { WorkLogVisibility } from '#core/work-log-visibility.js';

export const projectInScope = (projectId: SQL, access: WorkLogVisibility) => access.projectIds === null ? sql`true`
  : sql`${projectId} IN (SELECT value::uuid FROM jsonb_array_elements_text(${JSON.stringify(access.projectIds)}::jsonb))`;

interface TaintedLog { tenantId: SQL; id: SQL; sensitiveTainted: SQL }

export const workLogTainted = (log: TaintedLog) => sql`(${log.sensitiveTainted} OR EXISTS (
  SELECT 1 FROM worklog_tasks vl
    JOIN tasks vt ON vt.id = vl.task_id AND vt.tenant_id = vl.tenant_id
    JOIN projects vtp ON vtp.id = vt.project_id AND vtp.tenant_id = vt.tenant_id
  WHERE vl.tenant_id = ${log.tenantId} AND vl.work_log_id = ${log.id} AND vtp.sensitivity = 'sensitive'
))`;

export const workLogVisible = (log: TaintedLog & { projectId: SQL }, access: WorkLogVisibility) => sql`(
  CASE WHEN ${log.projectId} IS NULL THEN ${access.withUnrouted}::boolean
    ELSE EXISTS (
      SELECT 1 FROM projects vp
      WHERE vp.tenant_id = ${log.tenantId} AND vp.id = ${log.projectId} AND vp.deleted_at IS NULL
        AND ${projectInScope(sql`vp.id`, access)} AND (${access.includeSensitive}::boolean OR vp.sensitivity <> 'sensitive')
    ) END
  AND (${access.includeSensitive}::boolean OR NOT ${workLogTainted(log)})
)`;
