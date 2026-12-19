import { and, desc, eq, isNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { actorSchema, apiTokenScopeSchema } from '@taskoid/domain';
import { OAUTH_RESOURCES, type NewOAuthSecret, type OAuthGrantRecord, type OAuthGrantView, type OAuthRepository } from '#core/oauth-port.js';
import type { Db } from './client.js';
import { actors, oauthAccessTokens, oauthAuthorizationCodes, oauthClients, oauthGrants, oauthRefreshTokens, user } from './schema.js';

const scopesSchema = z.array(apiTokenScopeSchema).min(1);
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

const textArray = (values: readonly string[]) => sql`ARRAY[${sql.join(values.map((value) => sql`${value}`), sql`, `)}]::text[]`;

export const createOAuthRepository = (db: Db): OAuthRepository => ({
  findClient: async (clientId) => {
    const [row] = await db.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1);
    return row ? {
      id: row.id,
      clientId: row.clientId,
      name: row.name,
      redirectUris: row.redirectUris,
      scopes: scopesSchema.parse(row.scopes),
      resources: z.array(resourceSchema).parse(row.resources),
      disabledAt: row.disabledAt,
    } : null;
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
    const [row] = await db.select({ token: oauthRefreshTokens, grant: oauthGrants }).from(oauthRefreshTokens)
      .innerJoin(oauthGrants, eq(oauthGrants.id, oauthRefreshTokens.grantId))
      .where(eq(oauthRefreshTokens.selector, selector)).limit(1);
    return row ? { ...secretOf(row.token), grant: toGrant(row.grant), scopes: scopesSchema.parse(row.token.scopes) } : null;
  },
  useRefreshToken: async (id, now) => {
    const rows = await db.update(oauthRefreshTokens).set({ usedAt: now })
      .where(and(eq(oauthRefreshTokens.id, id), isNull(oauthRefreshTokens.usedAt))).returning({ id: oauthRefreshTokens.id });
    return rows.length === 1;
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
      actor: actorSchema.parse({ ...row.actor, disabledAt: row.actor.disabledAt?.toISOString() ?? null }),
      user: row.user,
    } : null;
  },
  issueTokens: async ({ grantId, access, refresh }) => {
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
    return z.object({ rows: z.array(z.object({ id: z.uuid() })) }).parse(result).rows.length === 1;
  },
  revokeGrant: async (grantId, now, reason) => {
    await db.update(oauthGrants).set({ revokedAt: now, revokedReason: reason })
      .where(and(eq(oauthGrants.id, grantId), isNull(oauthGrants.revokedAt)));
  },
  revokeAccessToken: async (id, now) => {
    await db.update(oauthAccessTokens).set({ revokedAt: now })
      .where(and(eq(oauthAccessTokens.id, id), isNull(oauthAccessTokens.revokedAt)));
  },
  listGrantsForUser: (tenantId, userId) => grantViews(db, tenantId, userId),
  findGrantForUser: async (tenantId, userId, grantId) => (await grantViews(db, tenantId, userId, grantId))[0] ?? null,
  revokeGrantAccessTokens: async (grantId, now) => {
    await db.update(oauthAccessTokens).set({ revokedAt: now })
      .where(and(eq(oauthAccessTokens.grantId, grantId), isNull(oauthAccessTokens.revokedAt)));
  },
});
