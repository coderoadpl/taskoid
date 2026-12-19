import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { auditEventSchema } from '@taskoid/domain';
import type { AuditRepository, WorkLogAuditAccess } from '#core/index.js';
import type { Db } from './client.js';
import { auditEvents, comments, projects, tasks, workLogs } from './schema.js';
import { workLogTainted } from './work-log-visibility.js';

const readEvent = (row: typeof auditEvents.$inferSelect) => auditEventSchema.parse({ ...row, seq: row.seq.toString(), at: row.at.toISOString() });

const publicIdAlphabet = '0123456789abcdefghjkmnpqrstvwxyz';
const publicIdHexHalf = (text: SQL, start: number, length: number, firstBit: number) => {
  const digits = Array.from({ length }, (_, offset) => sql`
    (strpos(${publicIdAlphabet}, substr(${text}, ${start + offset}, 1)) - 1)::bit(5)`);
  return sql`lpad(to_hex(substring(${sql.join(digits, sql` || `)} from ${firstBit} for 64)::bit(64)::bigint), 16, '0')`;
};
export const publicUuid = (text: SQL, prefix: string) => {
  const start = prefix.length + 2;
  return sql`CASE WHEN ${text} ~ ${`^${prefix}_[0-7][${publicIdAlphabet}]{25}$`}
  THEN (${publicIdHexHalf(text, start, 14, 3)} || ${publicIdHexHalf(text, start + 13, 13, 2)})::uuid END`;
};
const commentEntityUuid = publicUuid(sql`${auditEvents.entityId}`, 'cmt');
const workLogEntityUuid = publicUuid(sql`${auditEvents.entityId}`, 'wl');
const taskEntityUuid = publicUuid(sql`${auditEvents.entityId}`, 'tsk');
const projectEntityUuid = publicUuid(sql`${auditEvents.entityId}`, 'prj');
const IMPORTED_COMMENT_ACTION = 'task.imported_audit';

const historyAllowed = (tenantId: string, access: WorkLogAuditAccess) => {
  const listed = access.projectIds === null ? sql`true`
    : sql`c.project::text IN (${sql.join(access.projectIds.map((id) => sql`${id}`), sql`, `)})`;
  const normal = access.includeSensitive ? sql`true`
    : sql`EXISTS (SELECT 1 FROM projects p WHERE p.tenant_id = ${tenantId} AND p.id = c.project AND p.sensitivity = 'normal')`;
  const unrouted = access.projectIds === null ? sql`true` : sql`false`;
  return sql`NOT EXISTS (
    SELECT 1 FROM (
      SELECT raw.v, ${publicUuid(sql`raw.s`, 'prj')} AS project
      FROM (SELECT cand.v, cand.v #>> '{}' AS s FROM (
        SELECT moved.v FROM jsonb_array_elements(${auditEvents.changes}) AS ch(value)
          CROSS JOIN LATERAL (VALUES ('before', ch.value -> 'before'), ('after', ch.value -> 'after')) AS moved(side, v)
          WHERE ch.value ->> 'field' = 'projectId'
            AND NOT (${auditEvents.action} = 'work_log.create' AND moved.side = 'before' AND jsonb_typeof(moved.v) = 'null')
        UNION ALL
        SELECT COALESCE((SELECT hc.value -> 'after' FROM audit_events h
          CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS hc(value)
          WHERE h.tenant_id = ${tenantId} AND h.entity_type = 'work_log' AND h.entity_id = ${auditEvents.entityId}
            AND h.seq <= ${auditEvents.seq} AND hc.value ->> 'field' = 'projectId'
          ORDER BY h.seq DESC LIMIT 1), 'null'::jsonb)
      ) AS cand(v)) AS raw
    ) AS c
    WHERE NOT (CASE WHEN c.project IS NULL THEN jsonb_typeof(c.v) = 'null' AND ${unrouted} ELSE ${listed} AND ${normal} END)
  )`;
};

const entityInProjects = (projectId: typeof tasks.projectId | typeof projects.id, projectIds: readonly string[] | undefined, includeSensitive: boolean) => and(
  projectIds === undefined ? undefined : inArray(projectId, [...projectIds]),
  includeSensitive ? undefined : eq(projects.sensitivity, 'normal'));

