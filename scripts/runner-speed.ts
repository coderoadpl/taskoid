import { pbkdf2Sync } from 'node:crypto';

import { z } from 'zod';

export const RUNNER_SPEED_ENV = 'TASKOID_RUNNER_SPEED';
export const REFERENCE_BASELINE_MS = 75;
export const MAX_TIMEOUT_SCALE = 8;
export const HARD_TIMEOUT_CAP_MS = 600_000;
export const NFR_MAX_SLOWDOWN = 3;

const REFERENCE_ITERATIONS = 100_000;
const REFERENCE_SAMPLES = 3;

const runnerSpeedSchema = z.object({
  wallMs: z.number().positive(),
  cpuMs: z.number().nonnegative(),
  baselineMs: z.number().positive(),
  slowdownFactor: z.number().min(1),
});

export type RunnerSpeed = z.infer<typeof runnerSpeedSchema>;

export interface CpuSample {
  readonly wallMs: number;
  readonly cpuMs: number;
}

const median = (values: readonly number[]): number => {
  if (values.length === 0) throw new Error('median requires at least one sample');
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
};

export const computeRunnerSpeed = (samples: readonly CpuSample[], baselineMs = REFERENCE_BASELINE_MS): RunnerSpeed => {
  if (samples.length === 0) throw new Error('computeRunnerSpeed requires at least one sample');
  const wallMs = median(samples.map((sample) => sample.wallMs));
  const cpuMs = median(samples.map((sample) => sample.cpuMs));
  const starvationRatio = median(samples.map((sample) => sample.wallMs / Math.max(1, sample.cpuMs)));
  const baselineRatio = median(samples.map((sample) => sample.wallMs / baselineMs));
  return {
    wallMs,
    cpuMs,
    baselineMs,
    slowdownFactor: Math.max(1, starvationRatio, baselineRatio),
  };
};

export const measureRunnerSpeed = (baselineMs = REFERENCE_BASELINE_MS): RunnerSpeed => {
  const samples: CpuSample[] = [];
  for (let index = 0; index < REFERENCE_SAMPLES; index += 1) {
    const startCpu = process.cpuUsage();
    const startWall = performance.now();
    pbkdf2Sync('taskoid-runner-speed-reference', 'taskoid-cpu-ref', REFERENCE_ITERATIONS, 32, 'sha256');
    const wallMs = Math.max(0.01, performance.now() - startWall);
    const usage = process.cpuUsage(startCpu);
    samples.push({ wallMs, cpuMs: (usage.user + usage.system) / 1000 });
  }
  return computeRunnerSpeed(samples, baselineMs);
};

export const parseRunnerSpeed = (raw: string | undefined): RunnerSpeed | null => {
  if (raw === undefined || raw.trim() === '') return null;
  try {
    const parsed = runnerSpeedSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

export const formatRunnerSpeed = (speed: RunnerSpeed): string =>
  `slowdown=${speed.slowdownFactor.toFixed(2)}x (wall=${speed.wallMs.toFixed(1)}ms, cpu=${speed.cpuMs.toFixed(1)}ms, baseline=${String(speed.baselineMs)}ms)`;

export const getRunnerSpeed = (env: NodeJS.ProcessEnv = process.env): RunnerSpeed => {
  const existing = parseRunnerSpeed(env[RUNNER_SPEED_ENV]);
  if (existing !== null) return existing;
  const measured = measureRunnerSpeed();
  env[RUNNER_SPEED_ENV] = JSON.stringify(measured);
  return measured;
};

export const scaleTimeout = (baseMs: number, speed: RunnerSpeed, maxMs = HARD_TIMEOUT_CAP_MS): number => {
  const safeBase = Math.max(1, baseMs);
  const scale = Math.min(Math.max(1, speed.slowdownFactor), MAX_TIMEOUT_SCALE);
  return Math.min(maxMs, Math.ceil(safeBase * scale));
};

export const integrationTimeout = (baseMs: number, maxMs = HARD_TIMEOUT_CAP_MS): number =>
  scaleTimeout(baseMs, getRunnerSpeed(), maxMs);

export interface NfrBudgetInput {
  readonly label: string;
  readonly budgetMs: number;
  readonly observedMs: number;
  readonly details?: string;
}

export const checkNfrBudget = (input: NfrBudgetInput, speed: RunnerSpeed): string | null => {
  const suffix = input.details === undefined || input.details === '' ? '' : ` [${input.details}]`;
  if (speed.slowdownFactor > NFR_MAX_SLOWDOWN) {
    return (
      `Runner too slow to judge NFR budget (${input.label}, budget ${String(input.budgetMs)} ms, observed ${input.observedMs.toFixed(1)} ms): ` +
      `pre-suite CPU reference measured ${speed.slowdownFactor.toFixed(2)}x slower than baseline ` +
      `(${speed.wallMs.toFixed(1)} ms wall, ${speed.cpuMs.toFixed(1)} ms CPU vs ${String(speed.baselineMs)} ms reference; ` +
      `NFR requires <= ${NFR_MAX_SLOWDOWN.toFixed(1)}x). Starved machine, not a query regression.${suffix}`
    );
  }
  if (input.observedMs >= input.budgetMs) {
    return (
      `NFR budget exceeded (${input.label}): observed ${input.observedMs.toFixed(1)} ms >= ${String(input.budgetMs)} ms ` +
      `on a normal runner (${formatRunnerSpeed(speed)}).${suffix}`
    );
  }
  return null;
};

export const assertNfrBudget = (input: NfrBudgetInput, speed: RunnerSpeed = getRunnerSpeed()): void => {
  const failure = checkNfrBudget(input, speed);
  if (failure !== null) throw new Error(failure);
};
