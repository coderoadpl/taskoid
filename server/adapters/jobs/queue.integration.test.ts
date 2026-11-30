import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { z } from 'zod';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runJob, type JobRequest } from '#core/index.js';
import { createMaintenanceRepository } from '#adapters/db/trash-repository.js';
import * as schema from '#adapters/db/schema.js';
import { createPostgresJobQueue } from './queue.js';
import { drainJobs, runJobWorker } from './worker.js';

const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base); url.pathname = '/taskoid_jobs_itest';
const admin = new pg.Client({ connectionString: base });
const pools = [new pg.Pool({ connectionString: url.toString() }), new pg.Pool({ connectionString: url.toString() })] as const;
const [first, second] = pools.map((pool) => drizzle(pool, { schema }));
if (!first || !second) throw new Error('Two database handles are required');
const job = (patch: Partial<JobRequest> = {}): JobRequest => ({ name: 'trash.purge', tenantId: null, payload: {}, ...patch });
const expireLeases = async () => { await pools[0].query("UPDATE jobs SET locked_until = now() - interval '1 second' WHERE state = 'running'"); };
const rows = async () => z.array(z.object({ name: z.string(), state: z.string(), attempts: z.number(), last_error: z.string().nullable(), dedupe_key: z.string().nullable() }))
  .parse((await pools[0].query('SELECT name, state, attempts, last_error, dedupe_key FROM jobs ORDER BY created_at, id')).rows);

beforeAll(async () => {
  await admin.connect();
  await admin.query('DROP DATABASE IF EXISTS taskoid_jobs_itest WITH (FORCE)');
  await admin.query('CREATE DATABASE taskoid_jobs_itest');
  await migrate(first, { migrationsFolder: 'server/drizzle' });
}, 30_000);
beforeEach(async () => { await pools[0].query('DELETE FROM jobs'); });
afterAll(async () => {
  for (const pool of pools) await pool.end();
  await admin.query('DROP DATABASE IF EXISTS taskoid_jobs_itest');
  await admin.end();
});

