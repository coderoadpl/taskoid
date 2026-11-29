import { sql } from 'drizzle-orm';
import { check, customType, foreignKey, integer, pgTable, text, timestamp, uniqueIndex, uuid, boolean } from 'drizzle-orm/pg-core';
import { projects } from './workspace-schema.js';

const rankColumn = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });
const timestamps = {
  archivedAt: timestamp('archived_at', { withTimezone: true }), deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(), version: integer('version').notNull().default(1),
};
export const statuses = pgTable('statuses', {
  id: uuid('id').primaryKey(), tenantId: text('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  name: text('name').notNull(), rank: rankColumn('rank').notNull(),
  category: text('category', { enum: ['backlog', 'unstarted', 'started', 'completed', 'cancelled'] }).notNull(), color: text('color').notNull().default('gray'), isDefault: boolean('is_default').notNull().default(false),
  wipLimit: integer('wip_limit'),
  ...timestamps,
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  uniqueIndex('statuses_project_rank_uidx').on(t.projectId, t.rank).where(sql`${t.deletedAt} IS NULL`),
  check('statuses_rank_check', sql`${t.rank} ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'`),
  check('statuses_name_check', sql`length(${t.name}) BETWEEN 1 AND 40`),
  check('statuses_category_check', sql`${t.category} IN ('backlog','unstarted','started','completed','cancelled')`),
  check('statuses_wip_limit_check', sql`${t.wipLimit} IS NULL OR ${t.wipLimit} BETWEEN 1 AND 999`),
]);
export const sections = pgTable('sections', {
  id: uuid('id').primaryKey(), tenantId: text('tenant_id').notNull(), projectId: uuid('project_id').notNull(),
  name: text('name').notNull(), rank: rankColumn('rank').notNull(), ...timestamps,
}, (t) => [
  foreignKey({ columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  uniqueIndex('sections_project_rank_uidx').on(t.projectId, t.rank).where(sql`${t.deletedAt} IS NULL`),
  check('sections_rank_check', sql`${t.rank} ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'`),
  check('sections_name_check', sql`length(${t.name}) BETWEEN 1 AND 120`),
]);
