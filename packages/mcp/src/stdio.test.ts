import { describe, expect, it } from 'vitest';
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
