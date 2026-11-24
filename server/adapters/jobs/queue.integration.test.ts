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
      while (await drainJobs(queue, handle, 3, () => {}) > 0);
    };
    await Promise.all([worker(queues[0]), worker(queues[1]), worker(queues[0]), worker(queues[1])]);
    expect(runs.size).toBe(40);
    expect([...runs.values()].every((count) => count === 1)).toBe(true);
    expect((await rows()).every((row) => row.state === 'completed' && row.attempts === 1)).toBe(true);
  });

  it('a handler running past its lease keeps the job while a second worker polls', async () => {
    const holder = createPostgresJobQueue(first, { leaseMs: 600 });
    const poller = createPostgresJobQueue(second, { leaseMs: 600 });
    await holder.enqueue(job());
    let runs = 0;
    let running = true;
    const errors: unknown[] = [];
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const slow = async () => {
      runs++;
      markStarted();
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    };
    const held = drainJobs(holder, slow, 1, (error) => errors.push(error)).finally(() => { running = false; });
    await started;
    let polls = 0;
    while (running) {
      polls += 1;
      await drainJobs(poller, slow, 1, (error) => errors.push(error));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(await held).toBe(1);
    expect(polls).toBeGreaterThan(10);
    expect(runs).toBe(1);
    expect(errors).toEqual([]);
    expect(await rows()).toEqual([expect.objectContaining({ state: 'completed', attempts: 1 })]);
  });

  it('a handler whose lease was taken over applies none of its purge', async () => {
    const lagging = createPostgresJobQueue(first, { leaseMs: 300 });
    const holder = { ...lagging, extend: async () => false };
    const poller = createPostgresJobQueue(second, { leaseMs: 300 });
    const maintenance = createMaintenanceRepository(first);
    const clock = { nowIso: () => new Date().toISOString() };
    await holder.enqueue(job());
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    let resume = () => {};
    const resumed = new Promise<void>((resolve) => { resume = resolve; });
    const errors: unknown[] = [];
    const lagged = drainJobs(holder, async (claimed) => {
      markStarted();
      await resumed;
      await runJob(claimed, { maintenance, jobs: holder, clock });
    }, 1, (error) => errors.push(error));
    await started;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await drainJobs(poller, (claimed) => runJob(claimed, { maintenance, jobs: poller, clock }), 1, () => {})).toBe(1);
    await pools[0].query("INSERT INTO tenants(id, slug, name, created_at) VALUES('jobs-fence', 'jobs-fence', 'Fence', now()) ON CONFLICT DO NOTHING");
    await pools[0].query(`INSERT INTO labels(id, tenant_id, workspace_id, name, color, rank, created_at, updated_at, deleted_at)
      VALUES(taskoid_uuid_v7(), 'jobs-fence', taskoid_uuid_v7(), 'Old', 'red', 'a1', now(), now(), now() - interval '40 days')`);
    resume();
    expect(await lagged).toBe(1);
    expect(errors.length).toBeGreaterThan(0);
    expect((await pools[0].query("SELECT count(*)::int AS n FROM labels WHERE tenant_id = 'jobs-fence'")).rows).toEqual([{ n: 1 }]);
    expect((await rows()).find((row) => row.dedupe_key === null)).toMatchObject({ state: 'completed', attempts: 2 });
    await pools[0].query("DELETE FROM tenants WHERE id = 'jobs-fence'");
  });

  it('a failed job retries then lands in dead state', async () => {
    const queue = createPostgresJobQueue(first, { backoffMs: () => 0 });
    await queue.enqueue(job({ maxAttempts: 2 }));
    const fail = async () => { throw new Error('purge failed'); };
    expect(await drainJobs(queue, fail, 1, () => {})).toBe(1);
    expect(await rows()).toEqual([expect.objectContaining({ state: 'queued', attempts: 1, last_error: 'purge failed' })]);
    expect(await drainJobs(queue, fail, 1, () => {})).toBe(1);
    expect(await rows()).toEqual([expect.objectContaining({ state: 'dead', attempts: 2, last_error: 'purge failed' })]);
    expect(await drainJobs(queue, fail, 5, () => {})).toBe(0);
  });

  it('reclaims an expired lease, refuses a late completion and buries a job out of attempts', async () => {
    const queue = createPostgresJobQueue(first, { leaseMs: 1 });
    await queue.enqueue(job({ maxAttempts: 2 }));
    const [claimed] = await queue.claim(1);
    if (!claimed) throw new Error('Expected a claim');
    await new Promise((resolve) => setTimeout(resolve, 10));
    const [reclaimed] = await queue.claim(1);
    expect(reclaimed).toMatchObject({ id: claimed.id, attempts: 2 });
    expect(await queue.complete(claimed)).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await queue.claim(1)).toEqual([]);
    expect(await rows()).toEqual([expect.objectContaining({ state: 'dead', attempts: 2, last_error: 'lease expired' })]);
  });

  it('collapses scheduled jobs on their dedupe key and waits for runAt', async () => {
    const queue = createPostgresJobQueue(first);
    const later = new Date(Date.now() + 3_600_000).toISOString();
    await queue.schedule({ ...job({ dedupeKey: 'trash.purge:test' }), runAt: later });
    await queue.schedule({ ...job({ dedupeKey: 'trash.purge:test' }), runAt: later });
    expect(await rows()).toHaveLength(1);
    expect(await queue.claim(5)).toEqual([]);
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
    await drainJobs(queue, (claimed) => runJob(claimed, { maintenance, jobs: queue, clock }), 5, () => {});
    expect((await rows()).find((row) => row.dedupe_key === 'unknown')).toMatchObject({ state: 'queued', attempts: 1 });
  });
});
