import { and, eq, isNull, sql } from 'drizzle-orm';
import { statusSchema, actorSchema, inboxSchema, workspaceSchema, ok } from '@taskoid/domain';
import type { WorkspaceRepository, PlannedProvision } from '#core/index.js';
import type { Db } from './client.js';
import { actors, projects, tenants } from './schema.js';
import { applyWrite } from './write-pipeline.js';

const findHumanActor = async (db: Db, tenantId: string, userId: string) => {
  const [row] = await db.select().from(actors).where(and(eq(actors.tenantId, tenantId), eq(actors.userId, userId), eq(actors.kind, 'human')));
  return row ? actorSchema.parse({ ...row, disabledAt: row.disabledAt?.toISOString() ?? null }) : null;
};

export const createWorkspaceRepository = (db: Db): WorkspaceRepository => ({
  applyHumanActor: async (plan) => {
    const apply = () => applyWrite(db, plan, sql`
      INSERT INTO actors (id, tenant_id, kind, display_name, user_id)
      SELECT ${plan.result.id}::uuid, ${plan.tenantId}, 'human', ${plan.result.displayName}, ${plan.result.userId} FROM eligible RETURNING id
    `);
    let applied = await apply();
    if (!applied.ok && applied.error.code === 'idempotency_in_progress') {
      const scope = JSON.stringify([plan.tenantId, plan.request.principal, plan.request.idempotencyKey]);
      await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`);
      applied = await apply();
    }
    return applied.ok ? ok(actorSchema.parse(JSON.parse(applied.value.response.body))) : applied;
  },
  find: async (tenantId) => {
    const [row] = await db.select().from(tenants).where(eq(tenants.id, tenantId));
    return row ? workspaceSchema.parse({ ...row, id: row.publicId, tenantId: row.id }) : null;
  },
  findActor: (tenantId, userId) => findHumanActor(db, tenantId, userId),
  findInbox: async (tenantId) => {
    const [row] = await db.select().from(projects).where(and(eq(projects.tenantId, tenantId), eq(projects.isInbox, true), isNull(projects.deletedAt)));
    return row ? inboxSchema.parse(row) : null;
  },
  applyUpdate: (plan, patch, before) => applyWrite(db, plan, sql`
    UPDATE tenants SET
      name = CASE WHEN ${patch.name !== undefined} THEN ${patch.name ?? ''} ELSE name END,
      timezone = CASE WHEN ${patch.timezone !== undefined} THEN ${patch.timezone ?? ''} ELSE timezone END,
      week_start = CASE WHEN ${patch.weekStart !== undefined} THEN ${patch.weekStart ?? 1} ELSE week_start END,
      locale = CASE WHEN ${patch.locale !== undefined} THEN ${patch.locale ?? 'en'} ELSE locale END
    WHERE id = ${plan.tenantId} AND EXISTS (SELECT 1 FROM eligible) RETURNING id
  `, sql``, sql`EXISTS (
    SELECT 1 FROM tenants WHERE id = ${plan.tenantId} AND name = ${before.name}
      AND timezone = ${before.timezone} AND week_start = ${before.weekStart} AND locale = ${before.locale}
    FOR UPDATE
  )`),
  applyProvision: async (plan) => {
    const result = await applyWorkspaceProvision(db, plan);
    if (result.ok || result.error.code !== 'idempotency_in_progress') return result;
    const scope = JSON.stringify([plan.tenantId, plan.request.principal, plan.request.idempotencyKey]);
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`);
    return applyWorkspaceProvision(db, plan);
  },
});

export const applyWorkspaceProvision = (db: Db, plan: PlannedProvision) => {
  const workspace = workspaceSchema.parse(plan.rows[0]);
  const actor = actorSchema.parse(plan.rows[1]);
  const inbox = inboxSchema.parse(plan.rows[2]);
  const statuses = plan.rows.slice(3).map((row) => statusSchema.parse(row));
  return applyWrite(db, plan, sql`
    SELECT id FROM new_workspace UNION ALL SELECT id::text FROM new_actor UNION ALL SELECT id::text FROM new_inbox UNION ALL SELECT id::text FROM new_statuses
  `, sql`
    new_workspace AS (
      INSERT INTO tenants (id, public_id, personal_user_id, slug, name, timezone, week_start, locale, created_at)
      SELECT ${plan.tenantId}, ${workspace.id}::uuid, ${plan.personalUserId}, ${workspace.slug}, ${workspace.name},
        ${workspace.timezone}, ${workspace.weekStart}, ${workspace.locale}, ${workspace.createdAt} FROM eligible RETURNING id
    ), new_domain AS (
      INSERT INTO tenant_domains (id, tenant_id, domain, kind, verified)
      SELECT ${workspace.id}, id, ${plan.managedDomain}, 'subdomain', true FROM new_workspace WHERE ${plan.managedDomain}::text IS NOT NULL RETURNING id
    ), new_owner AS (
      INSERT INTO tenant_admins (id, tenant_id, user_id, role, automatic_personal_owner)
      SELECT ${plan.ownerGrantId}, id, ${actor.userId}, 'owner', ${plan.personalUserId !== null} FROM new_workspace RETURNING id
    ), new_actor AS (
      INSERT INTO actors (id, tenant_id, kind, display_name, user_id)
      SELECT ${actor.id}::uuid, ${plan.tenantId}, 'human', ${actor.displayName}, ${actor.userId} FROM new_owner RETURNING id
    ), new_inbox AS (
      INSERT INTO projects (id, tenant_id, key, name, is_inbox)
      SELECT ${inbox.id}::uuid, id, 'INB', 'Inbox', true FROM new_workspace RETURNING id
    ), new_statuses AS (
      INSERT INTO statuses (id, tenant_id, project_id, name, category, rank, color, is_default, created_at, updated_at)
      SELECT r.id::uuid, ${plan.tenantId}, new_inbox.id, r.name, r.category, r.rank, r.color, r."isDefault", r."createdAt"::timestamptz, r."updatedAt"::timestamptz
      FROM new_inbox, jsonb_to_recordset(${JSON.stringify(statuses)}::jsonb)
        AS r(id text, name text, category text, rank text, color text, "isDefault" boolean, "createdAt" text, "updatedAt" text) RETURNING id
    ),
  `);
};
