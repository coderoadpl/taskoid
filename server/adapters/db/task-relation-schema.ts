import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';
import { tasks } from './task-schema.js';

export const taskRelations = pgTable('task_relations', {
  id: uuid('id').primaryKey(), tenantId: text('tenant_id').notNull(), workspaceId: uuid('workspace_id').notNull(), kind: text('kind').notNull(),
  fromTaskId: uuid('from_task_id').notNull(), toTaskId: uuid('to_task_id').notNull(),
  createdByActorId: uuid('created_by_actor_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}, (t) => [
  check('task_relations_kind_check', sql`${t.kind} IN ('blocks', 'relates_to', 'duplicate_of')`),
  check('task_relations_endpoints_check', sql`${t.fromTaskId} <> ${t.toTaskId} AND (${t.kind} <> 'relates_to' OR ${t.fromTaskId} < ${t.toTaskId})`),
  unique('task_relations_workspace_edge_key').on(t.workspaceId, t.kind, t.fromTaskId, t.toTaskId),
  foreignKey({ name: 'task_relations_workspace_fk', columns: [t.tenantId, t.workspaceId], foreignColumns: [tenants.id, tenants.publicId] }).onDelete('cascade'),
  foreignKey({ name: 'task_relations_from_task_fk', columns: [t.tenantId, t.fromTaskId], foreignColumns: [tasks.tenantId, tasks.id] }).onDelete('cascade'),
  foreignKey({ name: 'task_relations_to_task_fk', columns: [t.tenantId, t.toTaskId], foreignColumns: [tasks.tenantId, tasks.id] }).onDelete('cascade'),
  index('task_relations_from_idx').on(t.tenantId, t.fromTaskId),
  index('task_relations_to_idx').on(t.tenantId, t.toTaskId),
]);
