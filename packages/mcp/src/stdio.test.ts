import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ok } from '@taskoid/domain';

import { createMcpApi } from './api.js';
import { resilientFetch } from './fetch.js';
import { createMcpServer, type McpServer } from './server.js';
import { runStdio } from './stdio.js';

const lineSchema = z.object({
  id: z.union([z.string(), z.number(), z.null()]),
  result: z.looseObject({ isError: z.boolean().optional(), structuredContent: z.looseObject({ ok: z.boolean(), error: z.looseObject({ code: z.string() }).optional() }).optional() }).optional(),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional(),
});

const refused = () => new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:46317') });

const flakyApi = () => {
  let up = false;
  const fetchImpl: typeof fetch = async () => {
    if (!up) throw refused();
    return new Response(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, start: () => { up = true; } };
};

const lines = (...messages: unknown[]) => messages.map((message) => `${JSON.stringify(message)}\n`);
const call = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } });
const ping = (id: number | string) => ({ jsonrpc: '2.0', id, method: 'ping' });

async function* paced<T>(chunks: T[], between: () => Promise<void>) {
  for (const chunk of chunks) {
    yield chunk;
    await between();
  }
}

const collector = () => {
  const out: string[] = [];
  return { out, write: (line: string) => { out.push(line); }, replies: () => out.map((line) => lineSchema.parse(JSON.parse(line))) };
};

const stalledServer = (onSignal: (signal: AbortSignal | undefined) => void = () => undefined): McpServer & { started: number; peak: number } => {
  let active = 0;
  const state = {
    started: 0,
    peak: 0,
    handle: async (message: unknown, options?: { signal?: AbortSignal }) => {
      const id = z.object({ id: z.union([z.string(), z.number()]) }).safeParse(message);
      if (!id.success) return null;
      state.started += 1;
      active += 1;
      state.peak = Math.max(state.peak, active);
      onSignal(options?.signal);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
      return { jsonrpc: '2.0' as const, id: id.data.id, result: {} };
    },
  };
  return state;
};

