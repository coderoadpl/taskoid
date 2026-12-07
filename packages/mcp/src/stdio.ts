import { z } from 'zod';
import { JSON_RPC_ERRORS, classifyMessage, rpcError, type JsonRpcId, type JsonRpcOutbound } from './protocol.js';
import type { McpServer } from './server.js';

export interface StdioTransport {
  input: AsyncIterable<string | Uint8Array>;
  write: (line: string) => void | Promise<void>;
}

export interface StdioLimits {
  maxLineLength?: number;
  maxConcurrency?: number;
  requestTimeoutMs?: number;
}

const DEFAULT_LIMITS = { maxLineLength: 1_048_576, maxConcurrency: 16, requestTimeoutMs: 120_000 } as const;

const cancelledSchema = z.object({
  method: z.literal('notifications/cancelled'), params: z.object({ requestId: z.union([z.string(), z.int()]) }),
});

type AbortReason = 'cancelled' | 'timeout';

const parseLine = (line: string): { ok: true; message: unknown } | { ok: false } => {
  try {
    return { ok: true, message: JSON.parse(line) };
  } catch {
    return { ok: false };
  }
};

const abortedBy = (signal: AbortSignal) => new Promise<'aborted'>((resolve) => {
  signal.addEventListener('abort', () => resolve('aborted'), { once: true });
});

export const runStdio = async (server: McpServer, transport: StdioTransport, limits: StdioLimits = {}): Promise<void> => {
  const { maxLineLength, maxConcurrency, requestTimeoutMs } = { ...DEFAULT_LIMITS, ...limits };
  const decoder = new TextDecoder();
  const pending = new Set<Promise<void>>();
  const inflight = new Map<JsonRpcId, AbortController>();
  let writing: Promise<void> = Promise.resolve();

  const send = (message: JsonRpcOutbound | null): Promise<void> => {
    if (message === null) return writing;
    const line = `${JSON.stringify(message)}\n`;
    writing = writing.then(() => transport.write(line)).catch(() => undefined);
    return writing;
  };

  const run = async (message: unknown) => {
    const classified = classifyMessage(message);
    if (classified.kind !== 'request') {
      await send(await server.handle(message).catch(() => rpcError(null, JSON_RPC_ERRORS.internalError, 'Internal error')));
      return;
    }
    const { id } = classified.request;
    const controller = new AbortController();
    inflight.set(id, controller);
    const timer = setTimeout(() => controller.abort('timeout' satisfies AbortReason), requestTimeoutMs);
    try {
      const outcome = await Promise.race([server.handle(message, { signal: controller.signal, notify: send }), abortedBy(controller.signal)]);
      if (outcome === 'aborted' || controller.signal.aborted) {
        if (controller.signal.reason === 'timeout') {
          await send(rpcError(id, JSON_RPC_ERRORS.internalError, 'Request timed out', { timeoutMs: requestTimeoutMs }));
        }
        return;
      }
      await send(outcome);
    } catch {
      await send(rpcError(id, JSON_RPC_ERRORS.internalError, 'Internal error'));
    } finally {
      clearTimeout(timer);
      if (inflight.get(id) === controller) inflight.delete(id);
    }
  };

  const track = (task: Promise<void>) => {
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };

  const handleLine = async (raw: string) => {
    const line = raw.trim();
    if (line === '') return;
    const parsed = parseLine(line);
    if (!parsed.ok) {
      await send(rpcError(null, JSON_RPC_ERRORS.parseError, 'Parse error'));
      return;
    }
    const cancel = cancelledSchema.safeParse(parsed.message);
    if (cancel.success) {
      inflight.get(cancel.data.params.requestId)?.abort('cancelled' satisfies AbortReason);
      return;
    }
    while (pending.size >= maxConcurrency) await Promise.race(pending);
    track(run(parsed.message));
  };

  const oversized = () => send(rpcError(null, JSON_RPC_ERRORS.invalidRequest, `Message exceeds the ${maxLineLength}-character limit`));

  let buffer = '';
  let discarding = false;
  for await (const chunk of transport.input) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (discarding) discarding = false;
      else if (line.length > maxLineLength) await oversized();
      else await handleLine(line);
      newline = buffer.indexOf('\n');
    }
    if (buffer.length > maxLineLength) {
      if (!discarding) await oversized();
      discarding = true;
      buffer = '';
    }
  }
  buffer += decoder.decode();
  if (!discarding) await handleLine(buffer);
  await Promise.all(pending);
  await writing;
};
