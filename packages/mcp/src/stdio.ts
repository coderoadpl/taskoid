import { z } from 'zod';
import { createCloseRace } from './close-race.js';
import { JSON_RPC_ERRORS, classifyMessage, invalidMessage, rpcError, type JsonRpcId, type JsonRpcOutbound } from './protocol.js';
import type { McpServer } from './server.js';

export interface StdioTransport {
  input: AsyncIterable<string | Uint8Array>;
  write: (line: string) => void | Promise<void>;
  close?: () => void | Promise<void>;
}

export interface StdioLimits {
  maxLineLength?: number;
  maxConcurrency?: number;
  requestTimeoutMs?: number;
  maxQueued?: number;
  maxOutboundBytes?: number;
  closeTimeoutMs?: number;
}

const DEFAULT_LIMITS = { maxLineLength: 1_048_576, maxConcurrency: 16, requestTimeoutMs: 120_000, maxQueued: 64, maxOutboundBytes: 4_194_304, closeTimeoutMs: 1_000 } as const;

const cancelledParamsSchema = z.object({ requestId: z.union([z.string(), z.int()]), reason: z.string().optional() });

type AbortReason = 'cancelled' | 'timeout' | 'closed';

interface Queued {
  message: unknown;
  id: JsonRpcId | undefined;
}

interface Outbound {
  line: string;
  bytes: number;
  settle: () => void;
}

const parseLine = (line: string): { ok: true; message: unknown } | { ok: false } => {
  try {
    return { ok: true, message: JSON.parse(line) };
  } catch {
    return { ok: false };
  }
};

const abortedBy = (signal: AbortSignal): Promise<'aborted'> => {
  if (signal.aborted) return Promise.resolve('aborted');
  return new Promise<'aborted'>((resolve) => {
    signal.addEventListener('abort', () => resolve('aborted'), { once: true });
  });
};

const quietly = (action: () => unknown) => {
  try {
    void Promise.resolve(action()).catch(() => undefined);
  } catch {
    return;
  }
};

const settledWithin = async (work: Promise<unknown>, ms: number) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([work, new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); })]);
  } finally {
    clearTimeout(timer);
  }
};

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
  const { maxLineLength, maxConcurrency, requestTimeoutMs, maxQueued, maxOutboundBytes, closeTimeoutMs } = { ...DEFAULT_LIMITS, ...limits };
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const pending = new Set<Promise<void>>();
  const inflight = new Map<JsonRpcId, Set<AbortController>>();
  const queue: Queued[] = [];
  const outbound: Outbound[] = [];
  let active = 0;
  let outboundBytes = 0;
  let draining = false;
  let drainPromise: Promise<void> = Promise.resolve();
  let activeSendSettle: (() => void) | undefined;
  let closed = false;
  const closing = createCloseRace();
  const iterator = transport.input[Symbol.asyncIterator]();

  const closeTransport = () => {
    if (closed) return;
    closed = true;
    for (const entry of outbound.splice(0)) {
      outboundBytes -= entry.bytes;
      entry.settle();
    }
    activeSendSettle?.();
    queue.splice(0);
    for (const controllers of inflight.values()) {
      for (const controller of controllers) controller.abort('closed' satisfies AbortReason);
    }
    closing.close();
    quietly(() => iterator.return?.());
    quietly(() => transport.close?.());
  };

  const drain = async () => {
    draining = true;
    while (!closed) {
      const next = outbound.shift();
      if (next === undefined) break;
      activeSendSettle = next.settle;
      await Promise.resolve().then(() => (closed ? undefined : transport.write(next.line))).catch(() => undefined);
      activeSendSettle = undefined;
      outboundBytes -= next.bytes;
      next.settle();
    }
    draining = false;
  };

  const send = (message: JsonRpcOutbound | null): Promise<void> => {
    if (message === null || closed) return Promise.resolve();
    const line = `${JSON.stringify(message)}\n`;
    const bytes = encoder.encode(line).length;
    if (outboundBytes + bytes > maxOutboundBytes) {
      closeTransport();
      return Promise.resolve();
    }
    return new Promise<void>((settle) => {
      outbound.push({ line, bytes, settle: () => settle() });
      outboundBytes += bytes;
      if (!draining) drainPromise = drain();
    });
  };

  const run = async (message: unknown) => {
    const classified = classifyMessage(message);
    if (classified.kind !== 'request') {
      await send(await server.handle(message).catch(() => rpcError(null, JSON_RPC_ERRORS.internalError, 'Internal error')));
      return;
    }
    const { id } = classified.request;
    const controller = new AbortController();
    const controllers = inflight.get(id) ?? new Set<AbortController>();
    controllers.add(controller);
    inflight.set(id, controllers);
    const timer = setTimeout(() => controller.abort('timeout' satisfies AbortReason), requestTimeoutMs);
    let handling: ReturnType<McpServer['handle']> = Promise.resolve(null);
    try {
      handling = server.handle(message, { signal: controller.signal, notify: send });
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
      clearTimeout(timer);
      controllers.delete(controller);
      if (controllers.size === 0) inflight.delete(id);
      await handling.catch(() => null);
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
    for (const controller of inflight.get(id) ?? []) controller.abort('cancelled' satisfies AbortReason);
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
      if (closed) return;
      const head = bytes.subarray(0, newline);
      if (discarding) discarding = false;
      else if (size + head.length > maxLineLength) oversized();
      else handleLine(decoder.decode(joined([...pieces, head], size + head.length)));
      pieces = [];
      size = 0;
      bytes = bytes.subarray(newline + 1);
      newline = bytes.indexOf(0x0a);
    }
    if (closed || discarding || bytes.length === 0) return;
    pieces.push(bytes.slice());
    size += bytes.length;
    if (size > maxLineLength) {
      oversized();
      discarding = true;
      pieces = [];
      size = 0;
    }
  };
  while (!closed) {
    const next = await closing.race(iterator.next());
    if (next === 'closed' || next.done === true) break;
    consume(next.value);
  }
  if (!closed) {
    if (carried !== '') consume(new Uint8Array(0));
    if (!closed && !discarding) handleLine(decoder.decode(joined(pieces, size)));
  }
  while (!closed && (pending.size > 0 || draining || outbound.length > 0)) {
    await closing.race(Promise.all([...pending, drainPromise]));
  }
  if (pending.size > 0) await settledWithin(Promise.all(pending), closeTimeoutMs);
};