export const createAuditRepository = (db: Db): AuditRepository => ({
  list: async (tenantId, after, limit, { projectIds, taskProjectIds, commentProjectIds, workLogs: workLogAccess, includeSensitive }) => {
    const unrestricted = (ids: readonly string[] | undefined) => ids === undefined && includeSensitive;
    const nonTask = ne(auditEvents.entityType, 'task');
    const taskVisible = unrestricted(taskProjectIds) ? undefined : taskProjectIds?.length === 0 ? nonTask
      : or(nonTask, exists(db.select({ id: tasks.id }).from(tasks)
        .innerJoin(projects, and(eq(projects.tenantId, tasks.tenantId), eq(projects.id, tasks.projectId)))
        .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, taskEntityUuid), entityInProjects(tasks.projectId, taskProjectIds, includeSensitive)))));
    const nonProject = ne(auditEvents.entityType, 'project');
    const projectVisible = unrestricted(projectIds) ? undefined : projectIds?.length === 0 ? nonProject
      : or(nonProject, exists(db.select({ id: projects.id }).from(projects)
        .where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectEntityUuid), entityInProjects(projects.id, projectIds, includeSensitive)))));
    const nonComment = ne(auditEvents.entityType, 'comment');
    const importedCommentVisible = and(eq(auditEvents.action, IMPORTED_COMMENT_ACTION), exists(db.select({ id: tasks.id }).from(tasks)
      .innerJoin(projects, and(eq(projects.tenantId, tasks.tenantId), eq(projects.id, tasks.projectId)))
      .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, taskEntityUuid), isNull(tasks.deletedAt),
        entityInProjects(tasks.projectId, commentProjectIds, includeSensitive)))));
    const commentVisible = commentProjectIds?.length === 0 ? nonComment : or(nonComment, importedCommentVisible, exists(db.select({ id: comments.id }).from(comments)
      .innerJoin(tasks, and(eq(tasks.tenantId, comments.tenantId), eq(tasks.id, comments.taskId)))
      .innerJoin(projects, and(eq(projects.tenantId, tasks.tenantId), eq(projects.id, tasks.projectId)))
      .where(and(eq(comments.tenantId, tenantId), eq(comments.id, commentEntityUuid), isNull(tasks.deletedAt),
        entityInProjects(tasks.projectId, commentProjectIds, includeSensitive)))));
    const nonWorkLog = ne(auditEvents.entityType, 'work_log');
    const workLogVisible = workLogAccess === null || workLogAccess.projectIds?.length === 0 ? nonWorkLog
      : or(nonWorkLog, and(historyAllowed(tenantId, workLogAccess), exists(db.select({ id: workLogs.id }).from(workLogs)
        .leftJoin(projects, and(eq(projects.tenantId, workLogs.tenantId), eq(projects.id, workLogs.projectId)))
        .where(and(eq(workLogs.tenantId, tenantId), eq(workLogs.id, workLogEntityUuid),
          workLogAccess.projectIds === null ? undefined : and(isNotNull(workLogs.projectId), inArray(workLogs.projectId, [...workLogAccess.projectIds])),
          workLogAccess.includeSensitive ? undefined : and(or(isNull(workLogs.projectId), eq(projects.sensitivity, 'normal')),
            sql`NOT ${workLogTainted({ tenantId: sql`${workLogs.tenantId}`, id: sql`${workLogs.id}`, sensitiveTainted: sql`${workLogs.sensitiveTainted}` })}`))))));
    const mappingVisible = workLogAccess === null ? ne(auditEvents.entityType, 't3_host_mapping') : undefined;
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), gt(auditEvents.seq, BigInt(after)), taskVisible, projectVisible, commentVisible, workLogVisible, mappingVisible))
      .orderBy(asc(auditEvents.seq)).limit(limit);
    return rows.map(readEvent);
  },
  find: async (tenantId, id) => {
    const rows = await db.select().from(auditEvents).where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.id, id))).limit(1);
    return rows[0] ? readEvent(rows[0]) : null;
  },
  latestFor: async (tenantId, entityId) => {
    const rows = await db.select({ id: auditEvents.id }).from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityId, entityId))).orderBy(desc(auditEvents.seq)).limit(1);
    return rows[0]?.id ?? null;
  },
  caused: async (tenantId, causeEventId, entityIds) => {
    if (entityIds.length === 0) return [];
    const rows = await db.select().from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), inArray(auditEvents.entityId, [...entityIds]), eq(auditEvents.causeEventId, causeEventId)));
    return rows.map(readEvent);
  },
});
