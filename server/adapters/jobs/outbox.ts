import { sql } from 'drizzle-orm';
import type { JobRequest } from '#core/index.js';

const DEFAULT_MAX_ATTEMPTS = 5;

const rows = (jobs: readonly JobRequest[]) => JSON.stringify(jobs.map((job) => ({
  tenantId: job.tenantId, name: job.name, payload: job.payload, runAt: job.runAt ?? null,
  dedupeKey: job.dedupeKey ?? null, maxAttempts: job.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
})));

export const enqueueJobsSql = (jobs: readonly JobRequest[], gate = sql`true`) => sql`
    enqueued_jobs AS (
      INSERT INTO jobs (tenant_id, name, payload, run_at, dedupe_key, max_attempts)
      SELECT j."tenantId", j.name, j.payload, COALESCE(j."runAt", now()), j."dedupeKey", j."maxAttempts"
      FROM jsonb_to_recordset(${rows(jobs)}::jsonb) AS j("tenantId" text, name text, payload jsonb, "runAt" timestamptz, "dedupeKey" text, "maxAttempts" integer)
      WHERE ${gate}
      ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING RETURNING id
    ),`;
