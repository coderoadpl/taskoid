import type { ClaimedJob, JobQueue } from './queue.js';

export interface JobWorkerOptions {
  signal: AbortSignal;
  onError: (error: unknown) => void;
  pollMs?: number;
  batch?: number;
  pruneEveryMs?: number;
  maintain?: () => Promise<void>;
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const done = () => { signal.removeEventListener('abort', onAbort); resolve(); };
  const timer = setTimeout(done, ms);
  const onAbort = () => { clearTimeout(timer); done(); };
  signal.addEventListener('abort', onAbort, { once: true });
});

const holdingLease = async (queue: JobQueue, job: ClaimedJob, work: Promise<void>, onError: (error: unknown) => void) => {
  const heartbeat = setInterval(() => {
    queue.extend(job).then((held) => { if (!held) onError(new Error(`Job ${job.id} lost its lease while running`)); }, onError);
  }, Math.max(1, Math.floor(queue.leaseMs / 3)));
  try {
    await work;
  } finally {
    clearInterval(heartbeat);
  }
};

export const drainJobs = async (queue: JobQueue, handle: (job: ClaimedJob) => Promise<void>, batch: number, onError: (error: unknown) => void) => {
  let handled = 0;
  for (; handled < batch; handled++) {
    const [job] = await queue.claim(1);
    if (!job) break;
    try {
      await holdingLease(queue, job, handle(job), onError);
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
  let prunedAt = 0;
  let maintaining: Promise<void> | null = null;
  const maintain = async () => {
    try {
      await queue.prune();
      await options.maintain?.();
      prunedAt = Date.now();
    } catch (error) {
      options.onError(error);
    }
  };
  while (!options.signal.aborted) {
    if (maintaining === null && Date.now() - prunedAt >= pruneEveryMs) maintaining = maintain().finally(() => { maintaining = null; });
    try {
      if (await drainJobs(queue, handle, options.batch ?? 10, options.onError) === 0) await pause(pollMs, options.signal);
    } catch (error) {
      options.onError(error);
      await pause(pollMs, options.signal);
    }
  }
  await maintaining;
};
