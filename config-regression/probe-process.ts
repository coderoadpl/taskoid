import { execFile, type ExecFileException, type ExecFileOptionsWithStringEncoding } from 'node:child_process';

import { z } from 'zod';

const PROBE_TIMEOUT_MS = 150_000;
const PROBE_MARGIN_MS = 30_000;
const PROBE_TAIL_CHARS = 4000;

const tail = (label: string, text: string): string =>
  `--- ${label} (${String(text.length)} chars) ---\n${text.length > PROBE_TAIL_CHARS ? `…${text.slice(-PROBE_TAIL_CHARS)}` : text}`;

const diagnosis = (
  headline: string,
  fields: Readonly<Record<string, unknown>>,
  { stdout, stderr }: { readonly stdout: string; readonly stderr: string },
): string => [
  headline,
  Object.entries(fields).map(([key, value]) => `${key}=${String(value)}`).join(' '),
  tail('stderr', stderr),
  tail('stdout', stdout),
].join('\n');

const execFailure = (
  command: string, args: readonly string[], timeout: number, error: ExecFileException, stdout: string, stderr: string,
): Error => Object.assign(
  new Error(diagnosis(
    `Probe failed: ${[command, ...args].join(' ')}`,
    { status: error.code, signal: error.signal, killed: error.killed, timeout: `${String(timeout)}ms` },
    { stdout, stderr },
  ), { cause: error }),
  { code: error.code, killed: error.killed, signal: error.signal, stdout, stderr },
);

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
        if (typeof error.code !== 'number' || error.killed) reject(execFailure(command, args, options.timeout, error, stdout, stderr));
        else resolve({ status: error.code, stdout, stderr });
        return;
      }
      resolve({ status: 0, stdout, stderr });
    });
    if (input !== undefined) child.stdin?.end(input);
  });

export const probeBudget = (sequentialProbes: number): number => sequentialProbes * PROBE_TIMEOUT_MS + PROBE_MARGIN_MS;

export interface DiagnosedProbe {
  readonly label: string;
  readonly status: unknown;
  readonly signal: unknown;
  readonly killed: unknown;
  readonly elapsedMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

const failedProbeSchema = z.object({
  code: z.unknown(), signal: z.unknown(), killed: z.unknown(), stdout: z.string(), stderr: z.string(),
}).partial();

export const describeProbe = (probe: DiagnosedProbe, detail: string): string => diagnosis(
  `${probe.label} probe ${detail}`,
  {
    status: probe.status,
    signal: probe.signal,
    killed: probe.killed,
    elapsed: `${String(probe.elapsedMs)}ms`,
    timeout: `${String(PROBE_TIMEOUT_MS)}ms`,
  },
  probe,
);

const probeFailure = (probe: DiagnosedProbe, detail: string, cause?: unknown): Error =>
  new Error(describeProbe(probe, detail), { cause });

interface DiagnosedProbeOptions {
  readonly cwd: string;
  readonly exitCodes?: readonly number[];
  readonly input?: string;
}

export const runDiagnosedProbe = async (
  label: string,
  command: string,
  args: readonly string[],
  { exitCodes, input, cwd }: DiagnosedProbeOptions,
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
    throw probeFailure({ label, status: code, signal, killed, elapsedMs: elapsed(), stdout, stderr }, 'failed', error);
  });
  const probe = { label, ...run, signal: null, killed: false, elapsedMs: elapsed() };
  if (exitCodes !== undefined && !exitCodes.includes(run.status)) {
    throw probeFailure(probe, `exited ${String(run.status)}, expected one of ${exitCodes.join(', ')}`);
  }
  return probe;
};

export const runJsonProbe = async <T>(
  label: string, command: string, args: readonly string[], options: DiagnosedProbeOptions,
): Promise<T> => {
  const run = await runDiagnosedProbe(label, command, args, options);
  try {
    return JSON.parse(run.stdout);
  } catch (error) {
    throw probeFailure(run, 'printed no JSON on stdout', error);
  }
};
