import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { tenants } from './app-schema.js';
import { user } from './auth-schema.js';
import { actors } from './workspace-schema.js';

export const oauthClients = pgTable('oauth_clients', {
  id: uuid('id').primaryKey(),
  clientId: text('client_id').notNull(),
  name: text('name').notNull(),
  redirectUris: text('redirect_uris').array().notNull(),
  scopes: text('scopes').array().notNull(),
  resources: text('resources').array().notNull(),
  deviceGrant: boolean('device_grant').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('oauth_clients_client_id_uidx').on(t.clientId),
  check('oauth_clients_client_id_check', sql`${t.clientId} ~ '^[a-z0-9][a-z0-9._-]{2,63}$'`),
  check('oauth_clients_name_check', sql`length(${t.name}) BETWEEN 1 AND 120`),
  check('oauth_clients_redirect_uris_check', sql`cardinality(${t.redirectUris}) > 0`),
  check('oauth_clients_scopes_check', sql`cardinality(${t.scopes}) > 0`),
  check('oauth_clients_resources_check', sql`cardinality(${t.resources}) > 0 AND ${t.resources} <@ ARRAY['api', 'mcp']::text[]`),
]);

export const oauthGrants = pgTable('oauth_grants', {
  id: uuid('id').primaryKey(),
  clientId: uuid('client_id').notNull().references(() => oauthClients.id, { onDelete: 'cascade' }),
  tenantId: text('tenant_id').notNull().references(() => tenants.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull().references(() => user.id, { onDelete: 'cascade' }),
  actorId: uuid('actor_id').notNull().references(() => actors.id, { onDelete: 'cascade' }),
  scopes: text('scopes').array().notNull(),
  resource: text('resource').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
}, (t) => [
  index('oauth_grants_tenant_user_idx').on(t.tenantId, t.userId, t.createdAt),
  check('oauth_grants_scopes_check', sql`cardinality(${t.scopes}) > 0`),
  check('oauth_grants_resource_check', sql`${t.resource} IN ('api', 'mcp')`),
]);

const secretColumns = {
  id: uuid('id').primaryKey(),
  grantId: uuid('grant_id').notNull().references(() => oauthGrants.id, { onDelete: 'cascade' }),
  selector: text('selector').notNull(),
  secretDigest: text('secret_digest').notNull(),
  pepperVersion: integer('pepper_version').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
};

export const oauthAuthorizationCodes = pgTable('oauth_authorization_codes', {
  ...secretColumns,
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('oauth_authorization_codes_selector_uidx').on(t.selector),
  index('oauth_authorization_codes_grant_idx').on(t.grantId),
  check('oauth_authorization_codes_selector_check', sql`${t.selector} ~ '^[0-9a-f]{24}$'`),
  check('oauth_authorization_codes_digest_check', sql`${t.secretDigest} ~ '^[0-9a-f]{64}$'`),
  check('oauth_authorization_codes_pepper_version_check', sql`${t.pepperVersion} > 0`),
  check('oauth_authorization_codes_challenge_check', sql`${t.codeChallenge} ~ '^[A-Za-z0-9_-]{43}$'`),
  check('oauth_authorization_codes_lifetime_check', sql`${t.expiresAt} > ${t.createdAt}`),
]);

export const oauthRefreshTokens = pgTable('oauth_refresh_tokens', {
  ...secretColumns,
  scopes: text('scopes').array().notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  rotatedFromId: uuid('rotated_from_id'),
}, (t) => [
  uniqueIndex('oauth_refresh_tokens_selector_uidx').on(t.selector),
  uniqueIndex('oauth_refresh_tokens_live_successor_uidx').on(t.rotatedFromId).where(sql`${t.usedAt} IS NULL`),
  index('oauth_refresh_tokens_grant_idx').on(t.grantId),
  check('oauth_refresh_tokens_selector_check', sql`${t.selector} ~ '^[0-9a-f]{24}$'`),
  check('oauth_refresh_tokens_digest_check', sql`${t.secretDigest} ~ '^[0-9a-f]{64}$'`),
  check('oauth_refresh_tokens_pepper_version_check', sql`${t.pepperVersion} > 0`),
  check('oauth_refresh_tokens_scopes_check', sql`cardinality(${t.scopes}) > 0`),
  check('oauth_refresh_tokens_lifetime_check', sql`${t.expiresAt} > ${t.createdAt}`),
]);

export const oauthAccessTokens = pgTable('oauth_access_tokens', {
  ...secretColumns,
  scopes: text('scopes').array().notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  firstUsedAt: timestamp('first_used_at', { withTimezone: true }),
  rotatedFromId: uuid('rotated_from_id'),
}, (t) => [
  uniqueIndex('oauth_access_tokens_selector_uidx').on(t.selector),
  uniqueIndex('oauth_access_tokens_live_successor_uidx').on(t.rotatedFromId).where(sql`${t.revokedAt} IS NULL`),
  index('oauth_access_tokens_grant_idx').on(t.grantId),
  check('oauth_access_tokens_selector_check', sql`${t.selector} ~ '^[0-9a-f]{24}$'`),
  check('oauth_access_tokens_digest_check', sql`${t.secretDigest} ~ '^[0-9a-f]{64}$'`),
  check('oauth_access_tokens_pepper_version_check', sql`${t.pepperVersion} > 0`),
  check('oauth_access_tokens_scopes_check', sql`cardinality(${t.scopes}) > 0`),
  check('oauth_access_tokens_lifetime_check', sql`${t.expiresAt} > ${t.createdAt}`),
]);

export const oauthDeviceCodes = pgTable('oauth_device_codes', {
  id: uuid('id').primaryKey(),
  clientId: uuid('client_id').notNull().references(() => oauthClients.id, { onDelete: 'cascade' }),
  selector: text('selector').notNull(),
  secretDigest: text('secret_digest').notNull(),
  pepperVersion: integer('pepper_version').notNull(),
  userCodeDigest: text('user_code_digest').notNull(),
  scopes: text('scopes').array().notNull(),
  resource: text('resource').notNull(),
  intervalSeconds: integer('interval_seconds').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
  grantId: uuid('grant_id').references(() => oauthGrants.id, { onDelete: 'cascade' }),
  deniedAt: timestamp('denied_at', { withTimezone: true }),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
}, (t) => [
  uniqueIndex('oauth_device_codes_selector_uidx').on(t.selector),
  uniqueIndex('oauth_device_codes_user_code_uidx').on(t.userCodeDigest),
  index('oauth_device_codes_expires_idx').on(t.expiresAt),
  check('oauth_device_codes_selector_check', sql`${t.selector} ~ '^[0-9a-f]{24}$'`),
  check('oauth_device_codes_digest_check', sql`${t.secretDigest} ~ '^[0-9a-f]{64}$'`),
  check('oauth_device_codes_user_code_digest_check', sql`${t.userCodeDigest} ~ '^[0-9a-f]{64}$'`),
  check('oauth_device_codes_pepper_version_check', sql`${t.pepperVersion} > 0`),
  check('oauth_device_codes_scopes_check', sql`cardinality(${t.scopes}) > 0`),
  check('oauth_device_codes_resource_check', sql`${t.resource} IN ('api', 'mcp')`),
  check('oauth_device_codes_interval_check', sql`${t.intervalSeconds} BETWEEN 1 AND 300`),
  check('oauth_device_codes_lifetime_check', sql`${t.expiresAt} > ${t.createdAt}`),
  check('oauth_device_codes_outcome_check', sql`${t.grantId} IS NULL OR ${t.deniedAt} IS NULL`),
]);
