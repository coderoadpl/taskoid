export const holdSupervisorDeadlineUntil = (released: string): string => `
const startTimer = globalThis.setTimeout;
globalThis.setTimeout = (callback, delayMs, ...args) => {
  const fireOnceReleased = () => { if (${released}) callback(...args); else startTimer(fireOnceReleased, 10); };
  return startTimer(fireOnceReleased, delayMs);
};
`;

const STRETCH_ABORT_TIMEOUT_60X = `
const realAbortTimeout = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (delayMs) => realAbortTimeout(delayMs * 60);
`;

export const SUPERVISOR_WAITS_FOR_THE_WORKER = holdSupervisorDeadlineUntil('false');
export const WORKER_BUDGET_CLOCK_RUNS_60X_SLOW = `
process.env.TASKOID_HOOK_DEADLINE_EPOCH = String(Date.now() + 60_000);
const realNow = performance.now.bind(performance);
const startedAtMs = realNow();
performance.now = () => startedAtMs + (realNow() - startedAtMs) / 60;
`;

export const WORKER_BUDGET_AND_REQUEST_CLOCK_RUNS_60X_SLOW = `${WORKER_BUDGET_CLOCK_RUNS_60X_SLOW}${STRETCH_ABORT_TIMEOUT_60X}`;

export const WRAP_BUDGET_CLOCK_RUNS_60X_SLOW = `
const realNow = performance.now.bind(performance);
const startedAtMs = realNow();
performance.now = () => startedAtMs + (realNow() - startedAtMs) / 60;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, delayMs, ...args) =>
  realSetTimeout(callback, typeof delayMs === 'number' && delayMs >= 1000 ? delayMs * 60 : delayMs, ...args);
${STRETCH_ABORT_TIMEOUT_60X}
`;

export const hookPrelude = ({ supervisor, worker }: { supervisor: string; worker: string }): string =>
  `if (process.env.TASKOID_HOOK_INNER === '1') {\n${worker}\n} else {\n${supervisor}\n}\n`;
