import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ok } from '@taskoid/domain';

import { createMcpApi } from './api.js';
import { resilientFetch } from './fetch.js';
import { createMcpServer } from './server.js';
import { runStdio } from './stdio.js';

const lineSchema = z.object({
  id: z.union([z.string(), z.number(), z.null()]),
  result: z.looseObject({ isError: z.boolean().optional(), structuredContent: z.looseObject({ ok: z.boolean(), error: z.looseObject({ code: z.string() }).optional() }).optional() }).optional(),
  error: z.object({ code: z.number() }).optional(),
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

async function* paced<T>(chunks: T[], between: () => Promise<void>) {
  for (const chunk of chunks) {
    yield chunk;
    await between();
  }
}

describe('stdio transport', () => {
  it('survives ECONNREFUSED as an unavailable result and recovers once the API is up', async () => {
    const api = flakyApi();
    const server = createMcpServer({
      connect: async () => ok(createMcpApi({ baseUrl: 'http://127.0.0.1:46317', fetchImpl: resilientFetch(api.fetchImpl), headers: () => ({}) })),
    });
    const out: string[] = [];
    let step = 0;
    const between = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      step += 1;
      if (step === 1) api.start();
    };
    await runStdio(server, { input: paced(lines(call(1), call(2)), between), write: (line) => out.push(line) });
    const replies = out.map((line) => lineSchema.parse(JSON.parse(line)));
    expect(replies.find((reply) => reply.id === 1)?.result).toMatchObject({ isError: true, structuredContent: { ok: false, error: { code: 'unavailable' } } });
    expect(replies.find((reply) => reply.id === 2)?.result).toMatchObject({ structuredContent: { ok: true } });
    expect(out.every((line) => line.endsWith('\n') && !line.slice(0, -1).includes('\n'))).toBe(true);
  });

  it('reassembles split lines, answers parse errors and stays silent for notifications', async () => {
    const server = createMcpServer({ connect: async () => ok(createMcpApi({ baseUrl: 'http://x.test', fetchImpl: fetch, headers: () => ({}) })) });
    const out: string[] = [];
    const encoder = new TextEncoder();
    const ping = JSON.stringify({ jsonrpc: '2.0', id: 'a', method: 'ping' });
    const input = [
      encoder.encode(ping.slice(0, 10)), encoder.encode(`${ping.slice(10)}\n{not json}\n`),
      `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n\n`,
      JSON.stringify({ jsonrpc: '2.0', id: 'b', method: 'ping' }),
    ];
    await runStdio(server, { input: paced(input, async () => undefined), write: (line) => out.push(line) });
    const replies: unknown[] = out.map((line) => JSON.parse(line));
    expect(replies).toHaveLength(3);
    expect(replies).toContainEqual({ jsonrpc: '2.0', id: 'a', result: {} });
    expect(replies).toContainEqual({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    expect(replies).toContainEqual({ jsonrpc: '2.0', id: 'b', result: {} });
  });
});
