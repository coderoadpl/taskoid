import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { tasks } from './task-schema.js';

export const comments = pgTable('comments', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull(),
  taskId: uuid('task_id').notNull(),
  kind: text('kind').notNull(),
  body: text('body').notNull(),
  authorActorId: uuid('author_actor_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  editedAt: timestamp('edited_at', { withTimezone: true, precision: 3 }),
  deletedAt: timestamp('deleted_at', { withTimezone: true, precision: 3 }),
  version: integer('version').notNull().default(1),
}, (t) => [
  foreignKey({ name: 'comments_task_fk', columns: [t.tenantId, t.taskId], foreignColumns: [tasks.tenantId, tasks.id] }).onDelete('cascade'),
  index('comments_task_fk_idx').on(t.tenantId, t.taskId),
  index('comments_live_task_page_idx').on(t.tenantId, t.taskId, t.createdAt, t.id).where(sql`${t.deletedAt} IS NULL`),
  index('comments_deleted_page_idx').on(t.deletedAt, t.tenantId, t.id).where(sql`${t.deletedAt} IS NOT NULL`),
  check('comments_fields_check', sql`length(${t.body}) BETWEEN 1 AND 15000 AND ${t.kind} IN ('note', 'question', 'answer', 'system') AND ${t.version} > 0`),
]);
