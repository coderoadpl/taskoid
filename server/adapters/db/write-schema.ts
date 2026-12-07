import { sql } from 'drizzle-orm';
import { bigint, check, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';

export const auditCounters = pgTable('audit_counters', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  seq: bigint('seq', { mode: 'bigint' }).notNull(),
}, (t) => [uniqueIndex('audit_counters_tenant_uidx').on(t.tenantId)]);

export const auditEvents = pgTable('audit_events', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  seq: bigint('seq', { mode: 'bigint' }).notNull(),
  at: timestamp('at', { withTimezone: true }).notNull(),
  actorUserId: text('actor_user_id').notNull(), actorId: uuid('actor_id'), tokenId: uuid('token_id'),
  sessionId: text('session_id'), host: text('host'), source: text('source').notNull(),
  requestId: text('request_id').notNull(), idempotencyKey: text('idempotency_key'), planId: uuid('plan_id'),
  entityType: text('entity_type').notNull(), entityId: text('entity_id').notNull(),
  action: text('action').notNull(), changes: jsonb('changes').notNull(), revertedEventId: uuid('reverted_event_id'), causeEventId: uuid('cause_event_id'),
}, (t) => [
  uniqueIndex('audit_events_tenant_seq_uidx').on(t.tenantId, t.seq),
  index('audit_events_entity_idx').on(t.tenantId, t.entityId, t.seq),
  index('audit_events_tenant_at_id_idx').on(t.tenantId, t.at.desc(), t.id.desc()),
  check('audit_events_source_check', sql`${t.source} IN ('web','macos','ios','cli','mcp','api','hook','import','system')`),
]);

export const idempotencyRecords = pgTable('idempotency_records', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  principal: text('principal').notNull(), key: text('key').notNull(), requestHash: text('request_hash').notNull(),
  state: text('state').notNull(), responseStatus: text('response_status'),
  responseHeaders: jsonb('response_headers'), responseBody: text('response_body'),
  resultingIds: jsonb('resulting_ids').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}, (t) => [
  uniqueIndex('idempotency_records_scope_uidx').on(t.tenantId, t.principal, t.key),
  index('idempotency_records_created_idx').on(t.createdAt),
  check('idempotency_records_state_check', sql`${t.state} IN ('in_progress','completed')`),
]);
