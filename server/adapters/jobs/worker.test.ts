import { describe, expect, it, vi } from 'vitest';
import type { ClaimedJob, JobQueue } from './queue.js';
import { drainJobs, runJobWorker } from './worker.js';

const claimed: ClaimedJob = { id: '019b0000-0000-7000-8000-000000000001', name: 'trash.purge', tenantId: null, payload: {}, attempts: 1, maxAttempts: 5 };
const second: ClaimedJob = { ...claimed, id: '019b0000-0000-7000-8000-000000000002' };
const fakeQueue = (jobs: ClaimedJob[]): JobQueue => ({
  enqueue: vi.fn(async () => {}), schedule: vi.fn(async () => {}),
  claim: vi.fn(async () => jobs.shift() ?? null),
  complete: vi.fn(async () => true), fail: vi.fn(async () => 'queued' as const), prune: vi.fn(async () => {}),
});

describe('job worker loop', () => {
  it('completes handled jobs and fails thrown ones with their message', async () => {
    const queue = fakeQueue([claimed, second]);
    const handle = vi.fn(async (job: ClaimedJob) => { if (job.id === second.id) throw new Error('boom'); });
    expect(await drainJobs(queue, handle, 5)).toBe(2);
    expect(queue.complete).toHaveBeenCalledWith(claimed);
    expect(queue.fail).toHaveBeenCalledWith(second, 'boom');
    const plain = fakeQueue([claimed]);
    await drainJobs(plain, async () => { throw 'plain'; }, 5);
    expect(plain.fail).toHaveBeenCalledWith(claimed, 'plain');
  });

  it('claims each job only when its handler is about to run and stops at the batch size', async () => {
    const jobs = [claimed, second, { ...claimed, id: '019b0000-0000-7000-8000-000000000003' }];
    const queue = fakeQueue(jobs);
    const order: string[] = [];
    vi.mocked(queue.claim).mockImplementation(async () => { order.push('claim'); return jobs.shift() ?? null; });
    expect(await drainJobs(queue, async (job) => { order.push('run ' + job.id.slice(-1)); }, 2)).toBe(2);
    expect(order).toEqual(['claim', 'run 1', 'claim', 'run 2']);
    expect(jobs).toHaveLength(1);
  });

  it('maintains before draining, polls until aborted and reports infrastructure errors without stopping', async () => {
    const queue = fakeQueue([claimed]);
    const stop = new AbortController();
    const errors: unknown[] = [];
    vi.mocked(queue.claim).mockImplementationOnce(async () => { throw new Error('db down'); });
    vi.mocked(queue.claim).mockImplementation(async () => {
      if (vi.mocked(queue.claim).mock.calls.length > 3) stop.abort();
      return null;
    });
    await runJobWorker(queue, async () => {}, { signal: stop.signal, onError: (error) => errors.push(error), pollMs: 1 });
    expect(queue.prune).toHaveBeenCalledOnce();
    expect(errors).toEqual([new Error('db down')]);
    const idle = new AbortController();
    idle.abort();
    await runJobWorker(queue, async () => {}, { signal: idle.signal, onError: () => {} });
  });

  it('retries failed maintenance on the next pass, keeps draining meanwhile and repeats it once the interval passes', async () => {
    const queue = fakeQueue([]);
    const stop = new AbortController();
    const errors: unknown[] = [];
    const events: string[] = [];
    let clock = 0;
    const maintain = vi.fn(async () => { events.push('maintain'); });
    maintain.mockRejectedValueOnce(new Error('schedule failed'));
    const script: Array<() => ClaimedJob | null> = [
      () => claimed, () => null, () => { clock = 1_000; return second; }, () => null, () => { stop.abort(); return null; },
    ];
    vi.mocked(queue.claim).mockImplementation(async () => script.shift()?.() ?? null);
    const handle = async (job: ClaimedJob) => { events.push('run ' + job.id.slice(-1)); };
    await runJobWorker(queue, handle, { signal: stop.signal, onError: (error) => errors.push(error), pollMs: 1, batch: 1, pruneEveryMs: 1_000, maintain, now: () => clock });
    expect(errors).toEqual([new Error('schedule failed')]);
    expect(events).toEqual(['run 1', 'maintain', 'run 2', 'maintain']);
    expect(queue.complete).toHaveBeenCalledTimes(2);
  });
});
