import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import * as schema from '#adapters/db/schema.js';
import { createPostgresJobQueue } from './queue.js';

const pool = new pg.Pool({ connectionString: 'postgresql://probe:probe@127.0.0.1:1/probe' });
const db = drizzle(pool, { schema });
afterAll(async () => { await pool.end(); });
afterEach(() => { vi.restoreAllMocks(); });
const result = (rows: Record<string, unknown>[]) => ({ command: 'SELECT', rowCount: rows.length, oid: 0, fields: [], rows });
const sqlOf = (execute: MockInstance<typeof db.execute>, call = 0) => {
  const statement = execute.mock.calls[call]?.[0];
  if (!statement || typeof statement === 'string') throw new Error('Expected SQL wrapper');
  return new PgDialect().sqlToQuery(statement.getSQL());
};
const claimedRow = { id: '019b0000-0000-7000-8000-000000000001', name: 'trash.purge', tenant_id: null, payload: {}, attempts: 1, max_attempts: 5 };
const spy = (rows: Record<string, unknown>[]) => vi.spyOn(db, 'execute').mockResolvedValue(result(rows));

describe('Postgres job queue statements', () => {
  it('claims with SKIP LOCKED leases and buries jobs that ran out of attempts', async () => {
    const execute = spy([claimedRow]);
    expect(await createPostgresJobQueue(db, { leaseMs: 1000 }).claim(3)).toEqual([{ id: claimedRow.id, name: 'trash.purge', tenantId: null, payload: {}, attempts: 1, maxAttempts: 5 }]);
    const query = sqlOf(execute);
    expect(query.sql).toContain('FOR UPDATE SKIP LOCKED');
    expect(query.sql).toContain("WHEN j.attempts >= j.max_attempts THEN 'dead'");
    expect(query.params).toEqual(expect.arrayContaining([3, 1000]));
  });

  it('completes and fails only the lease it holds and backs off exponentially', async () => {
    const queue = createPostgresJobQueue(db);
    const job = { id: claimedRow.id, name: 'trash.purge', tenantId: null, payload: {}, attempts: 3, maxAttempts: 5 };
    let execute = spy([{ id: claimedRow.id }]);
    expect(await queue.complete(job)).toBe(true);
    expect(sqlOf(execute).sql).toContain("state = 'running' AND attempts = ");
    execute.mockResolvedValue(result([]));
    expect(await queue.complete(job)).toBe(false);
    execute.mockResolvedValue(result([{ id: claimedRow.id }]));
    expect(await queue.extend(job)).toBe(true);
    const extended = sqlOf(execute, 2);
    expect(extended.sql).toContain('SET locked_until = now() + ');
    expect(extended.sql).toContain("state = 'running' AND attempts = ");
    expect(extended.params).toEqual(expect.arrayContaining([300_000, claimedRow.id, 3]));
    expect(queue.leaseMs).toBe(300_000);
    vi.restoreAllMocks();
    execute = spy([{ state: 'queued' }]);
    expect(await queue.fail(job, 'x'.repeat(3000))).toBe('queued');
    const failed = sqlOf(execute);
    expect(failed.params).toEqual(expect.arrayContaining([120_000, 'x'.repeat(2000)]));
    execute.mockResolvedValue(result([]));
    expect(await queue.fail({ ...job, attempts: 20 }, 'late')).toBeNull();
    expect(sqlOf(execute, 1).params).toContain(3_600_000);
  });

  it('enqueues through the shared outbox insert with dedupe and prunes finished jobs', async () => {
    const queue = createPostgresJobQueue(db);
    const execute = spy([{ count: 1 }]);
    await queue.schedule({ name: 'trash.purge', tenantId: null, payload: {}, runAt: '2026-11-25T00:05:00.000Z', dedupeKey: 'trash.purge:2026-11-25' });
    await queue.enqueue({ name: 'idempotency.purge', tenantId: 'tenant', payload: { n: 1 }, maxAttempts: 2 });
    await queue.prune();
    expect(sqlOf(execute, 0).sql).toContain('ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING');
    expect(JSON.parse(String(sqlOf(execute, 1).params.find((param) => typeof param === 'string' && param.startsWith('['))))).toEqual([
      { tenantId: 'tenant', name: 'idempotency.purge', payload: { n: 1 }, runAt: null, dedupeKey: null, maxAttempts: 2 },
    ]);
    expect(sqlOf(execute, 2).sql).toContain("DELETE FROM jobs WHERE state IN ('completed', 'dead')");
  });
});
