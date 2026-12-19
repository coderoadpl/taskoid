import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';

import { z } from 'zod';

export const runProbe = (
  command: string,
  args: readonly string[],
  { input, ...options }: ExecFileOptionsWithStringEncoding & { timeout: number; input?: string },
): Promise<{ status: number; stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    if (!Number.isFinite(options.timeout) || options.timeout <= 0) {
      reject(new RangeError('Probe timeout must be finite and positive'));
      return;
    }
    const child = execFile(command, args, { ...options, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error) {
        if (typeof error.code !== 'number' || error.killed) reject(error);
        else resolve({ status: error.code, stdout, stderr });
        return;
      }
      resolve({ status: 0, stdout, stderr });
    });
    if (input !== undefined) child.stdin?.end(input);
  });

const PROBE_TIMEOUT_MS = 150_000;
const PROBE_MARGIN_MS = 30_000;
const PROBE_TAIL_CHARS = 4000;

export const probeBudget = (sequentialProbes: number): number => sequentialProbes * PROBE_TIMEOUT_MS + PROBE_MARGIN_MS;

export interface DiagnosedProbe {
  readonly label: string;
  readonly status: unknown;
  readonly signal: unknown;
  readonly elapsedMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

const failedProbeSchema = z.object({
  code: z.unknown(), signal: z.unknown(), killed: z.unknown(), stdout: z.string(), stderr: z.string(),
}).partial();

export const describeProbe = (probe: DiagnosedProbe, detail: string): string => [
  `${probe.label} probe ${detail}: status=${String(probe.status)} signal=${String(probe.signal)} elapsed=${String(probe.elapsedMs)}ms timeout=${String(PROBE_TIMEOUT_MS)}ms`,
  `--- stderr (${String(probe.stderr.length)} chars) ---`, probe.stderr.slice(-PROBE_TAIL_CHARS),
  `--- stdout (${String(probe.stdout.length)} chars) ---`, probe.stdout.slice(-PROBE_TAIL_CHARS),
].join('\n');

export const probeFailure = (probe: DiagnosedProbe, detail: string, cause?: unknown): Error =>
  new Error(describeProbe(probe, detail), { cause });

export const runDiagnosedProbe = async (
  label: string,
  command: string,
  args: readonly string[],
  { exitCodes, input, cwd }: { exitCodes?: readonly number[]; input?: string; cwd: string },
): Promise<DiagnosedProbe & { readonly status: number }> => {
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  const run = await runProbe(command, args, {
    cwd,
    encoding: 'utf8',
    timeout: PROBE_TIMEOUT_MS,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, NODE_OPTIONS: '--max-old-space-size=3072' },
    ...(input === undefined ? {} : { input }),
  }).catch((error: unknown) => {
    const { code, signal, killed, stdout = '', stderr = String(error) } = failedProbeSchema.safeParse(error).data ?? {};
    throw probeFailure(
      { label, status: code, signal, elapsedMs: elapsed(), stdout, stderr },
      `failed (killed=${String(killed)})`,
      error,
    );
  });
  const probe = { label, ...run, signal: null, elapsedMs: elapsed() };
  if (exitCodes !== undefined && !exitCodes.includes(run.status)) {
    throw probeFailure(probe, `exited ${String(run.status)}, expected one of ${exitCodes.join(', ')}`);
  }
  return probe;
};
