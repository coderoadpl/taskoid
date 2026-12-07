import { and, asc, desc, eq, exists, gt, inArray, isNotNull, isNull, lte, max, sql, type SQL } from 'drizzle-orm';
import {
  appError, encodePublicId, err, t3HostMappingSchema, WORK_LOG_LIVE_STATES, workLogEventSchema, workLogSchema, workLogTaskLinkSchema, type T3HostMapping, type WorkLog, type WorkLogDisplayState,
} from '@taskoid/domain';
import type { StoredT3HostMapping, StoredWorkLog, T3HostMappingWrite, WorkLogRepository, WorkLogWrite } from '#core/index.js';
import { z } from 'zod';
import { workLogTainted } from './work-log-visibility.js';
import { applyWrite } from './write-pipeline.js';
import { findWriteReceipt } from './write-receipt.js';
import type { Db } from './client.js';
import { projects, t3HostMappings, tasks, tenants, workLogEvents, workLogs, workLogTasks } from './schema.js';

const COLUMNS = [
  ['id', 'id', 'uuid'], ['project_id', 'projectId', 'uuid'], ['actor_id', 'actorId', 'uuid'], ['token_id', 'tokenId', 'text'],
  ['installation_id', 'installationId', 'uuid'], ['agent_kind', 'agentKind', 'text'], ['provider', 'provider', 'text'],
  ['native_session_id', 'nativeSessionId', 'text'], ['native_thread_id', 'nativeThreadId', 'text'], ['root_session_id', 'rootSessionId', 'text'],
  ['forked_from_thread_id', 'forkedFromThreadId', 'text'], ['agent_id', 'agentId', 'text'], ['agent_type', 'agentType', 'text'],
  ['parent_work_log_id', 'parentWorkLogId', 'uuid'], ['t3_environment_id', 't3EnvironmentId', 'text'], ['t3_thread_id', 't3ThreadId', 'text'],
  ['thread_url', 'threadUrl', 'text'], ['host', 'host', 'text'], ['cwd', 'cwd', 'text'], ['repo_root', 'repoRoot', 'text'],
  ['repository_url', 'repositoryUrl', 'text'], ['git_branch', 'gitBranch', 'text'], ['commit_sha', 'commitSha', 'text'],
  ['worktree_path', 'worktreePath', 'text'], ['resume', 'resume', 'jsonb'], ['model_requested', 'modelRequested', 'text'],
  ['model_served', 'modelServed', 'text'], ['title', 'title', 'text'], ['summary', 'summary', 'text'], ['artifacts', 'artifacts', 'jsonb'],
  ['state', 'state', 'text'], ['evidence_level', 'evidenceLevel', 'text'], ['started_at', 'startedAt', 'timestamptz'],
  ['last_activity_at', 'lastActivityAt', 'timestamptz'], ['ended_at', 'endedAt', 'timestamptz'], ['local_sequence', 'localSequence', 'bigint'],
  ['version', 'version', 'integer'],
] as const;
const columnList = sql.raw(COLUMNS.map(([column]) => column).join(', '));
const recordList = sql.raw(COLUMNS.map(([, field]) => `r."${field}"`).join(', '));
const recordShape = sql.raw(COLUMNS.map(([, field, type]) => `"${field}" ${type}`).join(', '));
const updates = sql.raw(COLUMNS.filter(([column]) => column !== 'id').map(([column]) => `${column} = EXCLUDED.${column}`).join(', '));

const iso = (value: Date | null) => value?.toISOString() ?? null;
const readLog = (row: typeof workLogs.$inferSelect): WorkLog => workLogSchema.parse({
  ...row, startedAt: row.startedAt.toISOString(), lastActivityAt: row.lastActivityAt.toISOString(), endedAt: iso(row.endedAt),
});
const withProject = {
  row: workLogs, sensitivity: projects.sensitivity,
  tainted: workLogTainted({ tenantId: sql`${workLogs.tenantId}`, id: sql`${workLogs.id}`, sensitiveTainted: sql`${workLogs.sensitiveTainted}` }),
};
const projectJoin = and(eq(projects.tenantId, workLogs.tenantId), eq(projects.id, workLogs.projectId));
const readStored = ({ row, sensitivity, tainted }: { row: typeof workLogs.$inferSelect; sensitivity: string | null; tainted: unknown }): StoredWorkLog => {
  const sensitive = sensitivity === 'sensitive';
  return { log: readLog(row), sensitive, readSensitive: sensitive || z.boolean().parse(tainted) };
};
const isLive = (state: WorkLogDisplayState) => WORK_LOG_LIVE_STATES.some((live) => live === state);
const stateFilter = (state: WorkLogDisplayState | undefined, stalledBefore: Date) => {
  if (state === undefined) return undefined;
  if (state === 'stalled') return and(inArray(workLogs.state, [...WORK_LOG_LIVE_STATES]), lte(workLogs.lastActivityAt, stalledBefore));
  return isLive(state) ? and(eq(workLogs.state, state), gt(workLogs.lastActivityAt, stalledBefore)) : eq(workLogs.state, state);
};

