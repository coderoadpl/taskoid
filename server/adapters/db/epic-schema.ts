import { sql } from 'drizzle-orm';
import { bigint, check, customType, date, index, integer, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';
import { tasks } from './task-schema.js';

const rankColumn = customType<{ data: string }>({ dataType: () => 'text COLLATE "C"' });
export const epics = pgTable('epics', {
  id: uuid('id').primaryKey(), tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }), workspaceId: uuid('workspace_id').notNull(),
  refNumber: integer('ref_number').notNull(), name: text('name').notNull(), description: text('description').notNull().default(''),
  state: text('state').notNull(), ownerActorId: uuid('owner_actor_id'), startOn: date('start_on'), targetOn: date('target_on'), color: text('color').notNull(),
  rank: rankColumn('rank').notNull(), startedAt: timestamp('started_at', { withTimezone: true }), completedAt: timestamp('completed_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }), createdByActorId: uuid('created_by_actor_id').notNull(), updatedByActorId: uuid('updated_by_actor_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }), deletionId: uuid('deletion_id'), version: integer('version').notNull().default(1),
}, (t) => [
  unique('epics_tenant_id_id_key').on(t.tenantId, t.id),
  uniqueIndex('epics_live_ref_uidx').on(t.tenantId, t.refNumber).where(sql`${t.deletedAt} IS NULL`),
  uniqueIndex('epics_live_rank_uidx').on(t.tenantId, t.rank).where(sql`${t.deletedAt} IS NULL`),
  index('epics_trash_idx').on(t.tenantId, t.deletedAt, t.id).where(sql`${t.deletedAt} IS NOT NULL`),
  check('epics_dates_check', sql`${t.startOn} IS NULL OR ${t.targetOn} IS NULL OR ${t.targetOn} >= ${t.startOn}`),
  check('epics_deletion_check', sql`${t.deletionId} IS NULL OR ${t.deletedAt} IS NOT NULL`),
]);

export const epicDetachments = pgTable('epic_detachments', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  epicId: uuid('epic_id').notNull().references(() => epics.id, { onDelete: 'cascade' }),
  groupId: uuid('group_id').notNull(), taskId: uuid('task_id').notNull().references(() => tasks.id, { onDelete: 'cascade' }),
  linkSeq: bigint('link_seq', { mode: 'bigint' }).notNull(),
}, (t) => [primaryKey({ columns: [t.groupId, t.taskId] }), index('epic_detachments_epic_idx').on(t.tenantId, t.epicId, t.groupId)]);
