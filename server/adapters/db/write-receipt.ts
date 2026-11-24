import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { appError, err, ok, type AppError, type Result } from '@taskoid/domain';
import type { AppliedWrite, PlannedWrite } from '#core/index.js';
import type { Db } from './client.js';
const responseSchema = z.object({ status: z.number().int(), headers: z.record(z.string(), z.string()), body: z.string() });

export const findWriteReceipt = async (db: Db, tenantId: string, request: PlannedWrite<unknown>['request']): Promise<Result<AppliedWrite | null, AppError>> => {
  if (request.dryRun || request.idempotencyKey === null) return ok(null);
  const result = await db.execute(sql`SELECT request_hash, state, created_at > now() - interval '24 hours' AS fresh,
    jsonb_build_object('status', response_status::integer, 'headers', response_headers, 'body', response_body) AS response
    FROM idempotency_records WHERE tenant_id = ${tenantId} AND principal = ${request.principal} AND key = ${request.idempotencyKey}`);
  const row = z.object({ rows: z.array(z.object({ request_hash: z.string(), state: z.string(), fresh: z.boolean(), response: z.unknown() })) }).parse(result).rows[0];
  if (!row) return ok(null);
  if (row.request_hash !== request.requestHash) return err(appError('idempotency_key_reused', 'Idempotency key was used for a different request'));
  if (row.state === 'in_progress') return err(appError('idempotency_in_progress', 'A request with this key is in progress'));
  if (!row.fresh) return err(appError('conflict', 'Replay response expired; the original write will not be repeated', { reason: 'idempotency_receipt_retained' }));
  return ok({ response: responseSchema.parse(row.response), replayed: true });
};
