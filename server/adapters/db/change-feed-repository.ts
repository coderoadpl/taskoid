import { and, asc, eq, gt, inArray, isNotNull, isNull } from 'drizzle-orm';
import { decodePublicId, type PublicIdPrefix } from '@taskoid/domain';
import type { ChangeFeed, ChangeRecord } from '#core/index.js';
import type { Db } from './client.js';
import { actors, auditCounters, auditEvents, comments, sections, statuses, taskRelations, tasks } from './schema.js';

type ProjectRow = { id: string; projectId: string };
type ProjectRows = (tenantId: string, ids: string[]) => Promise<ProjectRow[]>;

const liveAndTrashed = async (read: (trashed: boolean) => Promise<ProjectRow[]>) => (await Promise.all([read(false), read(true)])).flat();

const decodedIds = (prefix: PublicIdPrefix, entityIds: readonly string[]) =>
  [...new Set(entityIds.flatMap((entityId) => decodePublicId(prefix, entityId) ?? []))];

export const createChangeFeed = (db: Db): ChangeFeed => {
  const lookups: Readonly<Record<string, { prefix: PublicIdPrefix; rows: ProjectRows }>> = {
    project: { prefix: 'prj', rows: async (_tenantId, ids) => ids.map((id) => ({ id, projectId: id })) },
    task: { prefix: 'tsk', rows: (tenantId, ids) => liveAndTrashed((trashed) => db.select({ id: tasks.id, projectId: tasks.projectId }).from(tasks)
      .where(and(eq(tasks.tenantId, tenantId), inArray(tasks.id, ids), trashed ? isNotNull(tasks.deletedAt) : isNull(tasks.deletedAt)))) },
    comment: { prefix: 'cmt', rows: (tenantId, ids) => liveAndTrashed((trashed) => db.select({ id: comments.id, projectId: tasks.projectId }).from(comments)
      .innerJoin(tasks, and(eq(tasks.tenantId, comments.tenantId), eq(tasks.id, comments.taskId)))
      .where(and(eq(comments.tenantId, tenantId), inArray(comments.id, ids), trashed ? isNotNull(comments.deletedAt) : isNull(comments.deletedAt)))) },
    status: { prefix: 'sts', rows: (tenantId, ids) => db.select({ id: statuses.id, projectId: statuses.projectId }).from(statuses)
      .where(and(eq(statuses.tenantId, tenantId), inArray(statuses.id, ids))) },
    section: { prefix: 'sec', rows: (tenantId, ids) => db.select({ id: sections.id, projectId: sections.projectId }).from(sections)
      .where(and(eq(sections.tenantId, tenantId), inArray(sections.id, ids))) },
    task_relation: { prefix: 'rel', rows: (tenantId, ids) => db.select({ id: taskRelations.id, projectId: tasks.projectId }).from(taskRelations)
      .innerJoin(tasks, and(eq(tasks.tenantId, taskRelations.tenantId), eq(tasks.id, taskRelations.fromTaskId)))
      .where(and(eq(taskRelations.tenantId, tenantId), inArray(taskRelations.id, ids))) },
  };

  const projectsOf = async (tenantId: string, rows: readonly { entityType: string; entityId: string }[]) => {
    const resolved = new Map<string, string>();
    for (const [entityType, lookup] of Object.entries(lookups)) {
      const entityIds = rows.filter((row) => row.entityType === entityType).map((row) => row.entityId);
      const ids = decodedIds(lookup.prefix, entityIds);
      if (ids.length === 0) continue;
      const byId = new Map((await lookup.rows(tenantId, ids)).map((row) => [row.id, row.projectId]));
      for (const entityId of entityIds) {
        const projectId = byId.get(decodePublicId(lookup.prefix, entityId) ?? '');
        if (projectId !== undefined) resolved.set(entityId, projectId);
      }
    }
    return resolved;
  };

  return {
    head: async (tenantId) => {
      const rows = await db.select({ seq: auditCounters.seq }).from(auditCounters).where(eq(auditCounters.tenantId, tenantId)).limit(1);
      return (rows[0]?.seq ?? 0n).toString();
    },
    list: async (tenantId, after, limit) => {
      const rows = await db.select({
        seq: auditEvents.seq, entityType: auditEvents.entityType, entityId: auditEvents.entityId, action: auditEvents.action,
        at: auditEvents.at, actorId: auditEvents.actorId, actorKind: actors.kind,
      }).from(auditEvents)
        .leftJoin(actors, and(eq(actors.tenantId, auditEvents.tenantId), eq(actors.id, auditEvents.actorId)))
        .where(and(eq(auditEvents.tenantId, tenantId), gt(auditEvents.seq, BigInt(after))))
        .orderBy(asc(auditEvents.seq)).limit(limit);
      const projects = await projectsOf(tenantId, rows);
      return rows.map((row): ChangeRecord => ({
        seq: row.seq.toString(), entityType: row.entityType, entityId: row.entityId, action: row.action,
        at: row.at.toISOString(), actorId: row.actorId, actorKind: row.actorKind, projectId: projects.get(row.entityId) ?? null,
      }));
    },
  };
};