const projectSensitivityIs = (tenantId: string, guard: NonNullable<WorkLogWrite['projectGuard']>, includeTrashed: boolean) =>
  sql`EXISTS (SELECT 1 FROM projects WHERE tenant_id = ${tenantId} AND id = ${guard.projectId}::uuid
    AND (deleted_at IS NULL OR ${includeTrashed}::boolean) AND sensitivity = ${guard.expectedSensitivity} FOR SHARE)`;

const catalogLock = (tenantId: string, write: WorkLogWrite): SQL[] => (write.parent
  ? [sql`EXISTS (SELECT 1 FROM tenants WHERE id = ${tenantId} AND catalog_version = ${write.parent.catalogVersion} FOR UPDATE)`] : []);

const readSensitiveIs = (expectedReadSensitive: boolean | undefined) => (expectedReadSensitive === false
  ? sql`AND NOT ${workLogTainted({ tenantId: sql`l.tenant_id`, id: sql`l.id`, sensitiveTainted: sql`l.sensitive_tainted` })}` : sql``);

const versionIs = (tenantId: string, id: string, write: WorkLogWrite) => (write.expectedVersion === null
  ? sql`NOT EXISTS (SELECT 1 FROM work_logs WHERE tenant_id = ${tenantId} AND id = ${id}::uuid)`
  : sql`EXISTS (SELECT 1 FROM work_logs l WHERE l.tenant_id = ${tenantId} AND l.id = ${id}::uuid AND l.version = ${write.expectedVersion}
    ${readSensitiveIs(write.expectedReadSensitive)} FOR UPDATE)`);

const guards = (tenantId: string, write: WorkLogWrite): SQL[] => [
  ...(write.projectGuard ? [projectSensitivityIs(tenantId, write.projectGuard, true)] : []),
  ...(write.routeTo ? [projectSensitivityIs(tenantId, write.routeTo, false)] : []),
  ...(write.link ? [sql`EXISTS (SELECT 1 FROM tasks t JOIN projects p ON p.tenant_id = t.tenant_id AND p.id = t.project_id
    WHERE t.tenant_id = ${tenantId} AND t.id = ${write.link.taskId}::uuid AND t.project_id = ${write.link.expectedProjectId}::uuid
    AND t.deleted_at IS NULL AND p.sensitivity = ${write.link.expectedSensitivity} FOR SHARE)`] : []),
  ...(write.parent ? [sql`EXISTS (SELECT 1 FROM work_logs WHERE tenant_id = ${tenantId} AND id = ${write.parent.id}::uuid
    AND project_id IS NOT DISTINCT FROM ${write.parent.expectedProjectId}::uuid FOR SHARE)`] : []),
];

const writeCondition = (tenantId: string, id: string, write: WorkLogWrite) =>
  sql.join([...catalogLock(tenantId, write), versionIs(tenantId, id, write), ...guards(tenantId, write)], sql` AND `);

const readEvent = (row: typeof workLogEvents.$inferSelect) => workLogEventSchema.parse({
  ...row, occurredAt: row.occurredAt.toISOString(), receivedAt: row.receivedAt.toISOString(),
});

const RACE_CODES: readonly unknown[] = ['40P01', '40001'];
const isRace = (error: unknown, constraints: readonly string[]): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && RACE_CODES.includes(error.code)) return true;
  if ('code' in error && error.code === '23505' && 'constraint' in error && typeof error.constraint === 'string' && constraints.includes(error.constraint)) return true;
  return 'cause' in error && isRace(error.cause, constraints);
};
const settled = async <T>(write: () => Promise<T>, constraints: readonly string[] = []) => {
  try {
    return await write();
  } catch (error) {
    if (isRace(error, constraints)) return err(appError('conflict', 'Work log changed during the write', { reason: 'workspace_changed' }));
    throw error;
  }
};

