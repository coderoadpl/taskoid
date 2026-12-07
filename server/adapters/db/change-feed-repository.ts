import { and, asc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { decodePublicId, encodePublicId, type PublicIdPrefix } from '@taskoid/domain';
import type { ChangeFeed, ChangeRecord } from '#core/index.js';
import type { Db } from './client.js';
import { actors, auditCounters, auditEvents, comments, sections, statuses, taskRelations, tasks, workLogs } from './schema.js';

const auditChangesSchema = z.array(z.object({ field: z.string(), before: z.unknown(), after: z.unknown() }));
const seqSchema = z.string().regex(/^\d+$/);
const headResult = z.object({ rows: z.tuple([z.object({ head: seqSchema })]) });
const replayResult = z.object({ rows: z.tuple([z.object({
  head: seqSchema, expired: z.boolean(), events: z.array(z.object({
    seq: seqSchema, entityType: z.string(), entityId: z.string(), action: z.string(), at: z.iso.datetime(),
    actorId: z.uuid().nullable(), actorKind: z.enum(['human', 'agent']).nullable(), requestId: z.string(), changes: z.unknown(),
  })),
})]) });

export const changeHead = (tenantId: string) => sql`COALESCE((SELECT seq FROM ${auditCounters} WHERE tenant_id = ${tenantId}), 0)::text`;

const recorded = (changes: unknown, fields: readonly string[], prefix: PublicIdPrefix): string[] => {
  const parsed = auditChangesSchema.safeParse(changes);
  if (!parsed.success) return [];
  const values = parsed.data.filter((change) => fields.includes(change.field)).flatMap((change) => [change.after, change.before]);
  return unique(values.flatMap((value) => (typeof value === 'string' ? decodePublicId(prefix, value) ?? [] : [])));
};

const unique = <T>(values: readonly T[]): T[] => [...new Set(values)];

const decoded = (prefix: PublicIdPrefix, entityId: string): string[] => {
  const id = decodePublicId(prefix, entityId);
  return id === null ? [] : [id];
};

interface FeedRow {
  seq: bigint;
  entityType: string;
  entityId: string;
  action: string;
  changes: unknown;
}

interface Resolution {
  readonly projectIds: readonly string[];
  readonly projectMatch: 'any' | 'all';
  readonly taskIds: readonly string[];
}

const NONE: Resolution = { projectIds: [], projectMatch: 'any', taskIds: [] };

interface ProjectMove {
  readonly seq: bigint;
  readonly before: string | null;
  readonly after: string | null;
}

const projectMoveOf = (seq: bigint, changes: unknown): ProjectMove | null => {
  const parsed = auditChangesSchema.safeParse(changes);
  const change = parsed.success ? parsed.data.find((entry) => entry.field === 'projectId') : undefined;
  if (change === undefined) return null;
  const project = (value: unknown) => (typeof value === 'string' ? decodePublicId('prj', value) : null);
  return { seq, before: project(change.before), after: project(change.after) };
};

const liveAndTrashed = async <T>(read: (trashed: boolean) => Promise<T[]>) => (await Promise.all([read(false), read(true)])).flat();

const byId = async <K extends string>(ids: readonly string[], read: (ids: string[]) => Promise<({ id: string } & Record<K, string>)[]>, key: K) =>
  new Map(ids.length === 0 ? [] : (await read(unique(ids))).map((row) => [row.id, row[key]]));

export const createChangeFeed = (db: Db): ChangeFeed => {
  const resolve = async (tenantId: string, rows: readonly FeedRow[]): Promise<Resolution[]> => {
    const ofType = (entityType: string, prefix: PublicIdPrefix) => rows.filter((row) => row.entityType === entityType).flatMap((row) => decoded(prefix, row.entityId));
    const commentTasks = await byId(ofType('comment', 'cmt'), (ids) => liveAndTrashed((trashed) => db.select({ id: comments.id, taskId: comments.taskId }).from(comments)
      .where(and(eq(comments.tenantId, tenantId), inArray(comments.id, ids), trashed ? isNotNull(comments.deletedAt) : isNull(comments.deletedAt)))), 'taskId');
    const relations = new Map(ofType('task_relation', 'rel').length === 0 ? [] : (await db.select({ id: taskRelations.id, from: taskRelations.fromTaskId, to: taskRelations.toTaskId })
      .from(taskRelations).where(and(eq(taskRelations.tenantId, tenantId), inArray(taskRelations.id, unique(ofType('task_relation', 'rel'))))))
      .map((row) => [row.id, [row.from, row.to]]));
    const statusProjects = await byId(ofType('status', 'sts'), (ids) => db.select({ id: statuses.id, projectId: statuses.projectId }).from(statuses)
      .where(and(eq(statuses.tenantId, tenantId), inArray(statuses.id, ids))), 'projectId');
    const sectionProjects = await byId(ofType('section', 'sec'), (ids) => db.select({ id: sections.id, projectId: sections.projectId }).from(sections)
      .where(and(eq(sections.tenantId, tenantId), inArray(sections.id, ids))), 'projectId');
    const workLogProjects = await byId(ofType('work_log', 'wl'), async (ids) => (await db.select({ id: workLogs.id, projectId: workLogs.projectId }).from(workLogs)
      .where(and(eq(workLogs.tenantId, tenantId), inArray(workLogs.id, ids), isNotNull(workLogs.projectId))))
      .flatMap(({ id, projectId }) => projectId === null ? [] : [{ id, projectId }]), 'projectId');

    const tasksOf = (row: FeedRow): string[] => {
      if (row.entityType === 'task') return decoded('tsk', row.entityId);
      if (row.entityType === 'comment') {
        const fromAudit = recorded(row.changes, ['taskId'], 'tsk');
        return fromAudit.length > 0 ? fromAudit : decoded('cmt', row.entityId).flatMap((id) => commentTasks.get(id) ?? []);
      }
      if (row.entityType === 'task_relation') {
        const fromAudit = recorded(row.changes, ['fromTaskId', 'toTaskId'], 'tsk');
        return fromAudit.length > 0 ? fromAudit : decoded('rel', row.entityId).flatMap((id) => relations.get(id) ?? []);
      }
      return [];
    };
    const rowTasks = rows.map(tasksOf);
    const taskProjects = await byId(rowTasks.flat(), (ids) => liveAndTrashed((trashed) => db.select({ id: tasks.id, projectId: tasks.projectId }).from(tasks)
      .where(and(eq(tasks.tenantId, tenantId), inArray(tasks.id, ids), trashed ? isNotNull(tasks.deletedAt) : isNull(tasks.deletedAt)))), 'projectId');
    const movedTasks = unique(rowTasks.flat()).flatMap((id) => encodePublicId('tsk', id) ?? []);
    const moves = new Map<string, ProjectMove[]>();
    if (movedTasks.length > 0) {
      const moveRows = await db.select({ seq: auditEvents.seq, entityId: auditEvents.entityId, changes: auditEvents.changes }).from(auditEvents)
        .where(and(eq(auditEvents.tenantId, tenantId), eq(auditEvents.entityType, 'task'), inArray(auditEvents.entityId, movedTasks),
          sql`${auditEvents.changes} @> ${JSON.stringify([{ field: 'projectId' }])}::jsonb`))
        .orderBy(asc(auditEvents.seq));
      for (const moveRow of moveRows) {
        const taskId = decodePublicId('tsk', moveRow.entityId);
        const move = projectMoveOf(moveRow.seq, moveRow.changes);
        if (taskId !== null && move !== null) moves.set(taskId, [...(moves.get(taskId) ?? []), move]);
      }
    }
    const projectAt = (taskId: string, seq: bigint): string | undefined => {
      const history = moves.get(taskId) ?? [];
      return history.findLast((move) => move.seq <= seq && move.after !== null)?.after
        ?? history.find((move) => move.seq > seq && move.before !== null)?.before
        ?? taskProjects.get(taskId);
    };

    return rows.map((row, index): Resolution => {
      const taskIds = rowTasks[index] ?? [];
      const history = recorded(row.changes, ['projectId'], 'prj');
      if (row.entityType === 'project') return { ...NONE, projectIds: decoded('prj', row.entityId) };
      if (row.entityType === 'task') return { ...NONE, projectIds: history.length > 0 ? history : taskIds.flatMap((id) => projectAt(id, row.seq) ?? []) };
      if (row.entityType === 'status' || row.entityType === 'section') {
        const current = (row.entityType === 'status' ? statusProjects : sectionProjects).get(decoded(row.entityType === 'status' ? 'sts' : 'sec', row.entityId)[0] ?? '');
        return { ...NONE, projectIds: history.length > 0 || current === undefined ? history : [current] };
      }
      if (row.entityType === 'work_log') {
        const current = workLogProjects.get(decoded('wl', row.entityId)[0] ?? '');
        if (row.action === 'work_log.route' || (row.action === 'work_log.update' && history.length > 0)) {
          return { ...NONE, projectIds: history.length > 0 || current === undefined ? history : [current] };
        }
        return { ...NONE, projectIds: current === undefined ? [] : [current] };
      }
      if (row.entityType !== 'comment' && row.entityType !== 'task_relation') return NONE;
      const projects = taskIds.map((id) => projectAt(id, row.seq));
      const wireTasks = taskIds.flatMap((id) => encodePublicId('tsk', id) ?? []);
      if (taskIds.length === 0 || projects.some((projectId) => projectId === undefined)) return { projectIds: [], projectMatch: 'all', taskIds: wireTasks };
      return { projectIds: unique(projects.flatMap((projectId) => projectId ?? [])), projectMatch: row.entityType === 'task_relation' ? 'all' : 'any', taskIds: wireTasks };
    });
  };

  return {
    head: async (tenantId) => headResult.parse(await db.execute(sql`SELECT ${changeHead(tenantId)} AS head`)).rows[0].head,
    replay: async (tenantId, after, limit, cutoff) => {
      const since = sql`${after}::bigint`;
      const result = await db.execute(sql`WITH bounds AS (
        SELECT ${changeHead(tenantId)} AS head, EXISTS (
          SELECT 1 FROM audit_events WHERE tenant_id = ${tenantId} AND seq > ${since} AND at < ${cutoff}::timestamptz AND source <> 'import'
        ) AS expired
      ) SELECT head, expired, COALESCE((SELECT jsonb_agg(to_jsonb(page) - 'order' ORDER BY page."order") FROM (
        SELECT e.seq AS "order", e.seq::text AS seq, e.entity_type AS "entityType", e.entity_id AS "entityId", e.action,
          to_char(e.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
          e.actor_id AS "actorId", a.kind AS "actorKind", e.request_id AS "requestId", e.changes
        FROM audit_events e LEFT JOIN ${actors} a ON a.tenant_id = e.tenant_id AND a.id = e.actor_id
        WHERE NOT bounds.expired AND e.tenant_id = ${tenantId} AND e.seq > ${since} AND e.seq <= bounds.head::bigint
        ORDER BY e.seq LIMIT ${limit}
      ) page), '[]'::jsonb) AS events FROM bounds`);
      const { head, expired, events } = replayResult.parse(result).rows[0];
      const resolved = await resolve(tenantId, events.map((row) => ({ ...row, seq: BigInt(row.seq) })));
      const rows = events.map(({ seq, entityType, entityId, action, at, actorId, actorKind, requestId }, index): ChangeRecord => ({
        seq, entityType, entityId, action, at, actorId, actorKind, requestId, ...(resolved[index] ?? NONE),
      }));
      return { head, expired, rows };
    },
  };
};
