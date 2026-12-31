import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

import { isGroupAlive } from './process-group.js';
import { osCode } from './safe-file.js';

const MAX_STDOUT_BYTES = 32 * 1024 * 1024;
const KILL_GRACE_MS = 1_000;
const REAP_MS = 1_000;
const POLL_MS = 20;
const OWN_GROUP = process.platform !== 'win32';
const TERMINATION_SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

export type CommandOutcome =
  | { kind: 'exited'; stdout: string }
  | { kind: 'unstartable'; missing: boolean; message: string }
  | { kind: 'timeout' }
  | { kind: 'overflow' };

interface CommandRun {
  command: string;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  input: string | null;
  timeoutMs: number;
  signal: AbortSignal | null;
}

interface Running {
  end: () => Promise<void>;
  kill: () => void;
  fail: (error: Error) => void;
}

const running = new Set<Running>();

const killAll = (): void => {
  for (const child of running) child.kill();
};

const onTermination = (signal: NodeJS.Signals): void => {
  const ended = [...running];
  void Promise.all(ended.map((child) => child.end())).then(() => {
    killAll();
    unwatchParent();
    // Without another listener this ends the process before anything is reported.
    process.kill(process.pid, signal);
    for (const child of ended) child.fail(new Error(`Interrupted by ${signal}`));
  });
};

const watchParent = (): void => {
  for (const signal of TERMINATION_SIGNALS) process.on(signal, onTermination);
  process.on('exit', killAll);
};

const unwatchParent = (): void => {
  for (const signal of TERMINATION_SIGNALS) process.off(signal, onTermination);
  process.off('exit', killAll);
};

/**
 * Runs one command without a shell and returns only after it ended. The command
 * leads its own process group, because a launcher such as `ztab` starts further
 * processes that a signal to the launcher alone would leave running.
 */
export const runCommand = (run: CommandRun): Promise<CommandOutcome> => new Promise((resolve, reject) => {
  const { signal } = run;
  signal?.throwIfAborted();
  const child = spawn(run.command, [...run.args], { stdio: ['pipe', 'pipe', 'inherit'], shell: false, detached: OWN_GROUP, env: run.env });
  const { pid } = child;
  const exited = new Promise<void>((done) => { child.once('exit', () => done()); });
  const send = (name: NodeJS.Signals): void => {
    if (pid === undefined) return;
    try {
      if (OWN_GROUP) process.kill(-pid, name);
      else child.kill(name);
    } catch (error) {
      if (osCode(error) !== 'ESRCH') child.kill(name);
    }
  };
  const isAlive = (): boolean => pid !== undefined && (OWN_GROUP ? isGroupAlive(pid) : child.exitCode === null && child.signalCode === null);

  let ending: Promise<void> | null = null;
  const terminate = async (): Promise<void> => {
    clearTimeout(timer);
    child.stdin.destroy();
    child.stdout.destroy();
    send('SIGTERM');
    const deadline = performance.now() + KILL_GRACE_MS;
    while (isAlive() && performance.now() < deadline) await sleep(POLL_MS);
    if (isAlive()) send('SIGKILL');
    await Promise.race([exited, sleep(REAP_MS, undefined, { ref: false })]);
  };

  const self: Running = {
    end: () => ending ??= terminate(),
    kill: () => { send('SIGKILL'); },
    fail: (error) => { settle(() => { reject(error); }); },
  };
  const settle = (deliver: () => void): void => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    if (running.delete(self) && running.size === 0) unwatchParent();
    deliver();
  };
  const endThen = (deliver: () => void): void => {
    if (ending === null) void self.end().then(() => { settle(deliver); });
  };
  const onAbort = (): void => {
    endThen(() => { reject(signal?.reason instanceof Error ? signal.reason : new Error('The request was cancelled')); });
  };
  const timer = setTimeout(() => {
    endThen(() => { resolve({ kind: 'timeout' }); });
  }, run.timeoutMs);

  if (running.size === 0) watchParent();
  running.add(self);
  signal?.addEventListener('abort', onAbort, { once: true });

  child.on('error', (error) => {
    if (pid === undefined) settle(() => { resolve({ kind: 'unstartable', missing: osCode(error) === 'ENOENT', message: error.message }); });
  });
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_STDOUT_BYTES) endThen(() => { resolve({ kind: 'overflow' }); });
    else chunks.push(chunk);
  });
  child.on('close', () => {
    if (pid !== undefined && ending === null) settle(() => { resolve({ kind: 'exited', stdout: Buffer.concat(chunks).toString('utf8') }); });
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(run.input ?? '');
});
