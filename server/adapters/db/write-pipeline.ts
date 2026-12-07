import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { appError, err, ok, type AppError, type Result } from '@taskoid/domain';
import { auditEntries, type AppliedWrite, type PlannedWrite } from '#core/index.js';
import { enqueueJobsSql } from '#adapters/jobs/outbox.js';
import type { Db } from './client.js';

const responseSchema = z.object({ status: z.number().int(), headers: z.record(z.string(), z.string()), body: z.string() });
const outcomeSchema = z.object({ rows: z.array(z.object({
  outcome: z.enum(['applied', 'replay', 'reused', 'expired', 'busy', 'stale']),
  response: responseSchema.nullable(),
})) });

export const applyWrite = async <T>(
  db: Db, plan: PlannedWrite<T>, domainWrite: SQL, relatedWrites: SQL = sql``, condition: SQL = sql`true`, receiptIds?: string[],
): Promise<Result<AppliedWrite, AppError>> => {
  const audit = auditEntries(plan);
  if (receiptIds ? plan.rows.length !== 0 || audit.length !== 0 : plan.auditOnly ? plan.rows.length !== 0 || audit.length === 0 : plan.rows.length === 0 || plan.rows.length !== plan.audit.length) throw new Error('Every planned row requires an audit entry');
  const { request, response, tenantId } = plan;
  const key = request.idempotencyKey;
  const scope = JSON.stringify([tenantId, request.principal, key]);
  const result = await db.execute(sql`
    WITH precondition AS MATERIALIZED (SELECT (${condition}) AS satisfied), existing AS MATERIALIZED (
      SELECT * FROM idempotency_records
      WHERE tenant_id = ${tenantId} AND principal = ${request.principal} AND key = ${key}
    ), lock AS MATERIALIZED (
      SELECT CASE WHEN ${key}::text IS NULL THEN true
        ELSE pg_try_advisory_xact_lock(hashtextextended(${scope}, 0)) END AS acquired
    ), claimed AS (
      INSERT INTO idempotency_records
        (id, tenant_id, principal, key, request_hash, state, response_status, response_headers, response_body, resulting_ids, created_at)
      SELECT gen_random_uuid(), ${tenantId}, ${request.principal}, ${key}, ${request.requestHash}, 'completed',
        ${String(response.status)}, ${JSON.stringify(response.headers)}::jsonb, ${response.body},
        ${JSON.stringify(receiptIds ?? plan.audit.map((e) => e.entityId))}::jsonb, now()
      FROM lock WHERE acquired AND (SELECT satisfied FROM precondition) AND ${key}::text IS NOT NULL AND NOT EXISTS (SELECT 1 FROM existing)
      ON CONFLICT (tenant_id, principal, key) DO NOTHING RETURNING id
    ), eligible AS MATERIALIZED (
      SELECT 1 WHERE (SELECT satisfied FROM precondition) AND (${key}::text IS NULL OR EXISTS (SELECT 1 FROM claimed))
    ), counter AS (
      INSERT INTO audit_counters (id, tenant_id, seq)
      SELECT gen_random_uuid(), ${tenantId}, ${audit.length}::bigint FROM eligible WHERE ${audit.length} > 0
      ON CONFLICT (tenant_id) DO UPDATE SET seq = audit_counters.seq + EXCLUDED.seq RETURNING seq
    ), ${relatedWrites} ${enqueueJobsSql(plan.jobs ?? [], sql`EXISTS (SELECT 1 FROM eligible)`)} written AS (
      ${domainWrite}
    ), verified AS MATERIALIZED (
      SELECT taskoid_assert_write_count((SELECT count(*) FROM written), ${plan.rows.length}::bigint)
      WHERE EXISTS (SELECT 1 FROM eligible)
    ), audited AS (
      INSERT INTO audit_events
        (id, tenant_id, seq, at, actor_user_id, actor_id, session_id, host, source, request_id, idempotency_key, entity_type, entity_id, action, changes, reverted_event_id, cause_event_id)
      SELECT (e.value->>'id')::uuid, ${tenantId}, counter.seq - ${audit.length} + e.ordinality,
        COALESCE((e.value->>'at')::timestamptz, now()), ${request.actorUserId}, ${request.actorId ?? null}::uuid, ${request.sessionId}, ${request.host}, COALESCE(e.value->>'source', ${request.source}),
        ${request.requestId}, ${key}, e.value->>'entityType', e.value->>'entityId', e.value->>'action', e.value->'changes', (e.value->>'revertedEventId')::uuid, (e.value->>'causeEventId')::uuid
      FROM counter, jsonb_array_elements(${JSON.stringify(audit)}::jsonb) WITH ORDINALITY e
      RETURNING id
    )
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM verified) THEN 'applied'
      WHEN EXISTS (SELECT 1 FROM existing WHERE request_hash <> ${request.requestHash}) THEN 'reused'
      WHEN EXISTS (SELECT 1 FROM existing WHERE state = 'in_progress') THEN 'busy'
      WHEN EXISTS (SELECT 1 FROM existing WHERE created_at <= now() - interval '24 hours') THEN 'expired'
      WHEN EXISTS (SELECT 1 FROM existing) THEN 'replay'
      WHEN NOT (SELECT satisfied FROM precondition) THEN 'stale'
      ELSE 'busy' END AS outcome,
      CASE WHEN EXISTS (SELECT 1 FROM eligible) THEN ${JSON.stringify(response)}::jsonb
        ELSE (SELECT jsonb_build_object('status', response_status::integer, 'headers', response_headers, 'body', response_body)
          FROM existing WHERE state = 'completed' AND created_at > now() - interval '24 hours') END AS response
  `);
  const row = outcomeSchema.parse(result).rows[0];
  if (!row) throw new Error('Write pipeline returned no outcome');
  if (row.outcome === 'stale') return err(appError('conflict', 'Workspace changed during the write', { reason: 'workspace_changed' }));
  if (row.outcome === 'reused') return err(appError('idempotency_key_reused', 'Idempotency key was used for a different request'));
  if (row.outcome === 'busy') return err(appError('idempotency_in_progress', 'A request with this key is in progress'));
  if (row.outcome === 'expired') return err(appError('conflict', 'Replay response expired; the original write will not be repeated', { reason: 'idempotency_receipt_retained' }));
  if (!row.response) throw new Error('Completed write has no response');
  return ok({ response: row.response, replayed: row.outcome === 'replay' });
};
