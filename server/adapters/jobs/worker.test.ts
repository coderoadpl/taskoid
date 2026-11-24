import { describe, expect, it, vi } from 'vitest';
import type { ClaimedJob, JobQueue } from './queue.js';
import { drainJobs, runJobWorker } from './worker.js';

const claimed: ClaimedJob = { id: '019b0000-0000-7000-8000-000000000001', name: 'trash.purge', tenantId: null, payload: {}, attempts: 1, maxAttempts: 5 };
const fakeQueue = (batches: ClaimedJob[][]): JobQueue => ({
  enqueue: vi.fn(async () => {}), schedule: vi.fn(async () => {}),
  claim: vi.fn(async () => batches.shift() ?? []),
  complete: vi.fn(async () => true), fail: vi.fn(async () => 'queued' as const), prune: vi.fn(async () => {}),
});

describe('job worker loop', () => {
  it('completes handled jobs and fails thrown ones with their message', async () => {
    const queue = fakeQueue([[claimed, { ...claimed, id: '019b0000-0000-7000-8000-000000000002' }]]);
    const handle = vi.fn(async (job: ClaimedJob) => { if (job.id.endsWith('2')) throw new Error('boom'); });
    expect(await drainJobs(queue, handle, 5)).toBe(2);
    expect(queue.complete).toHaveBeenCalledWith(claimed);
    expect(queue.fail).toHaveBeenCalledWith(expect.objectContaining({ id: '019b0000-0000-7000-8000-000000000002' }), 'boom');
    const throwsValue = vi.fn(async () => { throw 'plain'; });
    await drainJobs(fakeQueue([[claimed]]), throwsValue, 5);
  });

  it('prunes, polls until aborted and reports infrastructure errors without stopping', async () => {
    const queue = fakeQueue([[claimed]]);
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
});
