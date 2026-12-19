import { and, count, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { actorSchema, apiTokenScopeSchema, appError, err, ok, type Actor, type AppError, type ProjectAccess, type Result } from '@taskoid/domain';
import type { ApiTokenRecord, ApiTokenRepository, NewApiToken } from '#core/api-token-port.js';
import type { Db } from './client.js';
import { actors, apiTokens, projects, user } from './schema.js';

const projectAccessSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('listed'), projectIds: z.array(z.uuid()).min(1) }),
  z.object({ mode: z.literal('all_including_future') }),
]);
const scopesSchema = z.array(apiTokenScopeSchema).min(1);
const insertedSchema = z.object({ rows: z.array(z.object({ id: z.uuid() })) });

const parseActor = (row: typeof actors.$inferSelect): Actor =>
  actorSchema.parse({ ...row, disabledAt: row.disabledAt?.toISOString() ?? null });

const toRecord = (row: typeof apiTokens.$inferSelect, actor: typeof actors.$inferSelect): ApiTokenRecord => {
  const projectAccess: ProjectAccess = projectAccessSchema.parse(row.projectAccess);
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    actorId: row.actorId,
    name: row.name,
    kind: row.kind,
    env: row.env,
    selector: row.selector,
    secretDigest: row.secretDigest,
    pepperVersion: row.pepperVersion,
    scopes: scopesSchema.parse(row.scopes),
    projectAccess,
    agent: row.kind === 'agent' && actor.agentKind !== null && actor.hostLabel !== null ? { kind: actor.agentKind, host: actor.hostLabel } : null,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastUsedAt: row.lastUsedAt,
    revokedAt: row.revokedAt,
    rotatedFromId: row.rotatedFromId,
  };
};

const isUniqueViolation = (error: unknown, constraint: string): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === '23505' && 'constraint' in error && error.constraint === constraint) return true;
  return 'cause' in error && isUniqueViolation(error.cause, constraint);
};

const tokenValues = (token: NewApiToken) => sql`${token.id}::uuid, ${token.tenantId}, ${token.userId}, ${token.name}, ${token.kind}, ${token.env},
  ${token.selector}, ${token.secretDigest}, ${token.pepperVersion}::int, ARRAY[${sql.join(token.scopes.map((scope) => sql`${scope}`), sql`, `)}]::text[], ${JSON.stringify(token.projectAccess)}::jsonb,
  ${token.createdAt.toISOString()}::timestamptz, ${token.expiresAt.toISOString()}::timestamptz`;

const tokenColumns = sql.raw(`id, tenant_id, user_id, name, kind, env, selector, secret_digest, pepper_version, scopes, project_access,
  created_at, expires_at, actor_id`);

const actorCtes = (token: NewApiToken) => token.actor.kind === 'existing'
  ? sql`actor AS (SELECT id FROM actors WHERE id = ${token.actor.actorId}::uuid AND tenant_id = ${token.tenantId} AND disabled_at IS NULL)`
  : sql`created AS (
      INSERT INTO actors (id, tenant_id, kind, display_name, agent_kind, host_label)
      VALUES (${token.actor.newActorId}::uuid, ${token.tenantId}, 'agent', ${`${token.actor.agentKind}@${token.actor.host}`.slice(0, 120)},
        ${token.actor.agentKind}, ${token.actor.host})
      ON CONFLICT (tenant_id, agent_kind, host_label) WHERE kind = 'agent' DO NOTHING
      RETURNING id, disabled_at
    ), candidate AS (
      SELECT id, disabled_at FROM created
      UNION ALL
      SELECT id, disabled_at FROM actors
      WHERE tenant_id = ${token.tenantId} AND kind = 'agent' AND agent_kind = ${token.actor.agentKind} AND host_label = ${token.actor.host}
    ), actor AS (SELECT id FROM candidate WHERE disabled_at IS NULL LIMIT 1)`;

