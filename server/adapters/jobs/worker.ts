import type { ClaimedJob, JobQueue } from './queue.js';

export interface JobWorkerOptions {
  signal: AbortSignal;
  onError: (error: unknown) => void;
  pollMs?: number;
  batch?: number;
  pruneEveryMs?: number;
  maintain?: () => Promise<void>;
  now?: () => number;
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const done = () => { signal.removeEventListener('abort', onAbort); resolve(); };
  const timer = setTimeout(done, ms);
  const onAbort = () => { clearTimeout(timer); done(); };
  signal.addEventListener('abort', onAbort, { once: true });
});

export const drainJobs = async (queue: JobQueue, handle: (job: ClaimedJob) => Promise<void>, batch: number) => {
  let handled = 0;
  for (; handled < batch; handled++) {
    const job = await queue.claim();
    if (!job) break;
    try {
      await handle(job);
    } catch (error) {
      await queue.fail(job, error instanceof Error ? error.message : String(error));
      continue;
    }
    await queue.complete(job);
  }
  return handled;
};

export const runJobWorker = async (queue: JobQueue, handle: (job: ClaimedJob) => Promise<void>, options: JobWorkerOptions) => {
  const pollMs = options.pollMs ?? 5_000;
  const pruneEveryMs = options.pruneEveryMs ?? 21_600_000;
  const now = options.now ?? Date.now;
  let maintainedAt: number | null = null;
  const maintain = async () => {
    try {
      await queue.prune();
      await options.maintain?.();
      maintainedAt = now();
    } catch (error) {
      options.onError(error);
    }
  };
  while (!options.signal.aborted) {
    if (maintainedAt === null || now() - maintainedAt >= pruneEveryMs) await maintain();
    try {
      if (await drainJobs(queue, handle, options.batch ?? 10) === 0) await pause(pollMs, options.signal);
    } catch (error) {
      options.onError(error);
      await pause(pollMs, options.signal);
    }
  }
};
