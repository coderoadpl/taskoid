import { sql } from 'drizzle-orm';
import { bigint, boolean, check, customType, doublePrecision, foreignKey, index, integer, jsonb, pgTable, unique, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';
import { projects } from './workspace-schema.js';

const rankColumn = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });
export const tasks = pgTable(
  'tasks',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    statusId: uuid('status_id').notNull(),
    statusCategory: text('status_category').notNull(),
    sectionId: uuid('section_id'),
    parentId: uuid('parent_id'),
    ref: text('ref').notNull(),
    description: text('description').notNull().default(sql`''`),
    priority: integer('priority').notNull().default(sql`4`),
    labelIds: jsonb('label_ids').notNull().default(sql`'[]'::jsonb`),
    due: jsonb('due'),
    deadline: jsonb('deadline'),
    start: jsonb('start'),
    durationMinutes: integer('duration_minutes'),
    estimate: doublePrecision('estimate'),
    blocked: boolean('blocked').notNull().default(sql`false`),
    blockedReason: text('blocked_reason'),
    assigneeActorId: uuid('assignee_actor_id'),
    externalRefs: jsonb('external_refs').notNull().default(sql`'[]'::jsonb`),
    rank: rankColumn('rank').notNull(),
    createdByActorId: uuid('created_by_actor_id').notNull(),
    updatedByActorId: uuid('updated_by_actor_id').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    version: integer('version').notNull().default(sql`1`),
    deletionId: uuid('deletion_id'),
    epicId: uuid('epic_id'),
    epicLinkSeq: bigint('epic_link_seq', { mode: 'bigint' }),
    id: uuid('id').primaryKey(),
    tenantId: text('tenant_id')
      .notNull()
      .references(() => tenants.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    createdBy: text('created_by').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({ name: 'tasks_parent_fk', columns: [table.parentId], foreignColumns: [table.id] }),
    index('tasks_parent_idx').on(table.parentId),
    index('tasks_live_epic_idx').on(table.tenantId, table.epicId).where(sql`${table.deletedAt} IS NULL`),
    index('tasks_tenantId_createdAt_id_idx').on(table.tenantId, table.createdAt, table.id),
    foreignKey({ name: 'tasks_project_workspace_fk', columns: [table.tenantId, table.projectId], foreignColumns: [projects.tenantId, projects.id] }),
    unique('tasks_tenant_id_id_key').on(table.tenantId, table.id),
    uniqueIndex('tasks_live_ref_uidx').on(table.tenantId, table.ref).where(sql`${table.deletedAt} IS NULL`),
    uniqueIndex('tasks_live_rank_uidx').on(table.projectId, table.rank).where(sql`${table.deletedAt} IS NULL`),
    check('tasks_fields_check', sql`length(${table.title}) BETWEEN 1 AND 500 AND octet_length(${table.description})<=32768 AND ${table.priority} BETWEEN 1 AND 4 AND jsonb_array_length(${table.labelIds})<=100 AND (${table.durationMinutes} IS NULL OR ${table.durationMinutes} BETWEEN 1 AND 100000) AND ${table.version}>0 AND ${table.rank} ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'`),
    check('tasks_estimate_check', sql`${table.estimate} IS NULL OR (${table.estimate} >= 0 AND ${table.estimate} <= 1000000)`),
  ],
);


export const taskExternalRefs = pgTable('task_external_refs', {
  id: uuid('id').primaryKey().default(sql`taskoid_uuid_v7()`),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  source: text('source').notNull(), externalId: text('external_id').notNull(), taskId: uuid('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
}, (t) => [unique('task_external_refs_tenant_source_id_key').on(t.tenantId, t.source, t.externalId)]);

export const taskQuickAdds = pgTable('task_quick_adds', {
  taskId: uuid('task_id').primaryKey(), tenantId: text('tenant_id').notNull(),
  originalText: text('original_text').notNull(), tokens: jsonb('tokens').notNull(), parserVersion: text('parser_version').notNull(),
  locale: text('locale').notNull(), referenceInstant: timestamp('reference_instant', { withTimezone: true }).notNull(), timezone: text('timezone').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}, (t) => [
  foreignKey({ name: 'task_quick_adds_task_fk', columns: [t.tenantId, t.taskId], foreignColumns: [tasks.tenantId, tasks.id] }).onDelete('cascade'),
  check('task_quick_adds_fields_check', sql`length(${t.originalText}) BETWEEN 1 AND 2000 AND ${t.locale} IN ('pl', 'en') AND jsonb_typeof(${t.tokens}) = 'array' AND length(${t.parserVersion}) BETWEEN 1 AND 20`),
]);
