import { and, desc, eq, gt, isNull, max, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import { actorSchema, oauthScopeSchema } from '@taskoid/domain';
import {
  OAUTH_RESOURCES, type NewOAuthSecret, type OAuthClient, type OAuthDeviceRecord, type OAuthGrantRecord, type OAuthGrantView, type OAuthRepository,
  type OAuthSuccessorPair,
} from '#core/oauth-port.js';
import type { Db } from './client.js';
import {
  actors, oauthAccessTokens, oauthAuthorizationCodes, oauthClients, oauthDeviceCodes, oauthGrants, oauthRefreshTokens, user,
} from './schema.js';

const scopesSchema = z.array(oauthScopeSchema).min(1);
const MAX_POLL_INTERVAL_SECONDS = 300;
const SLOW_DOWN_STEP_SECONDS = 5;
const resourceSchema = z.enum(OAUTH_RESOURCES);

const toGrant = (row: typeof oauthGrants.$inferSelect): OAuthGrantRecord => ({
  id: row.id,
  clientId: row.clientId,
  tenantId: row.tenantId,
  userId: row.userId,
  actorId: row.actorId,
  scopes: scopesSchema.parse(row.scopes),
  resource: resourceSchema.parse(row.resource),
  createdAt: row.createdAt,
  revokedAt: row.revokedAt,
});

const grantViews = (db: Db, tenantId: string, userId: string, grantId?: string): Promise<OAuthGrantView[]> => {
  const lastIssued = db.select({ grantId: oauthAccessTokens.grantId, at: max(oauthAccessTokens.createdAt).as('last_issued_at') })
    .from(oauthAccessTokens).groupBy(oauthAccessTokens.grantId).as('last_issued');
  return db.select({ grant: oauthGrants, clientId: oauthClients.clientId, clientName: oauthClients.name, lastUsedAt: lastIssued.at })
    .from(oauthGrants)
    .innerJoin(oauthClients, eq(oauthClients.id, oauthGrants.clientId))
    .leftJoin(lastIssued, eq(lastIssued.grantId, oauthGrants.id))
    .where(and(eq(oauthGrants.tenantId, tenantId), eq(oauthGrants.userId, userId), grantId === undefined ? undefined : eq(oauthGrants.id, grantId)))
    .orderBy(desc(oauthGrants.createdAt), desc(oauthGrants.id))
    .then((rows) => rows.map((row) => ({
      ...toGrant(row.grant),
      client: { clientId: row.clientId, name: row.clientName },
      lastUsedAt: row.lastUsedAt,
    })));
};

const secretOf = (row: { id: string; selector: string; secretDigest: string; pepperVersion: number; createdAt: Date; expiresAt: Date }) => ({
  id: row.id, selector: row.selector, secretDigest: row.secretDigest, pepperVersion: row.pepperVersion, createdAt: row.createdAt, expiresAt: row.expiresAt,
});

const secretValues = (secret: NewOAuthSecret) => sql`${secret.id}::uuid, ${secret.selector}, ${secret.secretDigest}, ${secret.pepperVersion}::int,
  ${secret.createdAt.toISOString()}::timestamptz, ${secret.expiresAt.toISOString()}::timestamptz`;

const toClient = (row: typeof oauthClients.$inferSelect): OAuthClient => ({
  id: row.id,
  clientId: row.clientId,
  name: row.name,
  redirectUris: row.redirectUris,
  scopes: scopesSchema.parse(row.scopes),
  resources: z.array(resourceSchema).parse(row.resources),
  deviceGrant: row.deviceGrant,
  disabledAt: row.disabledAt,
});

const toDevice = (row: {
  device: typeof oauthDeviceCodes.$inferSelect; client: typeof oauthClients.$inferSelect; grant: typeof oauthGrants.$inferSelect | null;
}): OAuthDeviceRecord => ({
  ...secretOf(row.device),
  client: toClient(row.client),
  scopes: scopesSchema.parse(row.device.scopes),
  resource: resourceSchema.parse(row.device.resource),
  intervalSeconds: row.device.intervalSeconds,
  grant: row.grant === null ? null : toGrant(row.grant),
  deniedAt: row.device.deniedAt,
  consumedAt: row.device.consumedAt,
});

const rowCount = (result: unknown): number => z.object({ rows: z.array(z.unknown()) }).parse(result).rows.length;

const pendingDevice = (now: Date) => and(
  isNull(oauthDeviceCodes.grantId), isNull(oauthDeviceCodes.deniedAt), isNull(oauthDeviceCodes.consumedAt), gt(oauthDeviceCodes.expiresAt, now),
);

const textArray = (values: readonly string[]) => sql`ARRAY[${sql.join(values.map((value) => sql`${value}`), sql`, `)}]::text[]`;

const insertSuccessor = (rotatedFromId: string | null, { access, refresh }: OAuthSuccessorPair, claimed: SQL) => sql`
  access AS (
    INSERT INTO oauth_access_tokens (id, selector, secret_digest, pepper_version, created_at, expires_at, scopes, rotated_from_id, grant_id)
    SELECT ${secretValues(access)}, ${textArray(access.scopes)}, ${rotatedFromId}::uuid, claimed.grant_id FROM ${claimed} AS claimed
  )
  INSERT INTO oauth_refresh_tokens (id, selector, secret_digest, pepper_version, created_at, expires_at, scopes, rotated_from_id, grant_id)
  SELECT ${secretValues(refresh)}, ${textArray(refresh.scopes)}, ${rotatedFromId}::uuid, claimed.grant_id FROM ${claimed} AS claimed
  RETURNING id`;

export const createOAuthRepository = (db: Db): OAuthRepository => ({
  findClient: async (clientId) => {
    const [row] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1);
    return row ? toClient(row) : null;
  },
  createGrant: async ({ grant, code }) => {
    await db.execute(sql`
      WITH created AS (
        INSERT INTO oauth_grants (id, client_id, tenant_id, user_id, actor_id, scopes, resource, created_at)
        VALUES (${grant.id}::uuid, ${grant.clientId}::uuid, ${grant.tenantId}, ${grant.userId}, ${grant.actorId}::uuid, ${textArray(grant.scopes)},
          ${grant.resource}, ${grant.createdAt.toISOString()}::timestamptz)
        RETURNING id
      )
      INSERT INTO oauth_authorization_codes (id, selector, secret_digest, pepper_version, created_at, expires_at, redirect_uri, code_challenge, grant_id)
      SELECT ${secretValues(code)}, ${code.redirectUri}, ${code.codeChallenge}, created.id FROM created`);
  },
  findCode: async (selector) => {
    const [row] = await db.select({ code: oauthAuthorizationCodes, grant: oauthGrants }).from(oauthAuthorizationCodes)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthAuthorizationCodes.grantId))
      .where(eq(oauthAuthorizationCodes.selector, selector)).limit(1);
    return row ? { ...secretOf(row.code), grant: toGrant(row.grant), redirectUri: row.code.redirectUri, codeChallenge: row.code.codeChallenge } : null;
  },
  consumeCode: async (id, now) => {
    const rows = await db.update(oauthAuthorizationCodes).set({ consumedAt: now })
      .where(and(eq(oauthAuthorizationCodes.id, id), isNull(oauthAuthorizationCodes.consumedAt))).returning({ id: oauthAuthorizationCodes.id });
    return rows.length === 1;
  },
  findRefreshToken: async (selector) => {
    const successor = alias(oauthRefreshTokens, 'successor');
    const [row] = await db.select({
      token: oauthRefreshTokens, grant: oauthGrants, refreshId: successor.id, successorScopes: successor.scopes, accessId: oauthAccessTokens.id,
    }).from(oauthRefreshTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthRefreshTokens.grantId))
      .leftJoin(successor, and(eq(successor.rotatedFromId, oauthRefreshTokens.id), isNull(successor.usedAt)))
      .leftJoin(oauthAccessTokens, and(
        eq(oauthAccessTokens.rotatedFromId, oauthRefreshTokens.id), isNull(oauthAccessTokens.revokedAt), isNull(oauthAccessTokens.firstUsedAt),
      ))
      .where(eq(oauthRefreshTokens.selector, selector)).limit(1);
    return row ? {
      ...secretOf(row.token),
      grant: toGrant(row.grant),
      scopes: scopesSchema.parse(row.token.scopes),
      usedAt: row.token.usedAt,
      unusedSuccessor: row.refreshId === null || row.accessId === null
        ? null : { refreshId: row.refreshId, accessId: row.accessId, scopes: scopesSchema.parse(row.successorScopes) },
    } : null;
  },
  useRefreshToken: async (id, now) => {
    const rows = await db.update(oauthRefreshTokens).set({ usedAt: now })
      .where(and(eq(oauthRefreshTokens.id, id), isNull(oauthRefreshTokens.usedAt))).returning({ id: oauthRefreshTokens.id });
    return rows.length === 1;
  },
  rotateRefreshToken: async (id, successor, now, retryable) => {
    const result = await db.execute(sql`
      WITH used AS (
        UPDATE oauth_refresh_tokens SET used_at = ${now.toISOString()}::timestamptz FROM oauth_grants
        WHERE oauth_refresh_tokens.id = ${id}::uuid AND oauth_refresh_tokens.used_at IS NULL
          AND oauth_grants.id = oauth_refresh_tokens.grant_id AND oauth_grants.id = ${successor.grantId}::uuid AND oauth_grants.revoked_at IS NULL
        RETURNING oauth_refresh_tokens.grant_id
      ), ${insertSuccessor(retryable ? id : null, successor, sql`used`)}`);
    return rowCount(result) === 1;
  },
  replaceUnusedSuccessor: async (id, unused, successor, now) => {
    const at = sql`${now.toISOString()}::timestamptz`;
    const result = await db.execute(sql`
      WITH dropped_access AS (
        UPDATE oauth_access_tokens SET revoked_at = ${at} FROM oauth_grants
        WHERE oauth_access_tokens.id = ${unused.accessId}::uuid AND oauth_access_tokens.rotated_from_id = ${id}::uuid
          AND oauth_access_tokens.first_used_at IS NULL AND oauth_access_tokens.revoked_at IS NULL
          AND oauth_grants.id = oauth_access_tokens.grant_id AND oauth_grants.id = ${successor.grantId}::uuid AND oauth_grants.revoked_at IS NULL
        RETURNING oauth_access_tokens.grant_id
      ), dropped AS (
        UPDATE oauth_refresh_tokens SET used_at = ${at} FROM dropped_access
        WHERE oauth_refresh_tokens.id = ${unused.refreshId}::uuid AND oauth_refresh_tokens.rotated_from_id = ${id}::uuid
          AND oauth_refresh_tokens.used_at IS NULL
        RETURNING oauth_refresh_tokens.grant_id
      ), ${insertSuccessor(id, successor, sql`dropped`)}`);
    return rowCount(result) === 1;
  },
  findAccessPrincipal: async (selector) => {
    const [row] = await db.select({
      token: oauthAccessTokens, grant: oauthGrants, actor: actors,
      user: { id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified },
    }).from(oauthAccessTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthAccessTokens.grantId))
      .innerJoin(actors, and(eq(actors.id, oauthGrants.actorId), eq(actors.tenantId, oauthGrants.tenantId)))
      .innerJoin(user, eq(user.id, oauthGrants.userId))
      .where(eq(oauthAccessTokens.selector, selector)).limit(1);
    return row ? {
      ...secretOf(row.token),
      grant: toGrant(row.grant),
      scopes: scopesSchema.parse(row.token.scopes),
      revokedAt: row.token.revokedAt,
      firstUsedAt: row.token.firstUsedAt,
      actor: actorSchema.parse({ ...row.actor, disabledAt: row.actor.disabledAt?.toISOString() ?? null }),
      user: row.user,
    } : null;
  },
  useAccessToken: async (id, now) => {
    const rows = await db.update(oauthAccessTokens)
      .set({ firstUsedAt: sql`COALESCE(${oauthAccessTokens.firstUsedAt}, ${now.toISOString()}::timestamptz)` })
      .where(and(eq(oauthAccessTokens.id, id), isNull(oauthAccessTokens.revokedAt))).returning({ id: oauthAccessTokens.id });
    return rows.length === 1;
  },
  issueTokens: async ({ grantId, access, refresh }) => {
    if (refresh === null) {
      const result = await db.execute(sql`
        INSERT INTO oauth_access_tokens (id, selector, secret_digest, pepper_version, created_at, expires_at, scopes, grant_id)
        SELECT ${secretValues(access)}, ${textArray(access.scopes)}, id FROM oauth_grants WHERE id = ${grantId}::uuid AND revoked_at IS NULL
        RETURNING id`);
      return rowCount(result) === 1;
    }
    const result = await db.execute(sql`
      WITH live AS (SELECT id FROM oauth_grants WHERE id = ${grantId}::uuid AND revoked_at IS NULL),
      access AS (
        INSERT INTO oauth_access_tokens (id, selector, secret_digest, pepper_version, created_at, expires_at, scopes, grant_id)
        SELECT ${secretValues(access)}, ${textArray(access.scopes)}, live.id FROM live
        RETURNING id
      )
      INSERT INTO oauth_refresh_tokens (id, selector, secret_digest, pepper_version, created_at, expires_at, scopes, grant_id)
      SELECT ${secretValues(refresh)}, ${textArray(refresh.scopes)}, live.id FROM live
      RETURNING id`);
    return rowCount(result) === 1;
  },
  revokeGrant: async (grantId, now, reason) => {
    await db.update(oauthGrants).set({ revokedAt: now, revokedReason: reason })
      .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)));
  },
  revokeAccessToken: async (id, now) => {
    await db.update(oauthAccessTokens).set({ revokedAt: now })
      .where(and(eq(oauthAccessTokens.id, id), isNull(oauthAccessTokens.revokedAt)));
  },
  createDeviceCode: async (code) => {
    const result = await db.execute(sql`
      INSERT INTO oauth_device_codes (id, selector, secret_digest, pepper_version, created_at, expires_at, client_id, user_code_digest, scopes, resource,
        interval_seconds)
      VALUES (${secretValues(code)}, ${code.clientId}::uuid, ${code.userCodeDigest}, ${textArray(code.scopes)}, ${code.resource}, ${code.intervalSeconds}::int)
      ON CONFLICT (user_code_digest) DO NOTHING
      RETURNING id`);
    return rowCount(result) === 1;
  },
  findDeviceCode: async (selector) => {
    const [row] = await db.select({ device: oauthDeviceCodes, client: oauthClients, grant: oauthGrants }).from(oauthDeviceCodes)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthDeviceCodes.clientId))
      .leftJoin(oauthGrants, eq(oauthGrants.id, oauthDeviceCodes.grantId))
      .where(eq(oauthDeviceCodes.selector, selector)).limit(1);
    return row ? toDevice(row) : null;
  },
  findPendingDeviceCode: async (userCodeDigest, now) => {
    const [row] = await db.select({ device: oauthDeviceCodes, client: oauthClients, grant: oauthGrants }).from(oauthDeviceCodes)
      .innerJoin(oauthClients, eq(oauthClients.id, oauthDeviceCodes.clientId))
      .leftJoin(oauthGrants, eq(oauthGrants.id, oauthDeviceCodes.grantId))
      .where(and(eq(oauthDeviceCodes.userCodeDigest, userCodeDigest), pendingDevice(now))).limit(1);
    return row ? toDevice(row) : null;
  },
  pollDeviceCode: async (id, approvedGrantId, now) => {
    const at = now.toISOString();
    const result = await db.execute(sql`
      WITH previous AS (
        SELECT id, grant_id, consumed_at IS NOT NULL AS consumed,
          last_polled_at IS NOT NULL AND ${at}::timestamptz < last_polled_at + make_interval(secs => interval_seconds) AS too_fast
        FROM oauth_device_codes WHERE id = ${id}::uuid FOR UPDATE
      )
      UPDATE oauth_device_codes SET last_polled_at = ${at}::timestamptz,
        interval_seconds = CASE WHEN NOT previous.consumed AND previous.too_fast
          THEN LEAST(oauth_device_codes.interval_seconds + ${SLOW_DOWN_STEP_SECONDS}::int, ${MAX_POLL_INTERVAL_SECONDS}::int)
          ELSE oauth_device_codes.interval_seconds END,
        consumed_at = CASE WHEN NOT previous.consumed AND NOT previous.too_fast AND previous.grant_id = ${approvedGrantId}::uuid
          THEN ${at}::timestamptz ELSE oauth_device_codes.consumed_at END
      FROM previous WHERE oauth_device_codes.id = previous.id
      RETURNING previous.grant_id, previous.consumed, previous.too_fast, oauth_device_codes.consumed_at IS NOT NULL AS consumed_now`);
    const [row] = devicePollSchema.parse(result).rows;
    if (row === undefined) return { status: 'pending' };
    if (row.consumed) return { status: 'replayed', grantId: row.grant_id };
    if (row.too_fast) return { status: 'too_fast' };
    return row.consumed_now ? { status: 'consumed' } : { status: 'pending' };
  },
  approveDeviceCode: async (id, grant, now) => {
    const result = await db.execute(sql`
      WITH target AS (
        SELECT id FROM oauth_device_codes
        WHERE id = ${id}::uuid AND grant_id IS NULL AND denied_at IS NULL AND consumed_at IS NULL AND expires_at > ${now.toISOString()}::timestamptz
        FOR UPDATE
      ),
      created AS (
        INSERT INTO oauth_grants (id, client_id, tenant_id, user_id, actor_id, scopes, resource, created_at)
        SELECT ${grant.id}::uuid, ${grant.clientId}::uuid, ${grant.tenantId}, ${grant.userId}, ${grant.actorId}::uuid, ${textArray(grant.scopes)},
          ${grant.resource}, ${grant.createdAt.toISOString()}::timestamptz FROM target
        RETURNING id
      )
      UPDATE oauth_device_codes SET grant_id = created.id FROM created WHERE oauth_device_codes.id = ${id}::uuid
      RETURNING oauth_device_codes.id`);
    return rowCount(result) === 1;
  },
  denyDeviceCode: async (id, now) => {
    const rows = await db.update(oauthDeviceCodes).set({ deniedAt: now })
      .where(and(eq(oauthDeviceCodes.id, id), pendingDevice(now))).returning({ id: oauthDeviceCodes.id });
    return rows.length === 1;
  },
  listGrantsForUser: (tenantId, userId) => grantViews(db, tenantId, userId),
  findGrantForUser: async (tenantId, userId, grantId) => (await grantViews(db, tenantId, userId, grantId))[0] ?? null,
  revokeGrantAccessTokens: async (grantId, now) => {
    await db.update(oauthAccessTokens).set({ revokedAt: now })
      .where(and(eq(oauthAccessTokens.grantId, grantId), isNull(oauthAccessTokens.revokedAt)));
  },
});

