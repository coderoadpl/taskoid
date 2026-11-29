import { sql } from 'drizzle-orm';
import type { CatalogRow, PlannedWrite } from '#core/index.js';
import { auditSeq } from './task-storage.js';

const iso = (column: string) => sql.raw(`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`);
export const epicRecord = sql`jsonb_build_object('id', id, 'tenantId', tenant_id, 'workspaceId', workspace_id, 'ref', 'E-' || ref_number, 'name', name, 'description', description,
 'state', state, 'ownerActorId', owner_actor_id, 'startOn', start_on::text, 'targetOn', target_on::text, 'color', color, 'rank', rank,
 'startedAt', ${iso('started_at')}, 'completedAt', ${iso('completed_at')}, 'cancelledAt', ${iso('cancelled_at')},
 'createdByActorId', created_by_actor_id, 'updatedByActorId', updated_by_actor_id, 'createdAt', ${iso('created_at')}, 'updatedAt', ${iso('updated_at')},
 'deletedAt', ${iso('deleted_at')}, 'deletionId', deletion_id, 'version', version)`;

const epicRows = (plan: PlannedWrite<CatalogRow>) => plan.rows.flatMap((row) => row.kind === 'epic' ? [{ ...row.value, refNumber: Number(row.value.ref.slice(2)) }] : []);
const detachments = (plan: PlannedWrite<CatalogRow>) => plan.rows.flatMap((row) => row.kind !== 'epic' || !row.detachGroup ? [] : row.detachGroup.taskIds
  .map((taskId) => ({ epicId: row.value.id, groupId: row.detachGroup?.groupId, taskId, ord: plan.rows.findIndex((r) => r.kind !== 'epic' && r.value.id === taskId) + 1 })));
export const nextEpicNumber = (plan: PlannedWrite<CatalogRow>) => Math.max(0, ...plan.rows.flatMap((row) => row.kind === 'epic' && row.advanceEpicCounter ? [Number(row.value.ref.slice(2)) + 1] : []));

export const epicWrites = (plan: PlannedWrite<CatalogRow>) => sql`
 written_epic AS (
 INSERT INTO epics (id, tenant_id, workspace_id, ref_number, name, description, state, owner_actor_id, start_on, target_on, color, rank, started_at, completed_at, cancelled_at, created_by_actor_id, updated_by_actor_id, created_at, updated_at, deleted_at, deletion_id, version)
 SELECT r.id, ${plan.tenantId}, r."workspaceId", r."refNumber", r.name, r.description, r.state, r."ownerActorId", r."startOn", r."targetOn", r.color, r.rank, r."startedAt", r."completedAt", r."cancelledAt", r."createdByActorId", r."updatedByActorId", r."createdAt", r."updatedAt", r."deletedAt", r."deletionId", r.version
 FROM jsonb_to_recordset(${JSON.stringify(epicRows(plan))}::jsonb) AS r(id uuid, "workspaceId" uuid, "refNumber" integer, name text, description text, state text, "ownerActorId" uuid, "startOn" date, "targetOn" date, color text, rank text,
 "startedAt" timestamptz, "completedAt" timestamptz, "cancelledAt" timestamptz, "createdByActorId" uuid, "updatedByActorId" uuid, "createdAt" timestamptz, "updatedAt" timestamptz, "deletedAt" timestamptz, "deletionId" uuid, version integer), eligible
 ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, state=EXCLUDED.state, owner_actor_id=EXCLUDED.owner_actor_id, start_on=EXCLUDED.start_on, target_on=EXCLUDED.target_on,
 color=EXCLUDED.color, rank=EXCLUDED.rank, started_at=EXCLUDED.started_at, completed_at=EXCLUDED.completed_at, cancelled_at=EXCLUDED.cancelled_at, updated_by_actor_id=EXCLUDED.updated_by_actor_id,
 updated_at=EXCLUDED.updated_at, deleted_at=EXCLUDED.deleted_at, deletion_id=EXCLUDED.deletion_id, version=EXCLUDED.version
 WHERE epics.tenant_id=EXCLUDED.tenant_id RETURNING id
 ), detached AS (
 INSERT INTO epic_detachments (tenant_id, epic_id, group_id, task_id, link_seq)
 SELECT ${plan.tenantId}, d."epicId", d."groupId", d."taskId", ${auditSeq(plan, sql`d.ord`)}
 FROM jsonb_to_recordset(${JSON.stringify(detachments(plan))}::jsonb) AS d("epicId" uuid, "groupId" uuid, "taskId" uuid, ord integer), eligible
 WHERE EXISTS (SELECT 1 FROM written_epic) RETURNING task_id
 ),`;
