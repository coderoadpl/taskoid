import { z } from 'zod';
import { compareDates, labelSchema, quickAddDirectorySchema, taskSchema, zonedMoment, type CalendarSpec, type Task } from '@taskoid/domain';
import { labelRecord } from './label-storage.js';
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql, type AnyColumn } from 'drizzle-orm';
import type { TaskRepository } from '#core/index.js';
import type { Db } from './client.js';
import { tasks } from './schema.js';
import { readTaskRow, taskRecord, yearZeroAsBc } from './task-storage.js';
import { readTaskRelations } from './task-relation-storage.js';

const CLOSED = ['completed', 'cancelled'];
const DAY_FILTER_BATCH = 100;

// IANA offsets are shorter than a day; the padding keeps this prefilter independent of PostgreSQL's tzdata.
const dayCandidate = (column: AnyColumn, day: string, bound: 'from' | 'to') => {
  const [instantOp, dayOp, padding] = bound === 'from' ? [sql`>=`, sql`>=`, -1] : [sql`<`, sql`<=`, 2];
  const at = sql`${yearZeroAsBc(sql`${column}->>'at'`)}::timestamptz`;
  return sql`(CASE ${column}->>'kind'
    WHEN 'date' THEN ${yearZeroAsBc(sql`${column}->>'date'`)}::date ${dayOp} ${day}::date
    WHEN 'instant' THEN ${at} ${instantOp} ((${day}::date + ${padding}::int)::timestamp AT TIME ZONE 'UTC') END)`;
};

const plainDate = (iso: string) => {
  const [year = 1, month = 1, day = 1] = iso.split('-').map(Number);
  return { year, month, day };
};

const matchesDays = (spec: CalendarSpec | null, from: string | undefined, to: string | undefined) => {
  if (from === undefined && to === undefined) return true;
  if (spec === null) return false;
  const date = spec.kind === 'date' ? plainDate(spec.date) : zonedMoment(Date.parse(spec.at), spec.tz).date;
  return (from === undefined || compareDates(date, plainDate(from)) >= 0)
    && (to === undefined || compareDates(date, plainDate(to)) <= 0);
};

export const createTaskRepository = (db: Db): TaskRepository => ({
  relations: readTaskRelations(db),
  find: async (tenantId, key) => {
    const rows = await db.select({ task: taskRecord, labels: sql`COALESCE((SELECT jsonb_agg(label) FROM (SELECT ${labelRecord} AS label FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND id IN (SELECT jsonb_array_elements_text(tasks.label_ids)::uuid)) l), '[]'::jsonb)` })
      .from(tasks).where(and(eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt), 'id' in key ? eq(tasks.id, key.id) : eq(tasks.ref, key.ref))).limit(1);
    return rows[0] ? z.object({ task: taskSchema, labels: z.array(labelSchema) }).parse(rows[0]) : null;
  },
  listPageByTenant: async (tenantId, page) => {
    const filters = and(
      page.allowedProjectIds === undefined ? undefined : inArray(tasks.projectId, page.allowedProjectIds),
      page.projectId ? eq(tasks.projectId, page.projectId) : undefined,
      page.statusId ? eq(tasks.statusId, page.statusId) : undefined,
      page.labelId ? sql`${tasks.labelIds} @> ${JSON.stringify([page.labelId])}::jsonb` : undefined,
      page.epicId ? eq(tasks.epicId, page.epicId) : undefined,
      page.dueFrom ? dayCandidate(tasks.due, page.dueFrom, 'from') : undefined,
      page.dueTo ? dayCandidate(tasks.due, page.dueTo, 'to') : undefined,
      page.deadlineFrom ? dayCandidate(tasks.deadline, page.deadlineFrom, 'from') : undefined,
      page.deadlineTo ? dayCandidate(tasks.deadline, page.deadlineTo, 'to') : undefined,
      page.hasDue === undefined ? undefined : page.hasDue ? isNotNull(tasks.due) : isNull(tasks.due),
      page.open === undefined ? undefined : page.open ? notInArray(tasks.statusCategory, CLOSED) : inArray(tasks.statusCategory, CLOSED),
    );
    const hasDayFilter = [page.dueFrom, page.dueTo, page.deadlineFrom, page.deadlineTo].some((bound) => bound !== undefined);
    const batchSize = hasDayFilter ? Math.max(page.limit + 1, DAY_FILTER_BATCH) : page.limit + 1;
    const createdAt = sql`date_trunc('milliseconds', ${tasks.createdAt})`;
    const matching: Task[] = [];
    let after = page.after;
    while (matching.length <= page.limit) {
      const rows = await db.select().from(tasks).where(and(
        eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt), filters,
        after === null ? undefined : sql`(${createdAt}, ${tasks.id}) > (${after.createdAt}::timestamptz, ${after.id}::uuid)`,
      )).orderBy(createdAt, asc(tasks.id)).limit(batchSize);
      for (const row of rows) {
        const task = readTaskRow(row);
        if (matchesDays(task.due, page.dueFrom, page.dueTo) && matchesDays(task.deadline, page.deadlineFrom, page.deadlineTo)) {
          matching.push(task);
          if (matching.length > page.limit) break;
        }
      }
      const last = rows.at(-1);
      if (last === undefined || rows.length < batchSize) break;
      after = { createdAt: last.createdAt.toISOString(), id: last.id };
    }
    const items = matching.slice(0, page.limit);
    const last = items.at(-1);
    return { items, next: matching.length > page.limit && last ? { createdAt: last.createdAt, id: last.id } : null };
  },
  quickAddDirectory: async (tenantId) => {
    const result = await db.execute(sql`SELECT
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name, 'key', key, 'isInbox', is_inbox) ORDER BY created_at, id) FROM projects WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND archived_at IS NULL), '[]'::jsonb) AS projects,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'projectId', s.project_id, 'name', s.name) ORDER BY s.rank, s.id) FROM sections s WHERE s.tenant_id = ${tenantId} AND s.deleted_at IS NULL AND s.archived_at IS NULL), '[]'::jsonb) AS sections,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY rank, id) FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL), '[]'::jsonb) AS labels,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'displayName', display_name, 'agentKind', agent_kind, 'hostLabel', host_label) ORDER BY created_at, id) FROM actors WHERE tenant_id = ${tenantId} AND disabled_at IS NULL), '[]'::jsonb) AS actors`);
    return z.object({ rows: z.array(quickAddDirectorySchema) }).parse(result).rows[0] ?? { projects: [], sections: [], labels: [], actors: [] };
  },
});
