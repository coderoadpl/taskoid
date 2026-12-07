import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ok } from '@taskoid/domain';

import { createMcpApi } from './api.js';
import { LATEST_PROTOCOL_VERSION, LEGACY_PROTOCOL_VERSION, META_PROTOCOL_VERSION, META_SUBSCRIPTION_ID, SUPPORTED_PROTOCOL_VERSIONS } from './protocol.js';
import { createMcpServer } from './server.js';
import { runStdio } from './stdio.js';

const emptyPage = async () => new Response(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }), { status: 200, headers: { 'content-type': 'application/json' } });
const engine = () => createMcpServer({ connect: async () => ok(createMcpApi({ baseUrl: 'http://api.test', fetchImpl: emptyPage, headers: () => ({}) })) });

const idSchema = z.union([z.string(), z.number()]);
const successSchema = z.strictObject({ jsonrpc: z.literal('2.0'), id: idSchema, result: z.record(z.string(), z.unknown()) });
const failureSchema = z.strictObject({
  jsonrpc: z.literal('2.0'), id: idSchema.nullable(),
  error: z.strictObject({ code: z.number().int(), message: z.string().min(1), data: z.unknown().optional() }),
});
const toolSchema = z.looseObject({ name: z.string().regex(/^[a-z_]+$/), inputSchema: z.looseObject({ type: z.literal('object') }), outputSchema: z.looseObject({ type: z.literal('object') }) });
const callResultSchema = z.looseObject({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })).min(1), structuredContent: z.record(z.string(), z.unknown()) });

const legacySession = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'conformance', version: '1' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } },
  { jsonrpc: '2.0', id: 4, method: 'resources/templates/list' },
  { jsonrpc: '2.0', id: 5, method: 'ping' },
];

const meta = { _meta: { [META_PROTOCOL_VERSION]: LATEST_PROTOCOL_VERSION } };
const modernSession = [
  { jsonrpc: '2.0', id: 1, method: 'server/discover', params: meta },
  { jsonrpc: '2.0', id: 2, method: 'tools/list', params: meta },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { ...meta, name: 'find_tasks', arguments: {} } },
  { jsonrpc: '2.0', id: 4, method: 'resources/templates/list', params: meta },
  { jsonrpc: '2.0', id: 5, method: 'ping', params: meta },
];

const checkLegacy = (replies: unknown[]) => {
  const results = replies.map((reply) => successSchema.parse(reply));
  expect(results.map((reply) => reply.id)).toEqual([1, 2, 3, 4, 5]);
  expect(results[0]?.result).toMatchObject({ protocolVersion: LEGACY_PROTOCOL_VERSION, capabilities: { tools: {} }, serverInfo: { name: 'taskoid' } });
  expect(z.object({ tools: z.array(toolSchema).length(13) }).safeParse(results[1]?.result).success).toBe(true);
  expect(callResultSchema.safeParse(results[2]?.result).success).toBe(true);
  for (const reply of results) expect(reply.result).not.toHaveProperty('resultType');
};

const checkModern = (replies: unknown[]) => {
  const results = replies.map((reply) => successSchema.parse(reply));
  expect(results.map((reply) => reply.id)).toEqual([1, 2, 3, 4, 5]);
  expect(results[0]?.result).toMatchObject({ supportedVersions: [...SUPPORTED_PROTOCOL_VERSIONS] });
  expect(z.object({ tools: z.array(toolSchema).length(13) }).safeParse(results[1]?.result).success).toBe(true);
  expect(callResultSchema.safeParse(results[2]?.result).success).toBe(true);
  for (const reply of results) expect(reply.result).toMatchObject({ resultType: 'complete' });
};

const viaEngine = async (session: unknown[]) => {
  const server = engine();
  const replies: unknown[] = [];
  for (const message of session) {
    const reply = await server.handle(message);
    if (reply !== null) replies.push(reply);
  }
  return replies;
};

const viaStdio = async (session: unknown[]) => {
  const out: string[] = [];
  async function* input() {
    for (const message of session) yield `${JSON.stringify(message)}\n`;
  }
  await runStdio(engine(), { input: input(), write: (line) => { out.push(line); } }, { maxConcurrency: 1 });
  expect(out.every((line) => line.endsWith('\n') && !line.slice(0, -1).includes('\n'))).toBe(true);
  return out.map((line): unknown => JSON.parse(line));
};

describe('NFR-18 conformance', () => {
  for (const [transport, run] of [['engine', viaEngine], ['stdio', viaStdio]] as const) {
    it(`${transport}: passes the ${LEGACY_PROTOCOL_VERSION} compatibility session`, async () => {
      checkLegacy(await run(legacySession));
    });

    it(`${transport}: passes the ${LATEST_PROTOCOL_VERSION} session without initialize`, async () => {
      checkModern(await run(modernSession));
    });
  }

  it('answers every error with a well-formed JSON-RPC error and the request id', async () => {
    const server = engine();
    const cases: [unknown, number, string | number | null][] = [
      [{ jsonrpc: '2.0', id: 1, method: 'nope' }, -32601, 1],
      [{ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'nope' } }, -32602, 2],
      [{ jsonrpc: '2.0', id: 3, method: 'ping', params: { _meta: { [META_PROTOCOL_VERSION]: '2030-01-01' } } }, -32022, 3],
      [{ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { ...meta, uri: 'taskoid://nope' } }, -32002, 4],
      [{ jsonrpc: '1.0', id: 5, method: 'ping' }, -32600, 5],
      [[], -32600, null],
    ];
    for (const [message, code, id] of cases) {
      expect(failureSchema.parse(await server.handle(message))).toMatchObject({ id, error: { code } });
    }
  });

  it('acknowledges subscriptions/listen with the request id as the subscription id', async () => {
    const sent: unknown[] = [];
    const reply = await engine().handle({ jsonrpc: '2.0', id: 'sub', method: 'subscriptions/listen', params: { ...meta, notifications: {} } }, { notify: (message) => { sent.push(message); } });
    expect(sent).toMatchObject([{ method: 'notifications/subscriptions/acknowledged', params: { _meta: { [META_SUBSCRIPTION_ID]: 'sub' } } }]);
    expect(successSchema.parse(reply).result).toMatchObject({ resultType: 'complete' });
  });
});