describe('JobsPort Postgres outbox (ADR-0011)', () => {
  it('two workers never run one job twice', async () => {
    const queues = [createPostgresJobQueue(first), createPostgresJobQueue(second)];
    for (let i = 0; i < 40; i++) await queues[0]?.enqueue(job({ payload: { n: i } }));
    const runs = new Map<string, number>();
    const handle = async (claimed: { id: string }) => {
      runs.set(claimed.id, (runs.get(claimed.id) ?? 0) + 1);
      await new Promise((resolve) => setTimeout(resolve, 2));
    };
    const worker = async (queue: (typeof queues)[number] | undefined) => {
      if (!queue) return;
      while (await drainJobs(queue, handle, 3) > 0);
    };
    await Promise.all([worker(queues[0]), worker(queues[1]), worker(queues[0]), worker(queues[1])]);
    expect(runs.size).toBe(40);
    expect([...runs.values()].every((count) => count === 1)).toBe(true);
    expect((await rows()).every((row) => row.state === 'completed' && row.attempts === 1)).toBe(true);
  });

  it('a job whose lease expired runs again on another worker and the stale holder can no longer settle it', async () => {
    const holder = createPostgresJobQueue(first);
    const taker = createPostgresJobQueue(second);
    await holder.enqueue(job());
    const stale = await holder.claim();
    if (!stale) throw new Error('Expected a claim');
    expect(await taker.claim()).toBeNull();
    await expireLeases();
    const taken = await taker.claim();
    expect(taken).toMatchObject({ id: stale.id, attempts: 2 });
    expect(await holder.complete(stale)).toBe(false);
    expect(await holder.fail(stale, 'late')).toBeNull();
    if (!taken) throw new Error('Expected a takeover');
    expect(await taker.complete(taken)).toBe(true);
    expect(await rows()).toEqual([expect.objectContaining({ state: 'completed', attempts: 2, last_error: null })]);
  });

  it('a duplicate trash purge running beside the first is harmless', async () => {
    const maintenance = [createMaintenanceRepository(first), createMaintenanceRepository(second)];
    await pools[0].query("INSERT INTO tenants(id, slug, name, created_at) VALUES('jobs-dup', 'jobs-dup', 'Dup', now()) ON CONFLICT DO NOTHING");
    await pools[0].query(`INSERT INTO labels(id, tenant_id, workspace_id, name, color, rank, created_at, updated_at, deleted_at)
      SELECT taskoid_uuid_v7(), 'jobs-dup', taskoid_uuid_v7(), 'Old ' || n, 'red', 'a' || n, now(), now(), now() - interval '40 days' FROM generate_series(1, 5) n`);
    const cutoff = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const runs = await Promise.all(maintenance.map((repo) => repo.purgeTrash(cutoff)));
    expect(runs.reduce((sum, run) => sum + run.labels, 0)).toBe(5);
    expect((await pools[0].query("SELECT count(*)::int AS n FROM labels WHERE tenant_id = 'jobs-dup'")).rows).toEqual([{ n: 0 }]);
    expect(await maintenance[0]?.purgeTrash(cutoff)).toEqual({ tasks: 0, projects: 0, labels: 0, epics: 0, comments: 0 });
    await pools[0].query("DELETE FROM tenants WHERE id = 'jobs-dup'");
  });

  it('a failed job retries then lands in dead state', async () => {
    const queue = createPostgresJobQueue(first, { backoffMs: () => 0 });
    await queue.enqueue(job({ maxAttempts: 2 }));
    const fail = async () => { throw new Error('purge failed'); };
    expect(await drainJobs(queue, fail, 1)).toBe(1);
    expect(await rows()).toEqual([expect.objectContaining({ state: 'queued', attempts: 1, last_error: 'purge failed' })]);
    expect(await drainJobs(queue, fail, 1)).toBe(1);
    expect(await rows()).toEqual([expect.objectContaining({ state: 'dead', attempts: 2, last_error: 'purge failed' })]);
    expect(await drainJobs(queue, fail, 5)).toBe(0);
  });

  it('buries a job whose last attempt lost its lease', async () => {
    const queue = createPostgresJobQueue(first);
    await queue.enqueue(job({ maxAttempts: 1 }));
    expect(await queue.claim()).toMatchObject({ attempts: 1 });
    await expireLeases();
    expect(await queue.claim()).toBeNull();
    expect(await rows()).toEqual([expect.objectContaining({ state: 'dead', attempts: 1, last_error: 'lease expired' })]);
  });

  it('collapses scheduled jobs on their dedupe key and waits for runAt', async () => {
    const queue = createPostgresJobQueue(first);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await queue.schedule({ ...job({ dedupeKey: 'trash.purge:test' }), runAt: later });
    await queue.schedule({ ...job({ dedupeKey: 'trash.purge:test' }), runAt: later });
    expect(await rows()).toHaveLength(1);
    expect(await queue.claim()).toBeNull();
  });

  it('runs the purge job through the worker loop and schedules the next daily run', async () => {
    const queue = createPostgresJobQueue(first);
    const maintenance = createMaintenanceRepository(first);
    const clock = { nowIso: () => new Date().toISOString() };
    await queue.enqueue(job({ name: 'idempotency.purge' }));
    await queue.enqueue(job());
    const stop = new AbortController();
    const errors: unknown[] = [];
    const loop = runJobWorker(queue, (claimed) => runJob(claimed, { maintenance, jobs: queue, clock }), { signal: stop.signal, onError: (error) => errors.push(error), pollMs: 10 });
    for (let i = 0; i < 200 && (await rows()).filter((row) => row.state === 'completed').length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    stop.abort();
    await loop;
    expect(errors).toEqual([]);
    const all = await rows();
    expect(all.filter((row) => row.state === 'completed').map((row) => row.name).sort()).toEqual(['idempotency.purge', 'trash.purge']);
    expect(all.filter((row) => row.state === 'queued').map((row) => row.dedupe_key?.split(':')[0]).sort()).toEqual(['idempotency.purge', 'trash.purge']);
    await queue.enqueue(job({ name: 'trash.purge', dedupeKey: 'unknown' }));
    await pools[0].query("UPDATE jobs SET name = 'unknown.job' WHERE dedupe_key = 'unknown'");
    await drainJobs(queue, (claimed) => runJob(claimed, { maintenance, jobs: queue, clock }), 5);
    expect((await rows()).find((row) => row.dedupe_key === 'unknown')).toMatchObject({ state: 'queued', attempts: 1 });
  });
});
