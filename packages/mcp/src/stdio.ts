import { z } from 'zod';
import { JSON_RPC_ERRORS, classifyMessage, invalidMessage, rpcError, type JsonRpcId, type JsonRpcOutbound } from './protocol.js';
import type { McpServer } from './server.js';

export interface StdioTransport {
  input: AsyncIterable<string | Uint8Array>;
  write: (line: string) => void | Promise<void>;
}

export interface StdioLimits {
  maxLineLength?: number;
  maxConcurrency?: number;
  requestTimeoutMs?: number;
  maxQueued?: number;
}

const DEFAULT_LIMITS = { maxLineLength: 1_048_576, maxConcurrency: 16, requestTimeoutMs: 120_000, maxQueued: 64 } as const;

const cancelledParamsSchema = z.object({ requestId: z.union([z.string(), z.int()]), reason: z.string().optional() });

type AbortReason = 'cancelled' | 'timeout';

interface Queued {
  message: unknown;
  id: JsonRpcId | undefined;
}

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

const cancelledRequest = (message: unknown): JsonRpcId | undefined => {
  const classified = classifyMessage(message);
  if (classified.kind !== 'notification' || classified.notification.method !== 'notifications/cancelled') return undefined;
  const params = cancelledParamsSchema.safeParse(classified.notification.params);
  return params.success ? params.data.requestId : undefined;
};

const joined = (pieces: readonly Uint8Array[], size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.length;
  }
  return bytes;
};

export const runStdio = async (server: McpServer, transport: StdioTransport, limits: StdioLimits = {}): Promise<void> => {
  const { maxLineLength, maxConcurrency, requestTimeoutMs, maxQueued } = { ...DEFAULT_LIMITS, ...limits };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const pending = new Set<Promise<void>>();
  const inflight = new Map<JsonRpcId, AbortController>();
  const queue: Queued[] = [];
  let active = 0;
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
    const handling = server.handle(message, { signal: controller.signal, notify: send });
    try {
      const outcome = await Promise.race([handling, abortedBy(controller.signal)]);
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
      await handling.catch(() => null);
      clearTimeout(timer);
      if (inflight.get(id) === controller) inflight.delete(id);
    }
  };

  const track = (task: Promise<void>) => {
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };

  const pump = () => {
    while (active < maxConcurrency) {
      const next = queue.shift();
      if (next === undefined) return;
      active += 1;
      track(run(next.message).finally(() => {
        active -= 1;
        pump();
      }));
    }
  };

  const cancel = (id: JsonRpcId) => {
    inflight.get(id)?.abort('cancelled' satisfies AbortReason);
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (queue[index]?.id === id) queue.splice(index, 1);
    }
  };

  const enqueue = (message: unknown) => {
    const classified = classifyMessage(message);
    if (classified.kind === 'invalid') {
      void send(invalidMessage(classified.id));
      return;
    }
    const id = classified.kind === 'request' ? classified.request.id : undefined;
    if (active >= maxConcurrency && queue.length >= maxQueued) {
      if (id !== undefined) void send(rpcError(id, JSON_RPC_ERRORS.internalError, 'Server is busy: too many queued requests', { maxQueued }));
      return;
    }
    queue.push({ message, id });
    pump();
  };

  const handleLine = (raw: string) => {
    const line = raw.trim();
    if (line === '') return;
    const parsed = parseLine(line);
    if (!parsed.ok) {
      void send(rpcError(null, JSON_RPC_ERRORS.parseError, 'Parse error'));
      return;
    }
    const cancelled = cancelledRequest(parsed.message);
    if (cancelled !== undefined) {
      cancel(cancelled);
      return;
    }
    enqueue(parsed.message);
  };

  const oversized = () => {
    void send(rpcError(null, JSON_RPC_ERRORS.invalidRequest, `Message exceeds the ${maxLineLength}-byte limit`));
  };

  let pieces: Uint8Array[] = [];
  let size = 0;
  let discarding = false;
  let carried = '';
  const bytesOf = (chunk: string | Uint8Array): Uint8Array => {
    if (typeof chunk !== 'string') {
      if (carried === '') return chunk;
      const held = encoder.encode(carried);
      carried = '';
      return joined([held, chunk], held.length + chunk.length);
    }
    const text = carried + chunk;
    const last = text.charCodeAt(text.length - 1);
    carried = last >= 0xd800 && last <= 0xdbff ? text.slice(-1) : '';
    return encoder.encode(carried === '' ? text : text.slice(0, -1));
  };
  const consume = (chunk: string | Uint8Array) => {
    let bytes = bytesOf(chunk);
    let newline = bytes.indexOf(0x0a);
    while (newline !== -1) {
      const head = bytes.subarray(0, newline);
      if (discarding) discarding = false;
      else if (size + head.length > maxLineLength) oversized();
      else handleLine(decoder.decode(joined([...pieces, head], size + head.length)));
      pieces = [];
      size = 0;
      bytes = bytes.subarray(newline + 1);
      newline = bytes.indexOf(0x0a);
    }
    if (discarding || bytes.length === 0) return;
    pieces.push(bytes.slice());
    size += bytes.length;
    if (size > maxLineLength) {
      oversized();
      discarding = true;
      pieces = [];
      size = 0;
    }
  };
  for await (const chunk of transport.input) consume(chunk);
  if (carried !== '') consume(new Uint8Array(0));
  if (!discarding) handleLine(decoder.decode(joined(pieces, size)));
  while (pending.size > 0) await Promise.all(pending);
  await writing;
};
