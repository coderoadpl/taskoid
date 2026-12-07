import { spawn } from 'node:child_process';
import { isSea } from 'node:sea';
import type { Readable, Writable } from 'node:stream';

export const HOOK_INNER_ENV = 'TASKOID_HOOK_INNER';
export const HOOK_DEADLINE_ENV = 'TASKOID_HOOK_DEADLINE_EPOCH';
const STDOUT_MAX_BYTES = 64 * 1024;
const STDIN_FORWARD_MAX_BYTES = 1024 * 1024 + 1;

export interface HookSupervision {
  hardBudgetMs: number;
  deadlineEpoch: number;
  fallbackOutput: string;
}

const innerArgs = (): string[] => isSea() ? process.argv.slice(2) : [...process.execArgv, ...process.argv.slice(1)];

export const forwardStdin = (source: Readable, target: Writable, maxBytes = STDIN_FORWARD_MAX_BYTES): void => {
  let forwarded = 0;
  let stopped = false;
  const resume = (): void => { source.resume(); };
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    source.off('data', onData);
    target.off('drain', resume);
    source.pause();
    target.end();
  };
  const onData = (chunk: Buffer): void => {
    const room = maxBytes - forwarded;
    forwarded += chunk.length;
    if (chunk.length >= room) {
      target.write(chunk.subarray(0, room));
      stop();
      return;
    }
    if (!target.write(chunk)) source.pause();
  };
  source.on('data', onData);
  target.on('drain', resume);
  source.once('end', stop);
  source.once('error', stop);
};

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
  child.on('close', () => {
    const collected = Buffer.concat(chunks).toString('utf8');
    finish(size > STDOUT_MAX_BYTES || collected.trim() === '' ? fallbackOutput : collected);
  });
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
  forwardStdin(process.stdin, child.stdin);
};
