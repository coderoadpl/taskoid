import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';
import { user } from './auth-schema.js';
import { actors } from './workspace-schema.js';

export const apiTokens = pgTable('api_tokens', {
  id: uuid('id').primaryKey(),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').notNull().references(() => actors.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  kind: text('kind', { enum: ['personal', 'agent'] }).notNull(),
  env: text('env', { enum: ['live', 'test', 'self'] }).notNull(),
  selector: text('selector').notNull(),
  secretDigest: text('secret_digest').notNull(),
  pepperVersion: integer('pepper_version').notNull(),
  scopes: text('scopes').array().notNull(),
  projectAccess: jsonb('project_access').$type<unknown>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
  rotatedFromId: uuid('rotated_from_id'),
}, (t) => [
  uniqueIndex('api_tokens_selector_uidx').on(t.selector),
  uniqueIndex('api_tokens_rotated_from_uidx').on(t.rotatedFromId),
  index('api_tokens_tenant_user_idx').on(t.tenantId, t.userId, t.createdAt),
  foreignKey({ name: 'api_tokens_rotated_from_fk', columns: [t.rotatedFromId], foreignColumns: [t.id] }).onDelete('set null'),
  check('api_tokens_kind_check', sql`${t.kind} IN ('personal', 'agent')`),
  check('api_tokens_env_check', sql`${t.env} IN ('live', 'test', 'self')`),
  check('api_tokens_selector_check', sql`${t.selector} ~ '^[0-9a-f]{24}$'`),
  check('api_tokens_digest_check', sql`${t.secretDigest} ~ '^[0-9a-f]{64}$'`),
  check('api_tokens_pepper_version_check', sql`${t.pepperVersion} > 0`),
  check('api_tokens_scopes_check', sql`cardinality(${t.scopes}) > 0`),
  check('api_tokens_name_check', sql`length(${t.name}) BETWEEN 1 AND 120`),
  check('api_tokens_lifetime_check', sql`${t.expiresAt} > ${t.createdAt}`),
]);
