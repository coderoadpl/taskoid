import { and, asc, desc, eq, exists, getTableColumns, gt, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { auditEventSchema } from '@taskoid/domain';
import { redactCommentChange, redactTaskChange, type AuditRepository, type WorkLogAuditAccess } from '#core/index.js';
import type { Db } from './client.js';
import { auditEvents, comments, projects, sections, statuses, tasks, workLogs } from './schema.js';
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
const WORKSPACE_LEVEL_ENTITIES = ['comment', 'work_log', 't3_host_mapping', 'label', 'workspace', 'actor', 'epic'];

const uuidIn = (value: SQL, ids: readonly string[]) =>
  sql`COALESCE(${value}::text IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}), false)`;
const recordedTaskProject = (tenantId: string, side: 'before' | 'after') => {
  const window = side === 'after' ? sql`h.seq <= ${auditEvents.seq} ORDER BY h.seq DESC` : sql`h.seq > ${auditEvents.seq} ORDER BY h.seq ASC`;
  return sql`(SELECT ${publicUuid(sql`(hc.value ->> ${sql.raw(`'${side}'`)})`, 'prj')} FROM audit_events h
    CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS hc(value)
    WHERE h.tenant_id = ${tenantId} AND h.entity_type = 'task' AND h.entity_id = ${auditEvents.entityId}
      AND hc.value ->> 'field' = 'projectId' AND jsonb_typeof(hc.value -> ${sql.raw(`'${side}'`)}) = 'string' AND ${window} LIMIT 1)`;
};
const taskProjectAtEvent = (tenantId: string) => sql`COALESCE(${recordedTaskProject(tenantId, 'after')}, ${recordedTaskProject(tenantId, 'before')},
  (SELECT t.project_id FROM tasks t WHERE t.tenant_id = ${tenantId} AND t.id = ${taskEntityUuid} AND t.deleted_at IS NULL))`;
const recordedValues = (fields: readonly string[]) => sql`SELECT moved.v FROM jsonb_array_elements(${auditEvents.changes}) AS ch(value)
  CROSS JOIN LATERAL (VALUES (ch.value -> 'before'), (ch.value -> 'after')) AS moved(v)
  WHERE ch.value ->> 'field' IN (${sql.join(fields.map((field) => sql`${field}`), sql`, `)}) AND jsonb_typeof(moved.v) = 'string'`;
const recordedProjectsAllowed = (ids: readonly string[]) =>
  sql`NOT EXISTS (SELECT 1 FROM (${recordedValues(['projectId'])}) AS recorded WHERE NOT ${uuidIn(publicUuid(sql`(recorded.v #>> '{}')`, 'prj'), ids)})`;
const relationEndpointsAllowed = (tenantId: string, ids: readonly string[]) => {
  const relationUuid = publicUuid(sql`${auditEvents.entityId}`, 'rel');
  const endpoints = sql`(
    SELECT ${publicUuid(sql`(recorded.v #>> '{}')`, 'tsk')} AS id FROM (${recordedValues(['fromTaskId', 'toTaskId'])}) AS recorded
    UNION SELECT r.from_task_id FROM task_relations r WHERE r.tenant_id = ${tenantId} AND r.id = ${relationUuid}
    UNION SELECT r.to_task_id FROM task_relations r WHERE r.tenant_id = ${tenantId} AND r.id = ${relationUuid}
  ) AS endpoint`;
  return sql`EXISTS (SELECT 1 FROM ${endpoints}) AND NOT EXISTS (SELECT 1 FROM ${endpoints}
    WHERE NOT ${uuidIn(sql`(SELECT t.project_id FROM tasks t WHERE t.tenant_id = ${tenantId} AND t.id = endpoint.id AND t.deleted_at IS NULL)`, ids)})`;
};
const listedProjectsVisible = (db: Db, tenantId: string, ids: readonly string[]) => {
  const workspaceLevel = inArray(auditEvents.entityType, WORKSPACE_LEVEL_ENTITIES);
  if (ids.length === 0) return workspaceLevel;
  const ownedByListed = (table: typeof statuses | typeof sections, prefix: string) => exists(db.select({ id: table.id }).from(table)
    .where(and(eq(table.tenantId, tenantId), eq(table.id, publicUuid(sql`${auditEvents.entityId}`, prefix)), inArray(table.projectId, [...ids]))));
  return or(workspaceLevel,
    and(eq(auditEvents.entityType, 'project'), uuidIn(publicUuid(sql`${auditEvents.entityId}`, 'prj'), ids)),
    and(eq(auditEvents.entityType, 'task'), uuidIn(taskProjectAtEvent(tenantId), ids), recordedProjectsAllowed(ids)),
    and(eq(auditEvents.entityType, 'status'), ownedByListed(statuses, 'sts')),
    and(eq(auditEvents.entityType, 'section'), ownedByListed(sections, 'sec')),
    and(eq(auditEvents.entityType, 'task_relation'), relationEndpointsAllowed(tenantId, ids)));
};

const taskProjectCandidates = (tenantId: string) => sql`(
  SELECT t.project_id AS id FROM tasks t WHERE t.tenant_id = ${tenantId} AND t.id = ${taskEntityUuid}
  UNION SELECT ${publicUuid(sql`(hv.v #>> '{}')`, 'prj')} FROM audit_events h
    CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS hc(value)
    CROSS JOIN LATERAL (VALUES (hc.value -> 'before'), (hc.value -> 'after')) AS hv(v)
    WHERE h.tenant_id = ${tenantId} AND h.entity_type = 'task' AND h.entity_id = ${auditEvents.entityId}
      AND hc.value ->> 'field' = 'projectId' AND jsonb_typeof(hv.v) = 'string'
) AS candidate`;
const commentTaskRefs = (tenantId: string) => sql`(
  SELECT ${auditEvents.entityId} AS id WHERE ${auditEvents.action} = ${IMPORTED_COMMENT_ACTION}
  UNION SELECT hv.v #>> '{}' FROM audit_events h
    CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS hc(value)
    CROSS JOIN LATERAL (VALUES (hc.value -> 'before'), (hc.value -> 'after')) AS hv(v)
    WHERE h.tenant_id = ${tenantId} AND h.entity_type = 'comment' AND h.entity_id = ${auditEvents.entityId}
      AND hc.value ->> 'field' = 'taskId' AND jsonb_typeof(hv.v) = 'string'
)`;
const commentProjectCandidates = (tenantId: string) => sql`(
  SELECT t.project_id AS id FROM tasks t WHERE t.tenant_id = ${tenantId}
    AND t.id IN (SELECT c.task_id FROM comments c WHERE c.tenant_id = ${tenantId} AND c.id = ${commentEntityUuid})
  UNION SELECT t.project_id FROM tasks t WHERE t.tenant_id = ${tenantId}
    AND t.id IN (SELECT ${publicUuid(sql`ref.id`, 'tsk')} FROM ${commentTaskRefs(tenantId)} AS ref)
  UNION SELECT ${publicUuid(sql`(hv.v #>> '{}')`, 'prj')} FROM audit_events h
    CROSS JOIN LATERAL jsonb_array_elements(h.changes) AS hc(value)
    CROSS JOIN LATERAL (VALUES (hc.value -> 'before'), (hc.value -> 'after')) AS hv(v)
    WHERE h.tenant_id = ${tenantId} AND h.entity_type = 'task' AND h.entity_id IN (SELECT ref.id FROM ${commentTaskRefs(tenantId)} AS ref)
      AND hc.value ->> 'field' = 'projectId' AND jsonb_typeof(hv.v) = 'string'
) AS candidate`;
const sensitiveAmong = (tenantId: string, candidates: SQL) => sql<boolean>`NOT (
  EXISTS (SELECT 1 FROM ${candidates})
  AND NOT EXISTS (SELECT 1 FROM ${candidates} WHERE candidate.id IS NULL OR NOT EXISTS (
    SELECT 1 FROM projects p WHERE p.tenant_id = ${tenantId} AND p.id = candidate.id AND p.sensitivity = 'normal')))`;
const sensitiveTaskEvent = (tenantId: string) => sql<boolean>`${auditEvents.entityType} = 'task' AND ${sensitiveAmong(tenantId, taskProjectCandidates(tenantId))}`;
const sensitiveCommentEvent = (tenantId: string) => sql<boolean>`${auditEvents.entityType} = 'comment' AND ${sensitiveAmong(tenantId, commentProjectCandidates(tenantId))}`;
const redactChanges = (event: ReturnType<typeof readEvent>) =>
  ({ ...event, changes: event.changes.map(event.entityType === 'comment' ? redactCommentChange : redactTaskChange) });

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
    const rows = await db.select({ ...getTableColumns(auditEvents), redact: includeSensitive ? sql<boolean>`false` : sql<boolean>`(${sensitiveTaskEvent(tenantId)}) OR (${sensitiveCommentEvent(tenantId)})` }).from(auditEvents)
      .where(and(eq(auditEvents.tenantId, tenantId), gt(auditEvents.seq, BigInt(after)), taskVisible, projectVisible, commentVisible, workLogVisible, mappingVisible,
        projectIds === undefined ? undefined : listedProjectsVisible(db, tenantId, projectIds)))
      .orderBy(asc(auditEvents.seq)).limit(limit);
    return rows.map(({ redact, ...row }) => redact ? redactChanges(readEvent(row)) : readEvent(row));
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
