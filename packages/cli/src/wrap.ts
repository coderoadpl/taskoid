import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import type { Writable } from 'node:stream';

import { z } from 'zod';

import { runHook, type HookDeps } from './hook.js';

const LINE_MAX_BYTES = 1024 * 1024;
const FINAL_FLUSH_MS = 5000;
const FORWARDED_SIGNALS = ['SIGINT', 'SIGTERM'] as const;

type WrapHookEvent = 'SessionStart' | 'Stop' | 'StopFailure' | 'Interrupt' | 'SessionEnd';

export interface WrapRequest {
  command: string;
  args: readonly string[];
  outboxDir: string;
  budgetMs: number;
  origin?: string | undefined;
  workspace?: string | undefined;
}

export interface WrapDeps extends Omit<HookDeps, 'readStdin'> {
  stdout: Writable;
  stderr: Writable;
  signals?: NodeJS.EventEmitter;
}

const codexEventSchema = z.looseObject({ type: z.string() });
const threadStartedSchema = z.object({ thread_id: z.string().min(1) });
const errorSchema = z.object({ error: z.unknown() });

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

const signalExitCode = (signal: NodeJS.Signals): number => 128 + constants.signals[signal];

export const runWrap = (request: WrapRequest, deps: WrapDeps): Promise<number> => new Promise((resolveExit) => {
  let threadId: string | null = null;
  let sequence = 0;
  let failed = false;
  let lastError: unknown;
  let interrupted: NodeJS.Signals | null = null;
  let chain: Promise<void> = Promise.resolve();

  const record = (event: WrapHookEvent, extra: Record<string, unknown> = {}): void => {
    if (threadId === null) return;
    sequence += 1;
    const payload = { session_id: threadId, thread_id: threadId, cwd: deps.cwd, wrap_sequence: sequence, ...extra };
    chain = chain.then(async () => {
      try {
        await runHook({
          harness: 'codex', event, outboxDir: request.outboxDir, budgetMs: request.budgetMs, origin: request.origin, workspace: request.workspace,
        }, { ...deps, readStdin: async () => JSON.stringify(payload) });
      } catch {
        return;
      }
    });
  };

  const onEvent = (event: z.infer<typeof codexEventSchema>): void => {
    switch (event.type) {
      case 'thread.started': {
        const started = threadStartedSchema.safeParse(event);
        if (!started.success || threadId !== null) return;
        threadId = started.data.thread_id;
        record('SessionStart', { source: 'startup' });
        return;
      }
      case 'turn.started':
      case 'turn.completed':
        lastError = undefined;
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

  const child = spawn(request.command, [...request.args], { cwd: deps.cwd, env: { ...deps.env }, stdio: ['inherit', 'pipe', 'inherit'] });
  const signals = deps.signals ?? process;
  const forward = (signal: NodeJS.Signals) => {
    interrupted = signal;
    child.kill(signal);
  };
  const handlers = FORWARDED_SIGNALS.map((signal) => [signal, () => forward(signal)] as const);
  for (const [signal, handler] of handlers) signals.on(signal, handler);
  const detach = () => {
    for (const [signal, handler] of handlers) signals.off(signal, handler);
  };

  child.stdout.on('data', (chunk: Buffer) => {
    if (!deps.stdout.write(chunk)) {
      child.stdout.pause();
      deps.stdout.once('drain', () => child.stdout.resume());
    }
    consume(decoder.write(chunk));
  });

  const finish = async (exitCode: number) => {
    detach();
    const settled = new Promise<void>((done) => {
      const timer = setTimeout(done, FINAL_FLUSH_MS);
      timer.unref();
      void chain.then(() => {
        clearTimeout(timer);
        done();
      });
    });
    await settled;
    resolveExit(exitCode);
  };

  child.once('error', (error) => {
    deps.stderr.write(`taskoid wrap: cannot start ${request.command}: ${error.message}\n`);
    void finish(127);
  });

  child.once('close', (code, signal) => {
    consume(`${decoder.end()}\n`);
    const exitCode = code ?? (signal === null ? 1 : signalExitCode(signal));
    record('SessionEnd', { reason: 'exit' });
    if (interrupted !== null || signal === 'SIGINT' || signal === 'SIGTERM') record('Interrupt');
    else if (exitCode !== 0 && !failed) record('StopFailure', { error: lastError ?? { code: 'exit', status: exitCode } });
    void finish(exitCode);
  });
});
