import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import type { Writable } from 'node:stream';

import { z } from 'zod';

import { flushHookQueue, runHook, type HookDeps } from './hook.js';

const LINE_MAX_BYTES = 1024 * 1024;
const FINAL_FLUSH_MS = 5000;
const SHUTDOWN_GRACE_MS = 2000;
const DRAIN_GRACE_MS = 200;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM'] as const;
const RESUME_LOOKAHEAD = 3;
const LINEAGE_KEYS = [
  'forked_from_id', 'forkedFromId', 'forked_from_thread_id', 'forkedFromThreadId', 'parent_thread_id', 'parentThreadId',
  'root_session_id', 'rootSessionId', 'parent_session_id', 'parentSessionId',
] as const;
const FORK_KEYS: readonly string[] = LINEAGE_KEYS.slice(0, 6);

type WrapHookEvent = 'SessionStart' | 'Stop' | 'StopFailure' | 'Interrupt' | 'SessionEnd';

export interface WrapRequest {
  command: string;
  args: readonly string[];
  outboxDir: string;
  budgetMs: number;
  origin?: string | undefined;
  workspace?: string | undefined;
  finalFlushMs?: number | undefined;
}

export interface WrapDeps extends Omit<HookDeps, 'readStdin'> {
  stdout: Writable;
  stderr: Writable;
  signals?: NodeJS.EventEmitter;
  stdinIsTTY?: boolean;
  shutdownGraceMs?: number;
  drainGraceMs?: number;
}

const codexEventSchema = z.looseObject({ type: z.string() });
const threadStartedSchema = z.looseObject({ thread_id: z.string().min(1) });
const errorSchema = z.object({ error: z.unknown() });
const lineageValueSchema = z.string().min(1);
const nestedThreadSchema = z.record(z.string(), z.unknown());

