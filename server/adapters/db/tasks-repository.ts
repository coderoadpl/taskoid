import { z } from 'zod';
import { addDays, labelSchema, quickAddDirectorySchema, taskSchema, timezoneSchema, zonedEpochMs } from '@taskoid/domain';
import { labelRecord } from './label-storage.js';
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { TaskRepository } from '#core/index.js';
import type { Db } from './client.js';
import { tasks } from './schema.js';
import { readTaskRow, taskRecord } from './task-storage.js';
import { readTaskRelations } from './task-relation-storage.js';

const CLOSED = ['completed', 'cancelled'];
// Rows written before date specs refused ISO year 0000 still hold it; PostgreSQL only reads that year as 1 BC.
const yearZeroAsBc = (text: SQL) => sql`regexp_replace(${text}, '^0000(-.*)$', ${'0001\\1 BC'})`;
const pad = (value: number, width = 2) => String(value).padStart(width, '0');
const timestampLiteral = (epochMs: number) => {
  const at = new Date(epochMs);
  const year = at.getUTCFullYear();
  const clock = `${pad(at.getUTCMonth() + 1)}-${pad(at.getUTCDate())} ${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}:${pad(at.getUTCSeconds())}.${pad(at.getUTCMilliseconds(), 3)}+00`;
  return year > 0 ? `${pad(year, 4)}-${clock}` : `${pad(1 - year, 4)}-${clock} BC`;
};
// An instant is compared with the day's first instant under the runtime's zone rules, which the read path reports;
// PostgreSQL's tzdata can read the same zone id differently (legacy aliases, SystemV zones).
const dayCondition = (column: AnyColumn, zones: ReadonlyMap<string, string>, day: string, bound: 'from' | 'to') => {
  const [year = 1, month = 1, date = 1] = day.split('-').map(Number);
  const edgeDay = bound === 'from' ? { year, month, day: date } : addDays({ year, month, day: date }, 1);
  const [instantOp, dayOp] = bound === 'from' ? [sql`>=`, sql`>=`] : [sql`<`, sql`<=`];
  const at = sql`${yearZeroAsBc(sql`${column}->>'at'`)}::timestamptz`;
  const byZone = [...zones].map(([stored, canonical]) =>
    sql`WHEN ${column}->>'tz' = ${stored} THEN ${at} ${instantOp} ${timestampLiteral(zonedEpochMs({ date: edgeDay, hour: 0, minute: 0 }, canonical))}::timestamptz`);
  return sql`(CASE WHEN ${column}->>'kind' = 'date' THEN ${yearZeroAsBc(sql`${column}->>'date'`)}::date ${dayOp} ${day}::date
    ${sql.join(byZone, sql` `)} ELSE (${at} AT TIME ZONE (${column}->>'tz'))::date ${dayOp} ${day}::date END)`;
};
const storedZones = async (db: Db, tenantId: string): Promise<ReadonlyMap<string, string>> => {
  const result = await db.execute(sql`SELECT DISTINCT spec->>'tz' AS tz FROM tasks, LATERAL (VALUES (tasks.due), (tasks.deadline)) AS v(spec)
    WHERE tasks.tenant_id = ${tenantId} AND tasks.deleted_at IS NULL AND spec->>'kind' = 'instant'`);
  const zones = z.object({ rows: z.array(z.object({ tz: z.string() })) }).parse(result).rows;
  return new Map(zones.flatMap(({ tz }) => {
    const canonical = timezoneSchema.safeParse(tz);
    return canonical.success ? [[tz, canonical.data] as const] : [];
  }));
};

export const createTaskRepository = (db: Db): TaskRepository => ({
  relations: readTaskRelations(db),
  find: async (tenantId, key) => {
    const rows = await db.select({ task: taskRecord, labels: sql`COALESCE((SELECT jsonb_agg(label) FROM (SELECT ${labelRecord} AS label FROM labels WHERE tenant_id = ${tenantId} AND deleted_at IS NULL AND id IN (SELECT jsonb_array_elements_text(tasks.label_ids)::uuid)) l), '[]'::jsonb)` })
      .from(tasks).where(and(eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt), 'id' in key ? eq(tasks.id, key.id) : eq(tasks.ref, key.ref))).limit(1);
    return rows[0] ? z.object({ task: taskSchema, labels: z.array(labelSchema) }).parse(rows[0]) : null;
  },
  listPageByTenant: async (tenantId, page) => {
    const filtersDays = [page.dueFrom, page.dueTo, page.deadlineFrom, page.deadlineTo].some((bound) => bound !== undefined);
    const zones = filtersDays ? await storedZones(db, tenantId) : new Map<string, string>();
    const rows = await db.select().from(tasks).where(and(
      eq(tasks.tenantId, tenantId), isNull(tasks.deletedAt),
      page.allowedProjectIds === undefined ? undefined : inArray(tasks.projectId, page.allowedProjectIds),
      page.projectId ? eq(tasks.projectId, page.projectId) : undefined,
      page.statusId ? eq(tasks.statusId, page.statusId) : undefined,
      page.labelId ? sql`${tasks.labelIds} @> ${JSON.stringify([page.labelId])}::jsonb` : undefined,
      page.epicId ? eq(tasks.epicId, page.epicId) : undefined,
      page.dueFrom ? dayCondition(tasks.due, zones, page.dueFrom, 'from') : undefined,
      page.dueTo ? dayCondition(tasks.due, zones, page.dueTo, 'to') : undefined,
      page.deadlineFrom ? dayCondition(tasks.deadline, zones, page.deadlineFrom, 'from') : undefined,
      page.deadlineTo ? dayCondition(tasks.deadline, zones, page.deadlineTo, 'to') : undefined,
      page.hasDue === undefined ? undefined : page.hasDue ? isNotNull(tasks.due) : isNull(tasks.due),
      page.open === undefined ? undefined : page.open ? notInArray(tasks.statusCategory, CLOSED) : inArray(tasks.statusCategory, CLOSED),
      page.after === null ? undefined : sql`(date_trunc('milliseconds', ${tasks.createdAt}), ${tasks.id}) > (${page.after.createdAt}::timestamptz, ${page.after.id}::uuid)`,
    )).orderBy(sql`date_trunc('milliseconds', ${tasks.createdAt})`, asc(tasks.id)).limit(page.limit + 1);
    const items = rows.slice(0, page.limit).map(readTaskRow);
    const last = items.at(-1);
    return { items, next: rows.length > page.limit && last ? { createdAt: last.createdAt, id: last.id } : null };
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
