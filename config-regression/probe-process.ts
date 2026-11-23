import { execFile, type ExecFileOptionsWithStringEncoding } from 'node:child_process';

export const runProbe = (
  command: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding & { timeout: number },
): Promise<{ status: number; stdout: string; stderr: string }> =>
  new Promise((resolve, reject) => {
    if (!Number.isFinite(options.timeout) || options.timeout <= 0) {
      reject(new RangeError('Probe timeout must be finite and positive'));
      return;
    }
    execFile(command, args, { ...options, killSignal: 'SIGKILL' }, (error, stdout, stderr) => {
      if (error) {
        if (typeof error.code !== 'number' || error.killed) reject(error);
        else resolve({ status: error.code, stdout, stderr });
        return;
      }
      resolve({ status: 0, stdout, stderr });
    });
  });
