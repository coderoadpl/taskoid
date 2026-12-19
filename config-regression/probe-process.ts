import { execFile, type ExecFileException, type ExecFileOptionsWithStringEncoding } from 'node:child_process';

const DIAGNOSTIC_TAIL_CHARS = 4000;

const tail = (label: string, text: string): string =>
  `--- ${label} (${String(text.length)} chars) ---\n${text.length > DIAGNOSTIC_TAIL_CHARS ? `…${text.slice(-DIAGNOSTIC_TAIL_CHARS)}` : text}`;

const probeFailure = (
  command: string, args: readonly string[], timeout: number, error: ExecFileException, stdout: string, stderr: string,
): Error => Object.assign(new Error([
  `Probe failed: ${[command, ...args].join(' ')}`,
  `status=${String(error.code)} signal=${String(error.signal)} killed=${String(error.killed)} timeout=${String(timeout)}ms`,
  tail('stderr', stderr),
  tail('stdout', stdout),
].join('\n'), { cause: error }), { code: error.code, killed: error.killed, signal: error.signal, stdout, stderr });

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
        if (typeof error.code !== 'number' || error.killed) reject(probeFailure(command, args, options.timeout, error, stdout, stderr));
        else resolve({ status: error.code, stdout, stderr });
        return;
      }
      resolve({ status: 0, stdout, stderr });
    });
    if (input !== undefined) child.stdin?.end(input);
  });
