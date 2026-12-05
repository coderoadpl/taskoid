import { sql } from 'drizzle-orm';
import { ACTOR_AGENT_KINDS } from '@taskoid/domain';
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';

export const actors = pgTable('actors', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  kind: text('kind', { enum: ['human', 'agent'] }).notNull(),
  displayName: text('display_name').notNull(), userId: text('user_id'),
  agentKind: text('agent_kind', { enum: ACTOR_AGENT_KINDS }),
  hostLabel: text('host_label'), color: text('color').notNull().default('gray'),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('actors_human_uidx').on(t.tenantId, t.userId).where(sql`${t.kind} = 'human'`),
  uniqueIndex('actors_agent_host_uidx').on(t.tenantId, t.agentKind, t.hostLabel).where(sql`${t.kind} = 'agent'`),
  check('actors_kind_check', sql`(${t.kind} = 'human' AND ${t.userId} IS NOT NULL AND ${t.agentKind} IS NULL AND ${t.hostLabel} IS NULL) OR (${t.kind} = 'agent' AND ${t.userId} IS NULL AND ${t.agentKind} IN ('claude-code','codex','t3-code','antigravity','other') AND ${t.agentKind} IS NOT NULL AND ${t.hostLabel} IS NOT NULL)`),
]);

export const projects = pgTable('projects', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  parentId: uuid('parent_id'), key: text('key').notNull(), name: text('name').notNull(),
  description: text('description').notNull().default(''), color: text('color').notNull().default('gray'), icon: text('icon'),
  sensitivity: text('sensitivity', { enum: ['normal', 'sensitive'] }).notNull().default('normal'),
  isInbox: boolean('is_inbox').notNull().default(false),
  estimateScheme: text('estimate_scheme', { enum: ['count', 'points', 'minutes'] }).notNull().default('count'),
  nextRefNumber: integer('next_ref_number').notNull().default(1),
  archivedAt: timestamp('archived_at', { withTimezone: true }), deletedAt: timestamp('deleted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(), version: integer('version').notNull().default(1),
}, (t) => [
  uniqueIndex('projects_tenant_id_uidx').on(t.tenantId, t.id),
  uniqueIndex('projects_tenant_key_uidx').on(t.tenantId, t.key).where(sql`${t.deletedAt} IS NULL`),
  uniqueIndex('projects_live_inbox_uidx').on(t.tenantId).where(sql`${t.isInbox} AND ${t.deletedAt} IS NULL`),
  index('projects_tenant_idx').on(t.tenantId),
  check('projects_key_check', sql`${t.key} ~ '^[A-Z]{2,6}$'`),
  check('projects_inbox_check', sql`NOT ${t.isInbox} OR (${t.key} = 'INB' AND ${t.parentId} IS NULL AND ${t.archivedAt} IS NULL AND ${t.deletedAt} IS NULL)`),
  check('projects_sensitivity_check', sql`${t.sensitivity} IN ('normal','sensitive')`),
  check('projects_estimate_check', sql`${t.estimateScheme} IN ('count','points','minutes')`),
  check('projects_bounds_check', sql`length(${t.name}) BETWEEN 1 AND 120 AND octet_length(${t.description}) <= 32768 AND ${t.nextRefNumber} > 0 AND ${t.version} > 0`),
]);
