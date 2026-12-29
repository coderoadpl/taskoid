const CPU_WARMUP_ITERATIONS = 1_000_000;
const CPU_REFERENCE_ITERATIONS = 10_000_000;

export const GITHUB_REFERENCE_RANGE_MS = '35-95';

export interface CpuReference {
  readonly wallMs: number;
  readonly cpuMs: number;
  readonly checksum: number;
}

const runCpuLoop = (iterations: number): number => {
  let state = 0x811c9dc5;
  for (let i = 0; i < iterations; i += 1) {
    state = (Math.imul(state ^ (state >>> 15), 2246822519) + 3266489917 + i) | 0;
  }
  return state;
};

export const measureCpuReference = (): CpuReference => {
  runCpuLoop(CPU_WARMUP_ITERATIONS);
  const startCpu = process.cpuUsage();
  const startWall = performance.now();
  const checksum = runCpuLoop(CPU_REFERENCE_ITERATIONS);
  const wallMs = Math.max(0.01, performance.now() - startWall);
  const usage = process.cpuUsage(startCpu);
  return { wallMs, cpuMs: (usage.user + usage.system) / 1000, checksum };
};

export const formatCpuReference = (sample: CpuReference): string => {
  const ratio = sample.wallMs / Math.max(1, sample.cpuMs);
  return `CPU reference (10M JS ops): wall=${sample.wallMs.toFixed(1)} ms, cpu=${sample.cpuMs.toFixed(1)} ms, wall/cpu=${ratio.toFixed(2)}x (GitHub ubuntu-latest typical: ${GITHUB_REFERENCE_RANGE_MS} ms)`;
};

export const assertWithinBudget = (
  label: string,
  budgetMs: number,
  observedMs: number,
  details?: string,
  measure: () => CpuReference = measureCpuReference,
): void => {
  if (observedMs < budgetMs) return;
  const reference = formatCpuReference(measure());
  const suffix = details === undefined || details === '' ? '' : ` [${details}]`;
  throw new Error(
    `Budget exceeded (${label}): observed ${observedMs.toFixed(1)} ms >= ${String(budgetMs)} ms. ${reference}${suffix}`,
  );
};