const storedMapping = (row: typeof t3HostMappings.$inferSelect): T3HostMapping =>
  t3HostMappingSchema.parse({ host: row.host, environmentId: row.environmentId, version: row.version, updatedAt: row.updatedAt.toISOString() });

const mappingIs = (tenantId: string, write: T3HostMappingWrite) => {
  if (write.op === 'insert') return sql`NOT EXISTS (SELECT 1 FROM t3_host_mappings WHERE tenant_id = ${tenantId} AND host = ${write.host})`;
  const deleted = write.op === 'revive' ? sql`deleted_at IS NOT NULL` : sql`deleted_at IS NULL`;
  return sql`EXISTS (SELECT 1 FROM t3_host_mappings WHERE tenant_id = ${tenantId} AND host = ${write.host} AND ${deleted} AND version = ${write.expectedVersion} FOR UPDATE)`;
};

const mappingWrite = (tenantId: string, write: T3HostMappingWrite, rows: readonly T3HostMapping[]) => {
  const row = rows[0];
  if (write.op === 'unchanged' || row === undefined) return sql`SELECT null::text AS host WHERE false`;
  if (write.op === 'delete') return sql`
    UPDATE t3_host_mappings SET deleted_at = ${write.deletedAt}::timestamptz, version = version + 1, updated_at = ${write.deletedAt}::timestamptz
    WHERE tenant_id = ${tenantId} AND host = ${write.host} AND deleted_at IS NULL AND version = ${write.expectedVersion} AND EXISTS (SELECT 1 FROM eligible)
    RETURNING host`;
  if (write.op === 'revive') return sql`
    UPDATE t3_host_mappings SET environment_id = ${row.environmentId}, deleted_at = NULL, version = ${row.version}, updated_at = ${row.updatedAt}::timestamptz
    WHERE tenant_id = ${tenantId} AND host = ${write.host} AND deleted_at IS NOT NULL AND version = ${write.expectedVersion} AND EXISTS (SELECT 1 FROM eligible)
    RETURNING host`;
  if (write.op === 'update') return sql`
    UPDATE t3_host_mappings SET environment_id = ${row.environmentId}, version = ${row.version}, updated_at = ${row.updatedAt}::timestamptz
    WHERE tenant_id = ${tenantId} AND host = ${write.host} AND deleted_at IS NULL AND version = ${write.expectedVersion} AND EXISTS (SELECT 1 FROM eligible)
    RETURNING host`;
  return sql`
    INSERT INTO t3_host_mappings (tenant_id, host, environment_id, version, updated_at)
    SELECT ${tenantId}, ${row.host}, ${row.environmentId}, ${row.version}, ${row.updatedAt}::timestamptz FROM eligible
    RETURNING host`;
};