const parseLine = (line: string): z.infer<typeof codexEventSchema> | null => {
  try {
    const parsed = codexEventSchema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const failureOf = (event: Record<string, unknown>): unknown => {
  const nested = errorSchema.safeParse(event);
  return nested.success && nested.data.error !== undefined && nested.data.error !== null ? nested.data.error : event['message'] ?? 'failed';
};

const lineageOf = (event: Record<string, unknown>): Record<string, unknown> => {
  const fields: Record<string, unknown> = {};
  for (const key of LINEAGE_KEYS) {
    const value = lineageValueSchema.safeParse(event[key]);
    if (value.success) fields[key] = value.data;
  }
  const thread = nestedThreadSchema.safeParse(event['thread']);
  return thread.success ? { ...fields, thread: thread.data } : fields;
};

const invokesResume = (args: readonly string[]): boolean =>
  args.filter((arg) => !arg.startsWith('-')).slice(0, RESUME_LOOKAHEAD).includes('resume');

const signalExitCode = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

export const runWrap = (request: WrapRequest, deps: WrapDeps): Promise<number> => new Promise((resolveExit) => {
  const monotonic = deps.monotonic ?? (() => performance.now());
  const finalFlushMs = request.finalFlushMs ?? FINAL_FLUSH_MS;
  const background = new AbortController();
  const final = new AbortController();
  let threadId: string | null = null;
  let sequence = 0;
  let failed = false;
  let lastError: unknown;
  let interrupted: NodeJS.Signals | null = null;
  let closing = false;
  let chain: Promise<void> = Promise.resolve();
  let flushing: Promise<void> | null = null;
  let again = false;

  const backgroundFlush = (): void => {
    if (closing) return;
    if (flushing !== null) {
      again = true;
      return;
    }
    flushing = (async () => {
      do {
        again = false;
        await chain;
        if (closing) return;
        try {
          await flushHookQueue({ outboxDir: request.outboxDir, budgetMs: request.budgetMs, signal: background.signal }, deps);
        } catch {
          return;
        }
      } while (again && !closing);
    })().finally(() => {
      flushing = null;
    });
  };

  const record = (event: WrapHookEvent, extra: Record<string, unknown> = {}): void => {
    if (threadId === null) return;
    sequence += 1;
    const payload = { session_id: threadId, thread_id: threadId, cwd: deps.cwd, wrap_sequence: sequence, ...extra };
    chain = chain.then(async () => {
      try {
        await runHook({
          harness: 'codex', event, outboxDir: request.outboxDir, budgetMs: request.budgetMs, origin: request.origin, workspace: request.workspace,
          signal: final.signal, flush: false,
        }, { ...deps, readStdin: async () => JSON.stringify(payload) });
      } catch {
        return;
      }
    });
    backgroundFlush();
  };

  const onEvent = (event: z.infer<typeof codexEventSchema>): void => {
    switch (event.type) {
      case 'thread.started': {
        const started = threadStartedSchema.safeParse(event);
        if (!started.success || threadId !== null) return;
        threadId = started.data.thread_id;
        const lineage = lineageOf(started.data);
        const forked = FORK_KEYS.some((key) => key in lineage);
        record('SessionStart', { ...lineage, source: invokesResume(request.args) ? 'resume' : forked ? 'fork' : 'startup' });
        return;
      }
      case 'turn.started':
        lastError = undefined;
        record('Stop');
        return;
      case 'turn.completed':
        lastError = undefined;
        failed = false;
        record('Stop');
        return;
      case 'turn.failed':
        failed = true;
        record('StopFailure', { error: failureOf(event) });
        return;
      case 'error':
        lastError = failureOf(event);
        return;
      default:
        return;
    }
  };

  const decoder = new StringDecoder('utf8');
  let pending = '';
  let overflow = false;
  const consume = (text: string): void => {
    const lines = `${pending}${text}`.split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!overflow && Buffer.byteLength(line) <= LINE_MAX_BYTES) {
        const event = parseLine(line);
        if (event !== null) onEvent(event);
      }
      overflow = false;
    }
    if (Buffer.byteLength(pending) > LINE_MAX_BYTES) {
      pending = '';
      overflow = true;
    }
  };

  const ownGroup = process.platform !== 'win32' && !(deps.stdinIsTTY ?? Boolean(process.stdin.isTTY));
  const child = spawn(request.command, [...request.args], {
    cwd: deps.cwd, env: { ...deps.env }, stdio: ['inherit', 'pipe', 'inherit'], detached: ownGroup,
  });
  const signalChild = (signal: NodeJS.Signals): void => {
    if (ownGroup && child.pid !== undefined) {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch {
        child.kill(signal);
        return;
      }
    }
    child.kill(signal);
  };

  let exitStatus: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  let finished = false;
  let killTimer: NodeJS.Timeout | null = null;
  let drainTimer: NodeJS.Timeout | null = null;
  const clearTimers = (): void => {
    if (killTimer !== null) clearTimeout(killTimer);
    if (drainTimer !== null) clearTimeout(drainTimer);
    killTimer = null;
    drainTimer = null;
  };

  const signals = deps.signals ?? process;
  const forward = (signal: NodeJS.Signals): void => {
    interrupted = signal;
    signalChild(signal);
    if (killTimer !== null || exitStatus !== null) return;
    killTimer = setTimeout(() => {
      signalChild('SIGKILL');
      child.stdout.destroy();
    }, deps.shutdownGraceMs ?? SHUTDOWN_GRACE_MS);
  };
  const handlers = FORWARDED_SIGNALS.map((signal) => [signal, () => forward(signal)] as const);
  for (const [signal, handler] of handlers) signals.on(signal, handler);
  const detach = (): void => {
    for (const [signal, handler] of handlers) signals.off(signal, handler);
  };

  child.stdout.on('data', (chunk: Buffer) => {
    if (!deps.stdout.write(chunk)) {
      child.stdout.pause();
      deps.stdout.once('drain', () => child.stdout.resume());
    }
    consume(decoder.write(chunk));
  });

  const finish = async (exitCode: number): Promise<void> => {
    closing = true;
    detach();
    clearTimers();
    background.abort();
    const started = monotonic();
    const timer = setTimeout(() => final.abort(), finalFlushMs);
    try {
      await chain;
      await flushing;
      const remaining = finalFlushMs - (monotonic() - started);
      if (threadId !== null && remaining > 0 && !final.signal.aborted) {
        await flushHookQueue({ outboxDir: request.outboxDir, budgetMs: remaining, signal: final.signal }, deps).catch(() => undefined);
      }
    } finally {
      clearTimeout(timer);
    }
    resolveExit(exitCode);
  };

  const settle = (fallback: { code: number | null; signal: NodeJS.Signals | null } = { code: null, signal: null }): void => {
    if (finished) return;
    finished = true;
    clearTimers();
    consume(`${decoder.end()}\n`);
    const { code, signal } = exitStatus ?? fallback;
    const exitCode = code ?? (signal === null ? 1 : signalExitCode(signal));
    if (interrupted !== null || signal === 'SIGINT' || signal === 'SIGTERM') record('Interrupt');
    else if (exitCode !== 0 && !failed) record('StopFailure', { error: lastError ?? { code: 'exit', status: exitCode } });
    record('SessionEnd', { reason: 'exit' });
    void finish(exitCode);
  };

  child.once('error', (error) => {
    if (finished) return;
    finished = true;
    clearTimers();
    deps.stderr.write(`taskoid wrap: cannot start ${request.command}: ${error.message}\n`);
    void finish(127);
  });

  child.once('exit', (code, signal) => {
    exitStatus = { code, signal };
    if (finished) return;
    drainTimer = setTimeout(() => {
      signalChild('SIGTERM');
      child.stdout.destroy();
      settle();
    }, deps.drainGraceMs ?? DRAIN_GRACE_MS);
  });

  child.once('close', (code, signal) => {
    settle({ code, signal });
  });
});