const gatedServer = () => {
  const signals = new Map<unknown, AbortSignal | undefined>();
  const waiting: (() => void)[] = [];
  let open = false;
  const server: McpServer = {
    handle: async (message, options) => {
      const id = z.object({ id: z.union([z.string(), z.number()]) }).parse(message).id;
      signals.set(id, options?.signal);
      await new Promise<void>((resolve) => {
        if (open) resolve();
        waiting.push(resolve);
        options?.signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      return { jsonrpc: '2.0', id, result: {} };
    },
  };
  const release = () => {
    open = true;
    for (const resolve of waiting.splice(0)) resolve();
  };
  return { server, signals, release };
};

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const noisyServer = (onSignal: (signal: AbortSignal | undefined) => void = () => undefined): McpServer => ({
  handle: async (message, options) => {
    const id = z.object({ id: z.number() }).parse(message).id;
    onSignal(options?.signal);
    const aborted = new Promise<void>((resolve) => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
    await tick();
    const note = { jsonrpc: '2.0' as const, method: 'notifications/message', params: { data: 'x'.repeat(200) } };
    void options?.notify?.(note);
    void options?.notify?.(note);
    await aborted;
    return { jsonrpc: '2.0', id, result: {} };
  },
});

describe('stdio transport', () => {
  it('survives ECONNREFUSED as an unavailable result and recovers once the API is up', async () => {
    const api = flakyApi();
    const server = createMcpServer({
      connect: async () => ok(createMcpApi({ baseUrl: 'http://127.0.0.1:46317', fetchImpl: resilientFetch(api.fetchImpl), headers: () => ({}) })),
    });
    const sink = collector();
    let step = 0;
    const between = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      step += 1;
      if (step === 1) api.start();
    };
    await runStdio(server, { input: paced(lines(call(1), call(2)), between), write: sink.write });
    const replies = sink.replies();
    expect(replies.find((reply) => reply.id === 1)?.result).toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: 'unavailable' } } });
    expect(replies.find((reply) => reply.id === 2)?.result).toMatchObject({ structuredContent: { ok: true } });
    expect(sink.out.every((line) => line.endsWith('\n') && !line.slice(0, -1).includes('\n'))).toBe(true);
  });

  it('reassembles split lines, answers parse errors and stays silent for notifications', async () => {
    const server = createMcpServer({ connect: async () => ok(createMcpApi({ baseUrl: 'http://x.test', fetchImpl: fetch, headers: () => ({}) })) });
    const sink = collector();
    const encoder = new TextEncoder();
    const first = JSON.stringify(ping('a'));
    const input = [
      encoder.encode(first.slice(0, 10)), encoder.encode(`${first.slice(10)}\n{not json}\n`),
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n\n`,
      JSON.stringify(ping('b')),
    ];
    await runStdio(server, { input: paced(input, async () => undefined), write: sink.write });
    const replies: unknown[] = sink.out.map((line) => JSON.parse(line));
    expect(replies).toHaveLength(3);
    expect(replies).toContainEqual({ jsonrpc: '2.0', id: 'a', result: {} });
    expect(replies).toContainEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    expect(replies).toContainEqual({ jsonrpc: '2.0', id: 'b', result: {} });
  });

  it('rejects an oversized line once, discards its remainder and keeps serving', async () => {
    const sink = collector();
    const server = stalledServer();
    const input = ['x'.repeat(60), 'x'.repeat(60), `tail\n${JSON.stringify(ping(1))}\n`];
    await runStdio(server, { input: paced(input, async () => undefined), write: sink.write }, { maxLineLength: 100 });
    const replies = sink.replies();
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({ id: null, error: { code: -32600 } });
    expect(replies[1]).toMatchObject({ id: 1 });
  });

  it('measures the line limit in UTF-8 bytes, not UTF-16 units', async () => {
    const sink = collector();
    const wide = 'ł'.repeat(60);
    expect(wide.length).toBeLessThan(100);
    await runStdio(stalledServer(), { input: paced([`${wide}\n`, ...lines(ping(1))], async () => undefined), write: sink.write }, { maxLineLength: 100 });
    const replies = sink.replies();
    expect(replies).toHaveLength(2);
    expect(replies[0]).toMatchObject({ id: null, error: { code: -32600, message: 'Message exceeds the 100-byte limit' } });
    expect(replies[1]).toMatchObject({ id: 1 });
  });

  it('keeps multi-byte characters intact across chunk boundaries', async () => {
    const sink = collector();
    const bytes = new TextEncoder().encode(`${JSON.stringify({ ...ping('żółw'), params: { note: 'zażółć' } })}\n`);
    const replies: string[] = [];
    const echo: McpServer = { handle: async (message) => { replies.push(JSON.stringify(message)); return null; } };
    const split = bytes.findIndex((byte) => byte >= 0x80) + 1;
    await runStdio(echo, { input: paced([bytes.slice(0, split), bytes.slice(split)], async () => undefined), write: sink.write });
    expect(replies).toEqual([JSON.stringify({ ...ping('żółw'), params: { note: 'zażółć' } })]);
  });

  it('ignores a malformed cancellation instead of aborting the request', async () => {
    const sink = collector();
    const signals: (AbortSignal | undefined)[] = [];
    const server = stalledServer((signal) => signals.push(signal));
    const withoutVersion = { method: 'notifications/cancelled', params: { requestId: 1 } };
    const withId = { jsonrpc: '2.0', id: 9, method: 'notifications/cancelled', params: { requestId: 1 } };
    const badParams = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1.5 } };
    await runStdio(server, { input: paced(lines(ping(1), withoutVersion, withId, badParams), async () => undefined), write: sink.write });
    expect(signals[0]?.aborted).toBe(false);
    expect(sink.replies().map((reply) => reply.id)).toContain(1);
  });

  it('ignores a cancellation whose reason is not a string', async () => {
    const sink = collector();
    const signals: (AbortSignal | undefined)[] = [];
    const server = stalledServer((signal) => signals.push(signal));
    const numericReason = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1, reason: 42 } };
    await runStdio(server, { input: paced(lines(ping(1), numericReason), async () => undefined), write: sink.write });
    expect(signals[0]?.aborted).toBe(false);
    expect(sink.replies().map((reply) => reply.id)).toEqual([1]);
  });

  it('keeps a surrogate pair intact when a string chunk ends on its high half', async () => {
    const sink = collector();
    const text = `${JSON.stringify({ ...ping('turtle'), params: { note: 'a🐢b' } })}\n`;
    const split = text.indexOf('🐢') + 1;
    const replies: string[] = [];
    const echo: McpServer = { handle: async (message) => { replies.push(JSON.stringify(message)); return null; } };
    await runStdio(echo, { input: paced([text.slice(0, split), text.slice(split)], async () => undefined), write: sink.write });
    expect(replies).toEqual([JSON.stringify({ ...ping('turtle'), params: { note: 'a🐢b' } })]);
  });

  it('keeps reading while every slot is busy, so a cancellation reaches an in-flight request at once', async () => {
    const sink = collector();
    const gated = gatedServer();
    const fallback = setTimeout(gated.release, 500);
    const busy = Array.from({ length: 16 }, (_, index) => ping(index + 1));
    const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3, reason: 'user' } };
    const input = lines(...busy, ping(17), cancel);
    let observed: boolean | undefined;
    let pulled = 0;
    await runStdio(gated.server, {
      input: paced(input, async () => {
        pulled += 1;
        if (pulled !== input.length) return;
        await tick();
        observed = gated.signals.get(3)?.aborted;
        gated.release();
      }),
      write: sink.write,
    });
    clearTimeout(fallback);
    expect(observed).toBe(true);
    expect(sink.replies().map((reply) => reply.id).sort((a, b) => Number(a) - Number(b))).toEqual([1, 2, ...busy.slice(3).map((message) => message.id), 17]);
  });

  it('rejects a request beyond the queue bound with a busy error instead of blocking', async () => {
    const sink = collector();
    const gated = gatedServer();
    const fallback = setTimeout(gated.release, 500);
    const input = lines(ping(1), ping(2), ping(3));
    let busyBeforeRelease: unknown[] = [];
    let pulled = 0;
    await runStdio(gated.server, {
      input: paced(input, async () => {
        pulled += 1;
        if (pulled !== input.length) return;
        await tick();
        busyBeforeRelease = sink.replies();
        gated.release();
      }),
      write: sink.write,
    }, { maxConcurrency: 1, maxQueued: 1 });
    clearTimeout(fallback);
    expect(busyBeforeRelease).toEqual([{ id: 3, error: { code: -32603, message: 'Server is busy: too many queued requests', data: { maxQueued: 1 } } }]);
    expect(sink.replies().map((reply) => reply.id)).toEqual([3, 1, 2]);
  });

  it('keeps reading a cancellation while the busy reply is stuck behind stdout backpressure', async () => {
    const gated = gatedServer();
    const out: string[] = [];
    let writePending = true;
    let drain = (): void => undefined;
    const drained = new Promise<void>((resolve) => {
      drain = () => {
        writePending = false;
        resolve();
      };
    });
    const fallback = setTimeout(() => {
      drain();
      gated.release();
    }, 500);
    const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } };
    const input = lines(ping(1), ping(2), cancel);
    let observed: { aborted: boolean | undefined; writePending: boolean } | undefined;
    let pulled = 0;
    await runStdio(gated.server, {
      input: paced(input, async () => {
        pulled += 1;
        if (pulled !== input.length) return;
        await tick();
        observed = { aborted: gated.signals.get(1)?.aborted, writePending };
        drain();
      }),
      write: (line) => {
        out.push(line);
        return drained;
      },
    }, { maxConcurrency: 1, maxQueued: 0 });
    clearTimeout(fallback);
    expect(observed).toEqual({ aborted: true, writePending: true });
    expect(out.map((line) => lineSchema.parse(JSON.parse(line)))).toEqual([
      { id: 2, error: { code: -32603, message: 'Server is busy: too many queued requests', data: { maxQueued: 0 } } },
    ]);
  });

  it('shuts down once replies stuck behind a stalled stdout would exceed the outbound byte bound', async () => {
    const gated = gatedServer();
    const out: string[] = [];
    const maxOutboundBytes = 1024;
    const replyBytes = (message: unknown) => new TextEncoder().encode(`${JSON.stringify(message)}\n`).length;
    const floodReplies = (id: number) => [
      { jsonrpc: '2.0', id, error: { code: -32603, message: 'Server is busy: too many queued requests', data: { maxQueued: 1 } } },
      { jsonrpc: '2.0', id: id + 1, error: { code: -32600, message: 'Invalid JSON-RPC message' } },
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Message exceeds the 64-byte limit' } },
    ].reduce((total, reply) => total + replyBytes(reply), 0);
    let pulled = 0;
    async function* flood() {
      yield lines(ping(1), ping(2)).join('');
      for (let id = 100; id < 2100; id += 2) {
        pulled += 1;
        yield [...lines(ping(id), { jsonrpc: '2.0', id: id + 1, method: 42 }), '{not json}\n', `${'x'.repeat(80)}\n`].join('');
      }
    }
    const outcome = await Promise.race([
      runStdio(gated.server, {
        input: flood(),
        write: (line) => {
          out.push(line);
          return new Promise<void>(() => undefined);
        },
      }, { maxConcurrency: 1, maxQueued: 1, maxLineLength: 64, maxOutboundBytes }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    gated.release();
    const accepted = Array.from({ length: pulled - 1 }, (_, index) => floodReplies(100 + index * 2)).reduce((total, bytes) => total + bytes, 0);
    expect(outcome).toBe('finished');
    expect(gated.signals.get(1)?.aborted).toBe(true);
    expect(gated.signals.get(1)?.reason).toBe('closed');
    expect(gated.signals.has(2)).toBe(false);
    expect(accepted).toBeLessThanOrEqual(maxOutboundBytes);
    expect(accepted + floodReplies(100 + (pulled - 1) * 2)).toBeGreaterThan(maxOutboundBytes);
    expect(out).toHaveLength(1);
    expect(out.join('')).not.toContain('timed out');
  });

  it('shuts down on an outbound overflow from a handler while stdin waits for the next chunk', async () => {
    const out: string[] = [];
    let signal: AbortSignal | undefined;
    const noisy = noisyServer((received) => { signal = received; });
    async function* parked() {
      yield lines(ping(1)).join('');
      await new Promise<void>(() => undefined);
    }
    const outcome = await Promise.race([
      runStdio(noisy, {
        input: parked(),
        write: (line) => {
          out.push(line);
          return new Promise<void>(() => undefined);
        },
      }, { maxOutboundBytes: 300 }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    expect(outcome).toBe('finished');
    expect(signal?.reason).toBe('closed');
    expect(out).toEqual([]);
  });

  it('returns within closeTimeoutMs after an overflow while a handler ignores its signal and never settles', async () => {
    let signal: AbortSignal | undefined;
    const stuck: McpServer = {
      handle: (_message, options) => {
        signal = options?.signal;
        const note = { jsonrpc: '2.0' as const, method: 'notifications/message', params: { data: 'x'.repeat(200) } };
        void options?.notify?.(note);
        void options?.notify?.(note);
        return new Promise(() => undefined);
      },
    };
    async function* parked() {
      yield lines(ping(1)).join('');
      await new Promise<void>(() => undefined);
    }
    const started = Date.now();
    const outcome = await Promise.race([
      runStdio(stuck, { input: parked(), write: () => new Promise<void>(() => undefined) }, { maxOutboundBytes: 300, closeTimeoutMs: 50 }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    expect(outcome).toBe('finished');
    expect(signal?.reason).toBe('closed');
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('leaves no request timer behind after a synchronous overflow from a handler that never settles', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const stuck: McpServer = {
        handle: (_message, options) => {
          signal = options?.signal;
          const note = { jsonrpc: '2.0' as const, method: 'notifications/message', params: { data: 'x'.repeat(200) } };
          void options?.notify?.(note);
          void options?.notify?.(note);
          return new Promise(() => undefined);
        },
      };
      async function* parked() {
        yield lines(ping(1)).join('');
        await new Promise<void>(() => undefined);
      }
      let finished = false;
      const running = runStdio(stuck, { input: parked(), write: () => new Promise<void>(() => undefined) }, { maxOutboundBytes: 300, closeTimeoutMs: 50 })
        .then(() => { finished = true; });
      await vi.advanceTimersByTimeAsync(50);
      expect(finished).toBe(true);
      expect(signal?.reason).toBe('closed');
      expect(vi.getTimerCount()).toBe(0);
      await running;
    } finally {
      vi.useRealTimers();
    }
  });

  it('answers a handler that throws synchronously with an internal error and clears its request timer', async () => {
    vi.useFakeTimers();
    try {
      const sink = collector();
      const throwing: McpServer = {
        handle: () => {
          throw new Error('boom');
        },
      };
      const running = runStdio(throwing, { input: paced(lines(ping(1)), async () => undefined), write: sink.write });
      await vi.advanceTimersByTimeAsync(0);
      await running;
      expect(sink.replies()).toMatchObject([{ id: 1, error: { message: 'Internal error' } }]);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still closes the transport when the input iterator throws on return, and swallows a rejected close', async () => {
    let returns = 0;
    let closes = 0;
    const input: AsyncIterable<string> = {
      [Symbol.asyncIterator]: () => {
        let sent = false;
        return {
          next: async () => {
            if (sent) return new Promise<IteratorResult<string>>(() => undefined);
            sent = true;
            return { done: false, value: lines(ping(1)).join('') };
          },
          return: () => {
            returns += 1;
            throw new Error('return failed');
          },
        };
      },
    };
    const outcome = await Promise.race([
      runStdio(noisyServer(), {
        input,
        write: () => new Promise<void>(() => undefined),
        close: async () => {
          closes += 1;
          throw new Error('close failed');
        },
      }, { maxOutboundBytes: 300 }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    expect(outcome).toBe('finished');
    expect(returns).toBe(1);
    expect(closes).toBe(1);
  });

  it('skips a write already queued when the same chunk overflows the outbound bound', async () => {
    const sink = collector();
    let closes = 0;
    await runStdio(noisyServer(), {
      input: paced(['{not json}\n{not json}\n'], async () => { await tick(); }),
      write: sink.write,
      close: () => { closes += 1; },
    }, { maxOutboundBytes: 100 });
    expect(closes).toBe(1);
    expect(sink.out).toEqual([]);
  });

  it('wakes from a parked read on overflow after many chunks', async () => {
    const out: string[] = [];
    let closes = 0;
    async function* chatty() {
      for (let index = 0; index < 2_000; index += 1) yield '\n';
      yield lines(ping(1)).join('');
      await new Promise<void>(() => undefined);
    }
    const outcome = await Promise.race([
      runStdio(noisyServer(), {
        input: chatty(),
        write: (line) => {
          out.push(line);
          return new Promise<void>(() => undefined);
        },
        close: () => { closes += 1; },
      }, { maxOutboundBytes: 300 }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    expect(outcome).toBe('finished');
    expect(closes).toBe(1);
  });

  it('aborts every in-flight request sharing an id when the transport closes', async () => {
    const signals: (AbortSignal | undefined)[] = [];
    const server: McpServer = {
      handle: async (message, options) => {
        const id = z.object({ id: z.number() }).parse(message).id;
        signals.push(options?.signal);
        const aborted = new Promise<void>((resolve) => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
        if (signals.length === 2) {
          const note = { jsonrpc: '2.0' as const, method: 'notifications/message', params: { data: 'x'.repeat(200) } };
          void options?.notify?.(note);
          void options?.notify?.(note);
        }
        await aborted;
        return { jsonrpc: '2.0', id, result: {} };
      },
    };
    async function* parked() {
      yield lines(ping(1), ping(1)).join('');
      await new Promise<void>(() => undefined);
    }
    const outcome = await Promise.race([
      runStdio(server, { input: parked(), write: () => new Promise<void>(() => undefined) }, { maxOutboundBytes: 300 }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    expect(outcome).toBe('finished');
    expect(signals.map((signal) => signal?.reason)).toEqual(['closed', 'closed']);
  });

  it('aborts every in-flight request sharing a cancelled id', async () => {
    const sink = collector();
    const gated = gatedServer();
    const seen: (AbortSignal | undefined)[] = [];
    const server: McpServer = {
      handle: async (message, options) => {
        seen.push(options?.signal);
        return gated.server.handle(message, options);
      },
    };
    const fallback = setTimeout(gated.release, 500);
    const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } };
    const input = lines(ping(1), ping(1), cancel);
    let observed: unknown[] = [];
    let pulled = 0;
    await runStdio(server, {
      input: paced(input, async () => {
        pulled += 1;
        if (pulled !== input.length) return;
        await tick();
        observed = seen.map((signal) => signal?.reason);
        gated.release();
      }),
      write: sink.write,
    });
    clearTimeout(fallback);
    expect(observed).toEqual(['cancelled', 'cancelled']);
    expect(sink.replies()).toEqual([]);
  });

  it('accepts a multi-byte reply whose UTF-8 size equals the outbound bound exactly', async () => {
    const reply = { jsonrpc: '2.0' as const, id: 1, result: { note: 'Zażółć gęślą jaźń 🐢🦀' } };
    const line = `${JSON.stringify(reply)}\n`;
    const maxOutboundBytes = new TextEncoder().encode(line).length;
    expect(maxOutboundBytes).toBeGreaterThan(line.length);
    const sink = collector();
    let closes = 0;
    await runStdio({ handle: async () => reply }, {
      input: paced(lines(ping(1)), async () => undefined),
      write: sink.write,
      close: () => { closes += 1; },
    }, { maxOutboundBytes });
    expect(sink.out).toEqual([line]);
    expect(closes).toBe(0);
  });

  it('measures the outbound bound in UTF-8 bytes, not UTF-16 units', async () => {
    const reply = { jsonrpc: '2.0' as const, id: 1, result: { note: 'Zażółć gęślą jaźń 🐢🦀' } };
    const line = `${JSON.stringify(reply)}\n`;
    const maxOutboundBytes = new TextEncoder().encode(line).length - 1;
    expect(line.length).toBeLessThanOrEqual(maxOutboundBytes);
    const sink = collector();
    let closes = 0;
    const outcome = await Promise.race([
      runStdio({ handle: async () => reply }, {
        input: paced(lines(ping(1)), async () => new Promise<void>(() => undefined)),
        write: sink.write,
        close: () => { closes += 1; },
      }, { maxOutboundBytes }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    expect(outcome).toBe('finished');
    expect(sink.out).toEqual([]);
    expect(closes).toBe(1);
  });

  it('answers malformed and invalid lines even while the queue is full', async () => {
    const sink = collector();
    const gated = gatedServer();
    const fallback = setTimeout(gated.release, 500);
    const input = [...lines(ping(1)), '{not json}\n', ...lines({ jsonrpc: '2.0', id: 5, method: 42 }, { jsonrpc: '2.0', result: {} })];
    let beforeRelease: unknown[] = [];
    let pulled = 0;
    await runStdio(gated.server, {
      input: paced(input, async () => {
        pulled += 1;
        if (pulled !== input.length) return;
        await tick();
        beforeRelease = sink.replies();
        gated.release();
      }),
      write: sink.write,
    }, { maxConcurrency: 1, maxQueued: 0 });
    clearTimeout(fallback);
    expect(beforeRelease).toEqual([
      { id: null, error: { code: -32700, message: 'Parse error' } },
      { id: 5, error: { code: -32600, message: 'Invalid JSON-RPC message' } },
      { id: null, error: { code: -32600, message: 'Invalid JSON-RPC message' } },
    ]);
    expect(sink.replies().map((reply) => reply.id)).toEqual([null, 5, null, 1]);
  });

  it('drops a queued request that is cancelled before it starts', async () => {
    const sink = collector();
    const gated = gatedServer();
    const fallback = setTimeout(gated.release, 500);
    const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 2 } };
    const input = lines(ping(1), ping(2), cancel);
    let pulled = 0;
    await runStdio(gated.server, {
      input: paced(input, async () => {
        pulled += 1;
        if (pulled !== input.length) return;
        await tick();
        gated.release();
      }),
      write: sink.write,
    }, { maxConcurrency: 1 });
    clearTimeout(fallback);
    expect(gated.signals.has(2)).toBe(false);
    expect(sink.replies().map((reply) => reply.id)).toEqual([1]);
  });

  it('holds the concurrency slot until a timed-out handler settles', async () => {
    const sink = collector();
    const events: string[] = [];
    const slow: McpServer = {
      handle: async (message) => {
        const id = z.object({ id: z.number() }).parse(message).id;
        events.push(`start ${id}`);
        await new Promise((resolve) => setTimeout(resolve, 30));
        events.push(`end ${id}`);
        return { jsonrpc: '2.0', id, result: {} };
      },
    };
    await runStdio(slow, { input: paced(lines(ping(1), ping(2)), async () => undefined), write: sink.write }, { maxConcurrency: 1, requestTimeoutMs: 1 });
    expect(events).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    expect(sink.replies().map((reply) => reply.error?.message)).toEqual(['Request timed out', 'Request timed out']);
  });

  it('caps concurrent requests', async () => {
    const sink = collector();
    const server = stalledServer();
    await runStdio(server, { input: paced(lines(ping(1), ping(2), ping(3), ping(4), ping(5)), async () => undefined), write: sink.write }, { maxConcurrency: 2 });
    expect(server.peak).toBe(2);
    expect(sink.replies().map((reply) => reply.id).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('aborts a cancelled request without answering it', async () => {
    const sink = collector();
    const signals: (AbortSignal | undefined)[] = [];
    const server = stalledServer((signal) => signals.push(signal));
    const cancel = { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 1 } };
    await runStdio(server, { input: paced(lines(ping(1), cancel, ping(2)), async () => undefined), write: sink.write });
    expect(signals[0]?.aborted).toBe(true);
    expect(sink.replies().map((reply) => reply.id)).toEqual([2]);
  });

  it('answers a request that outlives the deadline with a timeout error carrying its id', async () => {
    const sink = collector();
    await runStdio(stalledServer(), { input: paced(lines(ping('slow')), async () => undefined), write: sink.write }, { requestTimeoutMs: 1 });
    expect(sink.replies()).toEqual([{ id: 'slow', error: { code: -32603, message: 'Request timed out', data: { timeoutMs: 1 } } }]);
  });

  it('keeps the id on an internal error and survives a failing writer', async () => {
    const sink = collector();
    const throwing: McpServer = { handle: async () => { throw new Error('secret detail'); } };
    await runStdio(throwing, { input: paced(lines(ping(7)), async () => undefined), write: sink.write });
    expect(sink.replies()).toEqual([{ id: 7, error: { code: -32603, message: 'Internal error' } }]);
    await expect(runStdio(stalledServer(), { input: paced(lines(ping(8)), async () => undefined), write: () => { throw new Error('EPIPE'); } })).resolves.toBeUndefined();
  });
});