export const createWorkLogRepository = (db: Db): WorkLogRepository => ({
  list: async (tenantId, page, visibleProjectIds) => {
    const { after, limit } = page;
    if (visibleProjectIds !== null && visibleProjectIds.length === 0) return { items: [], next: null };
    const rows = await db.select(withProject).from(workLogs).leftJoin(projects, projectJoin).where(and(
      eq(workLogs.tenantId, tenantId),
      visibleProjectIds === null ? undefined : inArray(workLogs.projectId, [...visibleProjectIds]),
      page.projectId === undefined ? undefined : eq(workLogs.projectId, page.projectId),
      stateFilter(page.state, new Date(page.stalledBefore)),
      page.agentKind === undefined ? undefined : eq(workLogs.agentKind, page.agentKind),
      page.unrouted === undefined ? undefined : page.unrouted ? isNull(workLogs.projectId) : isNotNull(workLogs.projectId),
      page.taskId === undefined ? undefined : exists(db.select({ id: workLogTasks.taskId }).from(workLogTasks).where(and(
        eq(workLogTasks.tenantId, tenantId), eq(workLogTasks.workLogId, workLogs.id), eq(workLogTasks.taskId, page.taskId)))),
      page.epicId === undefined ? undefined : exists(db.select({ id: workLogTasks.taskId }).from(workLogTasks)
        .innerJoin(tasks, and(eq(tasks.tenantId, tenantId), eq(tasks.id, workLogTasks.taskId), isNull(tasks.deletedAt)))
        .where(and(eq(workLogTasks.tenantId, tenantId), eq(workLogTasks.workLogId, workLogs.id), eq(tasks.epicId, page.epicId),
          visibleProjectIds === null ? undefined : inArray(tasks.projectId, [...visibleProjectIds])))),
      after === null ? undefined : sql`(date_trunc('milliseconds', ${workLogs.startedAt}), ${workLogs.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
    )).orderBy(sql`date_trunc('milliseconds', ${workLogs.startedAt})`, asc(workLogs.id)).limit(limit + 1);
    const items = rows.slice(0, limit).map(readStored);
    const last = items.at(-1)?.log;
    return { items, next: rows.length > limit && last ? { createdAt: last.startedAt, id: last.id } : null };
  },
  find: async (tenantId, id) => {
    const rows = await db.select(withProject).from(workLogs).leftJoin(projects, projectJoin)
      .where(and(eq(workLogs.tenantId, tenantId), eq(workLogs.id, id))).limit(1);
    return rows[0] ? readStored(rows[0]) : null;
  },
  findBySession: async (tenantId, key) => {
    const rows = await db.select(withProject).from(workLogs).leftJoin(projects, projectJoin).where(and(
      eq(workLogs.tenantId, tenantId), eq(workLogs.agentKind, key.agentKind),
      sql`coalesce(${workLogs.installationId}::text, '') = ${key.installationId ?? ''}`,
      sql`coalesce(${workLogs.nativeThreadId}, ${workLogs.nativeSessionId}) = ${key.nativeThreadId ?? key.nativeSessionId}`,
      sql`coalesce(${workLogs.agentId}, '') = ${key.agentId ?? ''}`,
    )).limit(1);
    return rows[0] ? readStored(rows[0]) : null;
  },
  tasks: async (tenantId, workLogId) => {
    const rows = await db.select({ taskId: workLogTasks.taskId, relation: workLogTasks.relation, projectId: tasks.projectId }).from(workLogTasks)
      .innerJoin(tasks, and(eq(tasks.tenantId, workLogTasks.tenantId), eq(tasks.id, workLogTasks.taskId), isNull(tasks.deletedAt)))
      .where(and(eq(workLogTasks.tenantId, tenantId), eq(workLogTasks.workLogId, workLogId))).orderBy(asc(workLogTasks.taskId));
    return rows.map((row) => ({ ...workLogTaskLinkSchema.parse(row), projectId: row.projectId }));
  },
  events: async (tenantId, workLogId, limit) => {
    const rows = await db.select().from(workLogEvents).where(and(eq(workLogEvents.tenantId, tenantId), eq(workLogEvents.workLogId, workLogId)))
      .orderBy(desc(workLogEvents.occurredAt), desc(workLogEvents.id)).limit(limit);
    return rows.reverse().map(readEvent);
  },
  latestEventReceivedAt: async (tenantId, workLogId) => {
    const [row] = await db.select({ latest: max(workLogEvents.receivedAt) }).from(workLogEvents)
      .where(and(eq(workLogEvents.tenantId, tenantId), eq(workLogEvents.workLogId, workLogId)));
    return row?.latest?.toISOString() ?? null;
  },
  findEvent: async (tenantId, workLogId, sourceEventId) => {
    const rows = await db.select().from(workLogEvents).where(and(
      eq(workLogEvents.tenantId, tenantId), eq(workLogEvents.workLogId, workLogId), eq(workLogEvents.sourceEventId, sourceEventId))).limit(1);
    return rows[0] ? readEvent(rows[0]) : null;
  },
  liveProject: async (tenantId, projectId) => {
    const rows = await db.select({ sensitivity: projects.sensitivity }).from(projects)
      .where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId), isNull(projects.deletedAt))).limit(1);
    return rows[0] ? { sensitive: rows[0].sensitivity === 'sensitive' } : null;
  },
  liveTask: async (tenantId, taskId) => {
    const rows = await db.select({ projectId: tasks.projectId, sensitivity: projects.sensitivity }).from(tasks)
      .innerJoin(projects, and(eq(projects.tenantId, tasks.tenantId), eq(projects.id, tasks.projectId)))
      .where(and(eq(tasks.tenantId, tenantId), eq(tasks.id, taskId), isNull(tasks.deletedAt))).limit(1);
    return rows[0] ? { projectId: rows[0].projectId, sensitive: rows[0].sensitivity === 'sensitive' } : null;
  },
  projectSensitivity: async (tenantId, projectId) => {
    const rows = await db.select({ sensitivity: projects.sensitivity }).from(projects)
      .where(and(eq(projects.tenantId, tenantId), eq(projects.id, projectId))).limit(1);
    if (!rows[0]) return null;
    return rows[0].sensitivity === 'sensitive' ? 'sensitive' : 'normal';
  },
  eventData: async (tenantId, workLogId) => {
    const rows = await db.select().from(workLogEvents).where(and(eq(workLogEvents.tenantId, tenantId), eq(workLogEvents.workLogId, workLogId)));
    return rows.map((row) => readEvent(row).data);
  },
  catalogVersion: async (tenantId) => {
    const rows = await db.select({ version: tenants.catalogVersion }).from(tenants).where(eq(tenants.id, tenantId)).limit(1);
    return rows[0]?.version ?? 0;
  },
  replay: (tenantId, request) => findWriteReceipt(db, tenantId, request),
  write: async (plan, write) => {
    const log = plan.rows[0];
    if (!log) throw new Error('A work log write needs exactly one row');
    const { tenantId } = plan;
    const related = sql`${write.parent ? sql`
      bumped_catalog AS (
        UPDATE tenants SET catalog_version = catalog_version + 1 WHERE id = ${tenantId} AND EXISTS (SELECT 1 FROM eligible) RETURNING id
      ),` : sql``}
      written_event AS (
        INSERT INTO work_log_events (id, tenant_id, work_log_id, event_name, source_event_id, occurred_at, received_at, data)
        SELECT r.id, ${tenantId}, r."workLogId", r."eventName", r."sourceEventId", r."occurredAt", r."receivedAt", r.data
        FROM jsonb_to_recordset(${JSON.stringify(write.event ? [write.event] : [])}::jsonb)
        AS r(id uuid, "workLogId" uuid, "eventName" text, "sourceEventId" text, "occurredAt" timestamptz, "receivedAt" timestamptz, data jsonb), eligible
        RETURNING id
      ),
      written_link AS (
        INSERT INTO worklog_tasks (tenant_id, work_log_id, task_id, relation)
        SELECT ${tenantId}, ${log.id}::uuid, r."taskId", r.relation
        FROM jsonb_to_recordset(${JSON.stringify(write.link ? [{ taskId: write.link.taskId, relation: write.link.relation }] : [])}::jsonb)
        AS r("taskId" uuid, relation text), eligible
        ON CONFLICT (work_log_id, task_id) DO UPDATE SET relation = EXCLUDED.relation WHERE worklog_tasks.tenant_id = EXCLUDED.tenant_id
        RETURNING task_id
      ),`;
    return settled(() => applyWrite(db, plan, sql`
      INSERT INTO work_logs (tenant_id, ${columnList})
      SELECT ${tenantId}, ${recordList} FROM jsonb_to_recordset(${JSON.stringify(plan.rows)}::jsonb) AS r(${recordShape}), eligible
      ON CONFLICT (id) DO UPDATE SET ${updates} WHERE work_logs.tenant_id = EXCLUDED.tenant_id
      RETURNING id
    `, related, writeCondition(tenantId, log.id, write)), ['work_logs_session_identity_uidx', 'work_log_events_source_key', 'work_logs_pkey']);
  },
  recordReceipt: (tenantId, log, write, request, response) => settled(() => applyWrite(db,
    { tenantId, result: null, rows: [], audit: [], request, response }, sql`SELECT null::uuid AS id WHERE false`, sql``,
    writeCondition(tenantId, log.id, { ...write, expectedVersion: log.version }), [encodePublicId('wl', log.id) ?? log.id])),
  t3HostMappings: async (tenantId) => {
    const rows = await db.select().from(t3HostMappings).where(and(eq(t3HostMappings.tenantId, tenantId), isNull(t3HostMappings.deletedAt))).orderBy(asc(t3HostMappings.host));
    return rows.map(storedMapping);
  },
  findT3HostMapping: async (tenantId, host): Promise<StoredT3HostMapping | null> => {
    const [row] = await db.select().from(t3HostMappings).where(and(eq(t3HostMappings.tenantId, tenantId), eq(t3HostMappings.host, host))).limit(1);
    return row ? { mapping: storedMapping(row), deleted: row.deletedAt !== null } : null;
  },
  writeT3HostMapping: (plan, write) => settled(() => applyWrite(db, plan, mappingWrite(plan.tenantId, write, plan.rows), sql``,
    mappingIs(plan.tenantId, write), write.op === 'unchanged' ? [write.host] : undefined), ['t3_host_mappings_pkey']),
});