const devicePollSchema = z.object({
  rows: z.array(z.object({ grant_id: z.string().nullable(), consumed: z.boolean(), too_fast: z.boolean(), consumed_now: z.boolean() })),
});

const purgedSchema = z.object({ rows: z.array(z.object({ grants: z.number(), secrets: z.number() })) });

export const purgeExpiredOAuth = async (db: Db, cutoff: { expiredBefore: string; grantsCreatedBefore: string }) => {
  const expired = sql`${cutoff.expiredBefore}::timestamptz`;
  const result = await db.execute(sql`WITH grants AS (
      DELETE FROM oauth_grants WHERE revoked_at < ${expired} OR created_at < ${cutoff.grantsCreatedBefore}::timestamptz RETURNING id
    ), codes AS (
      DELETE FROM oauth_authorization_codes WHERE expires_at < ${expired} RETURNING id
    ), devices AS (
      DELETE FROM oauth_device_codes WHERE expires_at < ${expired} RETURNING id
    ), access AS (
      DELETE FROM oauth_access_tokens WHERE expires_at < ${expired} RETURNING id
    ), refresh AS (
      DELETE FROM oauth_refresh_tokens WHERE expires_at < ${expired} RETURNING id
    ) SELECT (SELECT count(*)::integer FROM grants) AS grants,
      (SELECT (SELECT count(*) FROM codes) + (SELECT count(*) FROM devices) + (SELECT count(*) FROM access) + (SELECT count(*) FROM refresh))::integer AS secrets`);
  return purgedSchema.parse(result).rows[0] ?? { grants: 0, secrets: 0 };
};