export const createApiTokenRepository = (db: Db): ApiTokenRepository => {
  const selectRows = () => db.select({ token: apiTokens, actor: actors }).from(apiTokens)
    .innerJoin(actors, eq(actors.id, apiTokens.actorId)).$dynamic();

  const byId = async (id: string): Promise<ApiTokenRecord | null> => {
    const [row] = await selectRows().where(eq(apiTokens.id, id)).limit(1);
    return row ? toRecord(row.token, row.actor) : null;
  };

  const storedOrConflict = async (rows: { id: string }[], message: string): Promise<Result<ApiTokenRecord, AppError>> => {
    const id = rows[0]?.id;
    const record = id === undefined ? null : await byId(id);
    return record === null ? err(appError('conflict', message)) : ok(record);
  };

  return {
    findPrincipal: async (selector) => {
      const [row] = await db.select({ token: apiTokens, actor: actors, user: { id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified } })
        .from(apiTokens)
        .innerJoin(actors, and(eq(actors.id, apiTokens.actorId), eq(actors.tenantId, apiTokens.tenantId)))
        .innerJoin(user, eq(user.id, apiTokens.userId))
        .where(eq(apiTokens.selector, selector)).limit(1);
      return row ? { token: toRecord(row.token, row.actor), actor: parseActor(row.actor), user: row.user } : null;
    },
    listForUser: async (tenantId, userId) => {
      const rows = await selectRows().where(and(eq(apiTokens.tenantId, tenantId), eq(apiTokens.userId, userId)))
        .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
      return rows.map((row) => toRecord(row.token, row.actor));
    },
    findForUser: async (tenantId, userId, id) => {
      const [row] = await selectRows().where(and(eq(apiTokens.id, id), eq(apiTokens.tenantId, tenantId), eq(apiTokens.userId, userId))).limit(1);
      return row ? toRecord(row.token, row.actor) : null;
    },
    countExistingProjects: async (tenantId, projectIds) => {
      if (projectIds.length === 0) return 0;
      const [row] = await db.select({ value: count() }).from(projects)
        .where(and(eq(projects.tenantId, tenantId), inArray(projects.id, [...projectIds]), isNull(projects.deletedAt)));
      return row?.value ?? 0;
    },
    insert: async (token) => {
      const { rows } = insertedSchema.parse(await db.execute(sql`
        WITH ${actorCtes(token)}
        INSERT INTO api_tokens (${tokenColumns})
        SELECT ${tokenValues(token)}, actor.id FROM actor
        RETURNING id`));
      return storedOrConflict(rows, 'The token actor is disabled or was created concurrently');
    },
    rotate: async (rotation) => {
      const { successor } = rotation;
      try {
        const { rows } = insertedSchema.parse(await db.execute(sql`
          WITH predecessor AS (
            UPDATE api_tokens SET
              expires_at = LEAST(expires_at, ${rotation.predecessorExpiresAt.toISOString()}::timestamptz),
              revoked_at = CASE WHEN ${rotation.revokePredecessor}::boolean THEN ${rotation.now.toISOString()}::timestamptz ELSE revoked_at END,
              revoked_reason = CASE WHEN ${rotation.revokePredecessor}::boolean THEN 'compromised' ELSE revoked_reason END
            WHERE id = ${rotation.predecessorId}::uuid AND tenant_id = ${rotation.tenantId} AND user_id = ${rotation.userId}
              AND revoked_at IS NULL AND expires_at > ${rotation.now.toISOString()}::timestamptz
              AND NOT EXISTS (SELECT 1 FROM api_tokens successor WHERE successor.rotated_from_id = ${rotation.predecessorId}::uuid)
            RETURNING id, actor_id
          )
          INSERT INTO api_tokens (${tokenColumns}, rotated_from_id)
          SELECT ${tokenValues(successor)}, predecessor.actor_id, predecessor.id FROM predecessor
          RETURNING id`));
        return await storedOrConflict(rows, 'Only an active token can be rotated');
      } catch (error) {
        if (isUniqueViolation(error, 'api_tokens_rotated_from_uidx')) return err(appError('conflict', 'Only an active token can be rotated'));
        throw error;
      }
    },
    revoke: async (tenantId, userId, id, now, reason) => {
      await db.update(apiTokens).set({ revokedAt: now, revokedReason: reason })
        .where(and(eq(apiTokens.id, id), eq(apiTokens.tenantId, tenantId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
      const [row] = await selectRows().where(and(eq(apiTokens.id, id), eq(apiTokens.tenantId, tenantId), eq(apiTokens.userId, userId))).limit(1);
      return row ? toRecord(row.token, row.actor) : null;
    },
    selfIssue: async ({ grantId, accessTokenId, token, audit }) => {
      const at = token.createdAt.toISOString();
      const { rows } = insertedSchema.parse(await db.execute(sql`
        WITH consumed AS (
          UPDATE oauth_grants SET revoked_at = ${at}::timestamptz, revoked_reason = 'pat_issued'
          WHERE id = ${grantId}::uuid AND tenant_id = ${token.tenantId} AND user_id = ${token.userId} AND actor_id = ${token.actor.actorId}::uuid
            AND revoked_at IS NULL
            AND EXISTS (SELECT 1 FROM actors WHERE id = ${token.actor.actorId}::uuid AND tenant_id = ${token.tenantId} AND disabled_at IS NULL)
          RETURNING actor_id
        ), inserted AS (
          INSERT INTO api_tokens (${tokenColumns})
          SELECT ${tokenValues(token)}, consumed.actor_id FROM consumed
          RETURNING id
        ), counter AS (
          INSERT INTO audit_counters (id, tenant_id, seq)
          SELECT gen_random_uuid(), ${token.tenantId}, 1 FROM inserted
          ON CONFLICT (tenant_id) DO UPDATE SET seq = audit_counters.seq + 1 RETURNING seq
        ), audited AS (
          INSERT INTO audit_events (id, tenant_id, seq, at, actor_user_id, actor_id, token_id, source, request_id, entity_type, entity_id, action, changes)
          SELECT ${audit.id}::uuid, ${token.tenantId}, counter.seq, ${at}::timestamptz, ${token.userId}, ${token.actor.actorId}::uuid,
            ${accessTokenId}::uuid, 'api', ${audit.requestId}, 'api_token', ${audit.entityId}, 'api_token.self_issue', ${JSON.stringify(audit.changes)}::jsonb
          FROM counter
          RETURNING id
        )
        SELECT inserted.id FROM inserted, audited`));
      return storedOrConflict(rows, 'This authorization was already used to issue a token');
    },
    touch: async (id, now, staleBefore) => {
      await db.update(apiTokens).set({ lastUsedAt: now })
        .where(and(eq(apiTokens.id, id), or(isNull(apiTokens.lastUsedAt), lt(apiTokens.lastUsedAt, staleBefore))));
    },
  };
};
