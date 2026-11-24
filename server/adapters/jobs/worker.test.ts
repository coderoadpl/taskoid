import { describe, expect, it, vi } from 'vitest';
import type { ClaimedJob, JobQueue } from './queue.js';
import { drainJobs, runJobWorker } from './worker.js';

const claimed: ClaimedJob = { id: '019b0000-0000-7000-8000-000000000001', name: 'trash.purge', tenantId: null, payload: {}, attempts: 1, maxAttempts: 5 };
const fakeQueue = (jobs: ClaimedJob[]): JobQueue => ({
  enqueue: vi.fn(async () => {}), schedule: vi.fn(async () => {}),
  claim: vi.fn(async (limit: number) => jobs.splice(0, limit)),
  complete: vi.fn(async () => true), fail: vi.fn(async () => 'queued' as const), prune: vi.fn(async () => {}),
});

describe('job worker loop', () => {
  it('completes handled jobs and fails thrown ones with their message', async () => {
    const queue = fakeQueue([claimed, { ...claimed, id: '019b0000-0000-7000-8000-000000000002' }]);
    const handle = vi.fn(async (job: ClaimedJob) => { if (job.id.endsWith('2')) throw new Error('boom'); });
    expect(await drainJobs(queue, handle, 5)).toBe(2);
    expect(queue.complete).toHaveBeenCalledWith(claimed);
    expect(queue.fail).toHaveBeenCalledWith(expect.objectContaining({ id: '019b0000-0000-7000-8000-000000000002' }), 'boom');
    const throwsValue = vi.fn(async () => { throw 'plain'; });
    await drainJobs(fakeQueue([claimed]), throwsValue, 5);
  });

  it('claims each job only when its handler is about to run, so a slow handler holds no other lease', async () => {
    const jobs = [claimed, { ...claimed, id: '019b0000-0000-7000-8000-000000000002' }, { ...claimed, id: '019b0000-0000-7000-8000-000000000003' }];
    const queue = fakeQueue(jobs);
    const order: string[] = [];
    vi.mocked(queue.claim).mockImplementation(async (limit) => { order.push('claim'); return jobs.splice(0, limit); });
    expect(await drainJobs(queue, async (job) => { order.push('run ' + job.id.slice(-1)); }, 2)).toBe(2);
    expect(vi.mocked(queue.claim).mock.calls).toEqual([[1], [1]]);
    expect(order).toEqual(['claim', 'run 1', 'claim', 'run 2']);
    expect(jobs).toHaveLength(1);
  });

  it('prunes, polls until aborted and reports infrastructure errors without stopping', async () => {
    const queue = fakeQueue([claimed]);
    const stop = new AbortController();
    const errors: unknown[] = [];
    vi.mocked(queue.claim).mockImplementationOnce(async () => { throw new Error('db down'); });
    vi.mocked(queue.claim).mockImplementation(async () => {
      if (vi.mocked(queue.claim).mock.calls.length > 3) stop.abort();
      return [];
    });
    await runJobWorker(queue, async () => {}, { signal: stop.signal, onError: (error) => errors.push(error), pollMs: 1 });
    expect(queue.prune).toHaveBeenCalledOnce();
    expect(errors).toEqual([new Error('db down')]);
    const idle = new AbortController();
    idle.abort();
    await runJobWorker(queue, async () => {}, { signal: idle.signal, onError: () => {} });
  });

  it('retries a failed maintenance schedule on the next loop instead of waiting for a restart', async () => {
    const queue = fakeQueue([]);
    const stop = new AbortController();
    const errors: unknown[] = [];
    const maintain = vi.fn(async () => {});
    maintain.mockRejectedValueOnce(new Error('schedule failed'));
    vi.mocked(queue.claim).mockImplementation(async () => {
      if (maintain.mock.calls.length >= 2) stop.abort();
      return [];
    });
    await runJobWorker(queue, async () => {}, { signal: stop.signal, onError: (error) => errors.push(error), pollMs: 1, maintain });
    expect(maintain).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([new Error('schedule failed')]);
  });

  it('keeps draining queued jobs while maintenance scheduling keeps failing', async () => {
    const queue = fakeQueue([claimed]);
    const stop = new AbortController();
    const errors: unknown[] = [];
    const maintain = vi.fn(async () => { throw new Error('schedule failed'); });
    const handle = vi.fn(async () => { stop.abort(); });
    await runJobWorker(queue, handle, { signal: stop.signal, onError: (error) => errors.push(error), pollMs: 1, maintain });
    expect(handle).toHaveBeenCalledWith(claimed);
    expect(queue.complete).toHaveBeenCalledWith(claimed);
    expect(errors).toEqual([new Error('schedule failed')]);
  });
});
