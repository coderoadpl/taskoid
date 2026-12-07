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

const cancelledParamsSchema = z.object({ requestId: z.union([z.string(), z.int()]) });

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
  const { maxLineLength, maxConcurrency, requestTimeoutMs } = { ...DEFAULT_LIMITS, ...limits };
  const encoder = new TextEncoder();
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

  const handleLine = async (raw: string) => {
    const line = raw.trim();
    if (line === '') return;
    const parsed = parseLine(line);
    if (!parsed.ok) {
      await send(rpcError(null, JSON_RPC_ERRORS.parseError, 'Parse error'));
      return;
    }
    const cancelled = cancelledRequest(parsed.message);
    if (cancelled !== undefined) {
      inflight.get(cancelled)?.abort('cancelled' satisfies AbortReason);
      return;
    }
    while (pending.size >= maxConcurrency) await Promise.race(pending);
    track(run(parsed.message));
  };

  const oversized = () => send(rpcError(null, JSON_RPC_ERRORS.invalidRequest, `Message exceeds the ${maxLineLength}-byte limit`));

  let pieces: Uint8Array[] = [];
  let size = 0;
  let discarding = false;
  for await (const chunk of transport.input) {
    let bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
    let newline = bytes.indexOf(0x0a);
    while (newline !== -1) {
      const head = bytes.subarray(0, newline);
      if (discarding) discarding = false;
      else if (size + head.length > maxLineLength) await oversized();
      else await handleLine(decoder.decode(joined([...pieces, head], size + head.length)));
      pieces = [];
      size = 0;
      bytes = bytes.subarray(newline + 1);
      newline = bytes.indexOf(0x0a);
    }
    if (discarding || bytes.length === 0) continue;
    pieces.push(bytes.slice());
    size += bytes.length;
    if (size > maxLineLength) {
      await oversized();
      discarding = true;
      pieces = [];
      size = 0;
    }
  }
  if (!discarding) await handleLine(decoder.decode(joined(pieces, size)));
  await Promise.all(pending);
  await writing;
};
