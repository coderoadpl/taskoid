import { sql } from 'drizzle-orm';
import { check, customType, unique, uniqueIndex, pgTable, uuid, text, timestamp, integer } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';
const rankColumn = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });
export const labels = pgTable('labels', {
 id: uuid('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), workspaceId: uuid('workspace_id').notNull(),
 name: text('name').notNull(), color: text('color').notNull(), rank: rankColumn('rank').notNull(),
 createdAt: timestamp('created_at', { withTimezone: true }).notNull(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(), deletedAt: timestamp('deleted_at', { withTimezone: true }), version: integer('version').notNull().default(1),
}, (t) => [
  unique('labels_tenant_id_id_key').on(t.tenantId, t.id),
  uniqueIndex('labels_live_name_uidx').on(t.tenantId, sql`lower(${t.name})`).where(sql`${t.deletedAt} IS NULL`),
  uniqueIndex('labels_live_rank_uidx').on(t.tenantId, t.rank).where(sql`${t.deletedAt} IS NULL`),
  check('labels_name_check', sql`length(${t.name}) BETWEEN 1 AND 60`),
  check('labels_rank_check', sql`${t.rank} ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'`),
]);
