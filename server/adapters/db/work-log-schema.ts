import { sql } from 'drizzle-orm';
import { check, foreignKey, index, pgTable, primaryKey, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';
import { tasks } from './task-schema.js';
import { projects } from './workspace-schema.js';

export const workLogs = pgTable('work_logs', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  projectId: uuid('project_id'),
  agentKind: text('agent_kind', { enum: ['claude-code', 'codex', 't3-code', 'antigravity', 'other'] }).notNull(),
  state: text('state', { enum: ['active', 'idle', 'waiting', 'interrupted', 'failed', 'ended'] }).notNull(),
  nativeSessionId: text('native_session_id').notNull(), nativeThreadId: text('native_thread_id'),
  t3EnvironmentId: text('t3_environment_id'), t3ThreadId: text('t3_thread_id'), host: text('host').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(), lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull(),
}, (t) => [
  unique('work_logs_tenant_id_id_key').on(t.tenantId, t.id),
  foreignKey({ name: 'work_logs_project_fk', columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  index('work_logs_tenant_started_at_idx').on(t.tenantId, t.startedAt),
  index('work_logs_tenant_last_activity_at_idx').on(t.tenantId, t.lastActivityAt),
  index('work_logs_tenant_project_idx').on(t.tenantId, t.projectId),
  check('work_logs_kind_check', sql`${t.agentKind} IN ('claude-code', 'codex', 't3-code', 'antigravity', 'other')`),
  check('work_logs_state_check', sql`${t.state} IN ('active', 'idle', 'waiting', 'interrupted', 'failed', 'ended')`),
  check('work_logs_identity_check', sql`length(${t.host}) BETWEEN 1 AND 512 AND length(${t.nativeSessionId}) BETWEEN 1 AND 512 AND (${t.nativeThreadId} IS NULL OR length(${t.nativeThreadId}) BETWEEN 1 AND 512) AND (${t.t3EnvironmentId} IS NULL OR length(${t.t3EnvironmentId}) BETWEEN 1 AND 512) AND (${t.t3ThreadId} IS NULL OR length(${t.t3ThreadId}) BETWEEN 1 AND 512)`),
]);

export const workLogTasks = pgTable('worklog_tasks', {
  tenantId: text('tenant_id').notNull(), workLogId: uuid('work_log_id').notNull(), taskId: uuid('task_id').notNull(),
  relation: text('relation', { enum: ['primary', 'supporting', 'review'] }).notNull().default('primary'),
}, (t) => [
  primaryKey({ columns: [t.workLogId, t.taskId] }),
  foreignKey({ name: 'worklog_tasks_log_fk', columns: [t.tenantId, t.workLogId], foreignColumns: [workLogs.tenantId, workLogs.id] }).onDelete('cascade'),
  foreignKey({ name: 'worklog_tasks_task_fk', columns: [t.tenantId, t.taskId], foreignColumns: [tasks.tenantId, tasks.id] }).onDelete('cascade'),
  index('worklog_tasks_task_idx').on(t.tenantId, t.taskId),
  check('worklog_tasks_relation_check', sql`${t.relation} IN ('primary', 'supporting', 'review')`),
]);
