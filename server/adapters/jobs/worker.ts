import type { ClaimedJob, JobQueue } from './queue.js';

export interface JobWorkerOptions {
  signal: AbortSignal;
  onError: (error: unknown) => void;
  pollMs?: number;
  batch?: number;
  pruneEveryMs?: number;
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const done = () => { signal.removeEventListener('abort', onAbort); resolve(); };
  const timer = setTimeout(done, ms);
  const onAbort = () => { clearTimeout(timer); done(); };
  signal.addEventListener('abort', onAbort, { once: true });
});

export const drainJobs = async (queue: JobQueue, handle: (job: ClaimedJob) => Promise<void>, batch: number) => {
  const jobs = await queue.claim(batch);
  for (const job of jobs) {
    try {
      await handle(job);
    } catch (error) {
      await queue.fail(job, error instanceof Error ? error.message : String(error));
      continue;
    }
    await queue.complete(job);
  }
  return jobs.length;
};

export const runJobWorker = async (queue: JobQueue, handle: (job: ClaimedJob) => Promise<void>, options: JobWorkerOptions) => {
  const pollMs = options.pollMs ?? 5_000;
  const pruneEveryMs = options.pruneEveryMs ?? 21_600_000;
  let prunedAt = 0;
  while (!options.signal.aborted) {
    try {
      if (Date.now() - prunedAt >= pruneEveryMs) {
        await queue.prune();
        prunedAt = Date.now();
      }
      if (await drainJobs(queue, handle, options.batch ?? 10) === 0) await pause(pollMs, options.signal);
    } catch (error) {
      options.onError(error);
      await pause(pollMs, options.signal);
    }
  }
};
