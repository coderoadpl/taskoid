import { sql } from 'drizzle-orm';
import { z } from 'zod';
import type { JobRequest, JobsPort } from '#core/index.js';
import type { Db } from '#adapters/db/client.js';
import { enqueueJobsSql } from './outbox.js';

const claimedSchema = z.object({
  id: z.uuid(), name: z.string(), tenant_id: z.string().nullable(), payload: z.unknown(), attempts: z.number().int(), max_attempts: z.number().int(),
});
export interface ClaimedJob {
  id: string;
  name: string;
  tenantId: string | null;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
}
export interface JobQueue extends JobsPort {
  readonly leaseMs: number;
  claim(limit: number): Promise<ClaimedJob[]>;
  extend(job: ClaimedJob): Promise<boolean>;
  complete(job: ClaimedJob): Promise<boolean>;
  fail(job: ClaimedJob, error: string): Promise<'queued' | 'dead' | null>;
  prune(): Promise<void>;
}
export interface JobQueueOptions {
  leaseMs?: number;
  backoffMs?: (attempts: number) => number;
}

const defaultBackoff = (attempts: number) => Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);

export const createPostgresJobQueue = (db: Db, options: JobQueueOptions = {}): JobQueue => {
  const leaseMs = options.leaseMs ?? 300_000;
  const backoffMs = options.backoffMs ?? defaultBackoff;
  const insert = async (job: JobRequest) => {
    await db.execute(sql`WITH ${enqueueJobsSql([job])} inserted AS (SELECT count(*) FROM enqueued_jobs) SELECT * FROM inserted`);
  };
  return {
    leaseMs,
    enqueue: insert,
    schedule: insert,
    claim: async (limit) => {
      const result = await db.execute(sql`WITH candidates AS (
        SELECT id FROM jobs WHERE (state = 'queued' AND run_at <= now()) OR (state = 'running' AND locked_until < now())
        ORDER BY run_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED
      ), claimed AS (
        UPDATE jobs j SET
          state = CASE WHEN j.attempts >= j.max_attempts THEN 'dead' ELSE 'running' END,
          attempts = CASE WHEN j.attempts >= j.max_attempts THEN j.attempts ELSE j.attempts + 1 END,
          locked_until = CASE WHEN j.attempts >= j.max_attempts THEN NULL ELSE now() + ${leaseMs} * interval '1 millisecond' END,
          completed_at = CASE WHEN j.attempts >= j.max_attempts THEN now() ELSE NULL END,
          last_error = CASE WHEN j.attempts >= j.max_attempts THEN COALESCE(j.last_error, 'lease expired') ELSE j.last_error END
        FROM candidates c WHERE j.id = c.id RETURNING j.*
      ) SELECT id, name, tenant_id, payload, attempts, max_attempts FROM claimed WHERE state = 'running' ORDER BY run_at, id`);
      return z.object({ rows: z.array(claimedSchema) }).parse(result).rows.map((row) => ({
        id: row.id, name: row.name, tenantId: row.tenant_id, payload: row.payload, attempts: row.attempts, maxAttempts: row.max_attempts,
      }));
    },
    extend: async (job) => {
      const result = await db.execute(sql`UPDATE jobs SET locked_until = now() + ${leaseMs} * interval '1 millisecond'
        WHERE id = ${job.id}::uuid AND state = 'running' AND attempts = ${job.attempts} RETURNING id`);
      return z.object({ rows: z.array(z.unknown()) }).parse(result).rows.length === 1;
    },
    complete: async (job) => {
      const result = await db.execute(sql`UPDATE jobs SET state = 'completed', completed_at = now(), locked_until = NULL
        WHERE id = ${job.id}::uuid AND state = 'running' AND attempts = ${job.attempts} RETURNING id`);
      return z.object({ rows: z.array(z.unknown()) }).parse(result).rows.length === 1;
    },
    fail: async (job, error) => {
      const result = await db.execute(sql`UPDATE jobs SET
          state = CASE WHEN attempts >= max_attempts THEN 'dead' ELSE 'queued' END,
          run_at = CASE WHEN attempts >= max_attempts THEN run_at ELSE now() + ${backoffMs(job.attempts)} * interval '1 millisecond' END,
          completed_at = CASE WHEN attempts >= max_attempts THEN now() ELSE NULL END,
          locked_until = NULL, last_error = ${error.slice(0, 2000)}
        WHERE id = ${job.id}::uuid AND state = 'running' AND attempts = ${job.attempts} RETURNING state`);
      return z.object({ rows: z.array(z.object({ state: z.enum(['queued', 'dead']) })) }).parse(result).rows[0]?.state ?? null;
    },
    prune: async () => {
      await db.execute(sql`DELETE FROM jobs WHERE state IN ('completed', 'dead') AND completed_at < now() - interval '30 days'`);
    },
  };
};
