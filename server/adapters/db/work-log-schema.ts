import { sql } from 'drizzle-orm';
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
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
  actorId: uuid('actor_id'), tokenId: text('token_id'), installationId: uuid('installation_id'), provider: text('provider'),
  rootSessionId: text('root_session_id'), forkedFromThreadId: text('forked_from_thread_id'), agentId: text('agent_id'), agentType: text('agent_type'),
  parentWorkLogId: uuid('parent_work_log_id'), threadUrl: text('thread_url'),
  cwd: text('cwd'), repoRoot: text('repo_root'), repositoryUrl: text('repository_url'), gitBranch: text('git_branch'), commitSha: text('commit_sha'), worktreePath: text('worktree_path'),
  resume: jsonb('resume').$type<{ executable: string; args: string[] }>(), modelRequested: text('model_requested'), modelServed: text('model_served'),
  title: text('title'), summary: text('summary'), artifacts: jsonb('artifacts').$type<{ kind: string; value: string }[]>().notNull().default([]),
  evidenceLevel: text('evidence_level', { enum: ['client-reported', 'connector-observed'] }).notNull().default('client-reported'),
  endedAt: timestamp('ended_at', { withTimezone: true }), localSequence: bigint('local_sequence', { mode: 'number' }).notNull().default(0),
  version: integer('version').notNull().default(1), sensitiveTainted: boolean('sensitive_tainted').notNull().default(false),
}, (t) => [
  unique('work_logs_tenant_id_id_key').on(t.tenantId, t.id),
  foreignKey({ name: 'work_logs_project_fk', columns: [t.tenantId, t.projectId], foreignColumns: [projects.tenantId, projects.id] }).onDelete('cascade'),
  foreignKey({ name: 'work_logs_parent_fk', columns: [t.tenantId, t.parentWorkLogId], foreignColumns: [t.tenantId, t.id] }).onDelete('set null'),
  index('work_logs_tenant_started_at_idx').on(t.tenantId, t.startedAt),
  index('work_logs_tenant_last_activity_id_idx').on(t.tenantId, t.lastActivityAt.desc(), t.id.desc()),
  index('work_logs_tenant_project_idx').on(t.tenantId, t.projectId),
  index('work_logs_tenant_parent_idx').on(t.tenantId, t.parentWorkLogId).where(sql`${t.parentWorkLogId} IS NOT NULL`),
  uniqueIndex('work_logs_session_identity_uidx').on(t.tenantId, sql`coalesce(${t.installationId}::text, '')`, t.agentKind, sql`coalesce(${t.nativeThreadId}, ${t.nativeSessionId})`, sql`coalesce(${t.agentId}, '')`),
  check('work_logs_kind_check', sql`${t.agentKind} IN ('claude-code', 'codex', 't3-code', 'antigravity', 'other')`),
  check('work_logs_state_check', sql`${t.state} IN ('active', 'idle', 'waiting', 'interrupted', 'failed', 'ended')`),
  check('work_logs_evidence_level_check', sql`${t.evidenceLevel} IN ('client-reported', 'connector-observed')`),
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

export const workLogEvents = pgTable('work_log_events', {
  id: uuid('id').primaryKey(), tenantId: text('tenant_id').notNull(), workLogId: uuid('work_log_id').notNull(),
  eventName: text('event_name').notNull(), sourceEventId: text('source_event_id').notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(), receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
  data: jsonb('data').$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [
  foreignKey({ name: 'work_log_events_log_fk', columns: [t.tenantId, t.workLogId], foreignColumns: [workLogs.tenantId, workLogs.id] }).onDelete('cascade'),
  unique('work_log_events_source_key').on(t.tenantId, t.workLogId, t.sourceEventId),
  index('work_log_events_log_occurred_idx').on(t.tenantId, t.workLogId, t.occurredAt),
]);

export const t3HostMappings = pgTable('t3_host_mappings', {
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  host: text('host').notNull(), environmentId: text('environment_id').notNull(),
  version: integer('version').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (t) => [
  primaryKey({ name: 't3_host_mappings_pkey', columns: [t.tenantId, t.host] }),
  check('t3_host_mappings_host_check', sql`length(${t.host}) BETWEEN 1 AND 512 AND ${t.host} !~ '[[:cntrl:][:space:]]' AND left(${t.host}, 1) <> '-'`),
  check('t3_host_mappings_environment_check', sql`length(${t.environmentId}) BETWEEN 1 AND 512 AND ${t.environmentId} !~ '[[:cntrl:][:space:]/]' AND ${t.environmentId} NOT IN ('.', '..')`),
  check('t3_host_mappings_version_check', sql`${t.version} >= 1`),
]);
