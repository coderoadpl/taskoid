import { spawn } from 'node:child_process';
import { isSea } from 'node:sea';

export const HOOK_INNER_ENV = 'TASKOID_HOOK_INNER';
export const HOOK_DEADLINE_ENV = 'TASKOID_HOOK_DEADLINE_EPOCH';
const STDOUT_MAX_BYTES = 64 * 1024;

export interface HookSupervision {
  hardBudgetMs: number;
  deadlineEpoch: number;
  fallbackOutput: string;
}

const innerArgs = (): string[] => isSea() ? process.argv.slice(2) : [...process.execArgv, ...process.argv.slice(1)];

export const superviseHook = ({ hardBudgetMs, deadlineEpoch, fallbackOutput }: HookSupervision): void => {
  const child = spawn(process.execPath, innerArgs(), {
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, [HOOK_INNER_ENV]: '1', [HOOK_DEADLINE_ENV]: String(deadlineEpoch) },
  });
  const chunks: Buffer[] = [];
  let size = 0;
  let finished = false;

  const killGroup = (): void => {
    try {
      if (child.pid === undefined) child.kill('SIGKILL');
      else process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  };
  const finish = (output: string): void => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    killGroup();
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    process.stdin.destroy();
    if (output === '') process.exit(0);
    process.stdout.write(output, () => process.exit(0));
    setTimeout(() => process.exit(0), 50);
  };
  const timer = setTimeout(() => { finish(fallbackOutput); }, hardBudgetMs);

  process.stdout.on('error', () => process.exit(0));
  child.on('error', () => { finish(fallbackOutput); });
  child.on('exit', killGroup);
  child.on('close', () => { finish(size > STDOUT_MAX_BYTES ? fallbackOutput : Buffer.concat(chunks).toString('utf8')); });
  child.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size <= STDOUT_MAX_BYTES) chunks.push(chunk);
  });
  child.stderr.resume();
  child.stdin.on('error', () => undefined);
  if (process.stdin.isTTY) {
    child.stdin.end();
    return;
  }
  process.stdin.on('data', (chunk: Buffer) => { child.stdin.write(chunk); });
  process.stdin.once('end', () => { child.stdin.end(); });
  process.stdin.once('error', () => { child.stdin.end(); });
};
