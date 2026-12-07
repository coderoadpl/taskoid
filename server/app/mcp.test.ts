import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { TENANT_HEADER } from '@taskoid/contract';
import type { AuthenticatedUser } from '#core/index.js';

import { buildApp } from './app.js';
import type { AppDeps } from './composition.js';
import { MCP_PATH } from './mcp-path.js';
import { baseDeps } from './testing.js';

const user: AuthenticatedUser = { sessionId: 'session-1', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', emailVerified: true };
const acme = { id: 't-acme', slug: 'acme', name: 'Acme Inc' };

const signedIn = (seen: Headers[] = []): AppDeps => {
  const deps = baseDeps();
  deps.authPort = {
    getAuthenticatedUser: async (headers) => {
      seen.push(new Headers(headers));
      return headers.get('authorization') === 'Bearer good' ? user : null;
    },
  };
  deps.tenants = { ...deps.tenants, findBySlug: async () => acme };
  deps.tenantAccess = { ...deps.tenantAccess, findStaffGrant: async () => ({ tenant: acme, staffRole: 'owner' }) };
  return deps;
};

const rpc = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json', authorization: 'Bearer good', [TENANT_HEADER]: 'acme', ...headers },
  body: JSON.stringify(body),
});

const modernMeta = { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } };
const modern = { 'MCP-Protocol-Version': '2026-07-28' };
const toolsCall = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } };
const rpcErrorSchema = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number(), z.null()]), error: z.object({ code: z.number(), message: z.string() }) });

describe('POST /mcp', () => {
  it('never dispatches a REST write for a mutation whose HTTP request is aborted after it was authenticated', async () => {
    const createCall = { jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'create_tasks', arguments: { commandId: 'abort-1', items: [{ clientItemId: 'a', title: 'T' }] } } };
    const run = async (abortOnAuth: boolean) => {
      const controller = new AbortController();
      const deps = signedIn();
      const authenticate = deps.authPort.getAuthenticatedUser;
      deps.authPort = {
        getAuthenticatedUser: async (headers) => {
          if (abortOnAuth) controller.abort();
          return authenticate(headers);
        },
      };
      const snapshots: unknown[] = [];
      const { snapshot } = deps.catalog;
      deps.catalog = { ...deps.catalog, snapshot: async (...args) => {
        snapshots.push(args[1]);
        return snapshot(...args);
      } };
      const response = await buildApp(deps).request(MCP_PATH, { ...rpc(createCall), signal: controller.signal });
      return { response, snapshots, aborted: controller.signal.aborted };
    };
    const live = await run(false);
    expect(live.response.status).toBe(200);
    expect(live.snapshots).toHaveLength(1);
    const aborted = await run(true);
    expect(aborted.aborted).toBe(true);
    expect(aborted.snapshots).toEqual([]);
  });

  it('rejects Mcp-Method and Mcp-Name headers that disagree with the body', async () => {
    const app = buildApp(signedIn());
    const method = await app.request(MCP_PATH, rpc(toolsCall, { 'Mcp-Method': 'tools/list' }));
    expect(method.status).toBe(400);
    expect(rpcErrorSchema.parse(await method.json())).toMatchObject({ id: 7, error: { code: -32020, message: expect.stringContaining('Mcp-Method') } });
    const name = await app.request(MCP_PATH, rpc(toolsCall, { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'get_task' }));
    expect(name.status).toBe(400);
    expect(rpcErrorSchema.parse(await name.json()).error).toMatchObject({ code: -32020, message: expect.stringContaining('Mcp-Name') });
    const matching = await app.request(MCP_PATH, rpc(toolsCall, { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'find_tasks' }));
    expect(matching.status).toBe(200);
  });

  it('answers an untrusted Origin with 403 before touching authentication', async () => {
    const seen: Headers[] = [];
    const response = await buildApp(signedIn(seen)).request(MCP_PATH, rpc(toolsCall, { origin: 'https://evil.example' }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ ok: false, code: 'forbidden' });
    expect(seen).toHaveLength(0);
    const trusted = await buildApp(signedIn()).request(MCP_PATH, rpc(toolsCall, { origin: 'http://localhost' }));
    expect(trusted.status).toBe(200);
  });

  it('answers 401 auth_required with a WWW-Authenticate challenge when the caller is not signed in', async () => {
    const response = await buildApp(signedIn()).request(MCP_PATH, rpc(toolsCall, { authorization: 'Bearer wrong' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('Bearer');
    expect(await response.json()).toMatchObject({ ok: false, code: 'auth_required' });
  });

  it('rejects an unsupported protocol version with -32022 and malformed JSON with -32700', async () => {
    const app = buildApp(signedIn());
    const version = await app.request(MCP_PATH, rpc(toolsCall, { 'MCP-Protocol-Version': '2024-11-05' }));
    expect(version.status).toBe(400);
    expect(await version.json()).toMatchObject({ id: 7, error: { code: -32022, data: { supported: ['2026-07-28', '2025-11-25'], requested: '2024-11-05' } } });
    const meta = await app.request(MCP_PATH, rpc({ jsonrpc: '2.0', id: 8, method: 'ping', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2030-01-01' } } }));
    expect(await meta.json()).toMatchObject({ id: 8, error: { code: -32022, data: { requested: '2030-01-01' } } });
    const parse = await app.request(MCP_PATH, { ...rpc(null), body: '{nope' });
    expect(parse.status).toBe(400);
    expect(rpcErrorSchema.parse(await parse.json()).error.code).toBe(-32700);
    expect((await app.request(MCP_PATH, rpc(toolsCall, { 'MCP-Protocol-Version': '2025-11-25' }))).status).toBe(200);
  });

  it('validates the 2026-07-28 headers against the body before authentication', async () => {
    const seen: Headers[] = [];
    const app = buildApp(signedIn(seen));
    const call = { ...toolsCall, params: { ...toolsCall.params, ...modernMeta } };
    const rejected: [unknown, Record<string, string>, string][] = [
      [call, modern, 'Mcp-Method is required'],
      [call, { ...modern, 'Mcp-Method': 'tools/call' }, 'Mcp-Name is required'],
      [toolsCall, { ...modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': 'find_tasks' }, '_meta'],
      [call, { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'find_tasks' }, 'MCP-Protocol-Version'],
      [call, { 'MCP-Protocol-Version': '2025-11-25', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'find_tasks' }, 'does not match'],
      [call, { ...modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': '=?base64?Z2V0X3Rhc2tz?=' }, 'Mcp-Name'],
      [call, { ...modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': '=?base64?not base64?=' }, 'Mcp-Name'],
    ];
    for (const [body, headers, message] of rejected) {
      const response = await app.request(MCP_PATH, rpc(body, { ...headers, authorization: 'Bearer wrong' }));
      expect(response.status).toBe(400);
      expect(rpcErrorSchema.parse(await response.json()).error).toMatchObject({ code: -32020, message: expect.stringContaining(message) });
    }
    expect(seen).toHaveLength(0);
    const encoded = await app.request(MCP_PATH, rpc(call, { ...modern, 'Mcp-Method': 'tools/call', 'Mcp-Name': '=?base64?ZmluZF90YXNrcw==?=' }));
    expect(encoded.status).toBe(200);
    expect(await encoded.json()).toMatchObject({ id: 7, result: { resultType: 'complete', structuredContent: { ok: true } } });
    const read = { jsonrpc: '2.0', id: 9, method: 'resources/read', params: { ...modernMeta, uri: 'taskoid://task/missing' } };
    const uriName = await app.request(MCP_PATH, rpc(read, { ...modern, 'Mcp-Method': 'resources/read', 'Mcp-Name': 'taskoid://task/missing' }));
    expect(await uriName.json()).toMatchObject({ id: 9, error: { code: -32002 } });
  });

  it('answers an unknown method with 404 before authentication and a malformed message with 400', async () => {
    const seen: Headers[] = [];
    const app = buildApp(signedIn(seen));
    const unknown = await app.request(MCP_PATH, rpc({ jsonrpc: '2.0', id: 3, method: 'sampling/createMessage' }, { authorization: 'Bearer wrong' }));
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ id: 3, error: { code: -32601 } });
    const malformed = await app.request(MCP_PATH, rpc({ jsonrpc: '2.0', id: { bad: true }, method: 'ping' }));
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ id: null, error: { code: -32600 } });
    const both = await app.request(MCP_PATH, rpc({ jsonrpc: '2.0', id: 4, result: {}, error: { code: 1, message: 'x' } }));
    expect(both.status).toBe(400);
    expect(seen).toHaveLength(0);
  });

  it('serves server/discover without initialize', async () => {
    const response = await buildApp(signedIn()).request(MCP_PATH, rpc({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: modernMeta }, { ...modern, 'Mcp-Method': 'server/discover' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: 1, result: { resultType: 'complete', supportedVersions: ['2026-07-28', '2025-11-25'], _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'taskoid' } } } });
  });

  it('streams subscriptions/listen as an acknowledgement followed by the completed result', async () => {
    const listen = { jsonrpc: '2.0', id: 'l', method: 'subscriptions/listen', params: { ...modernMeta, notifications: {} } };
    const response = await buildApp(signedIn()).request(MCP_PATH, rpc(listen, { ...modern, 'Mcp-Method': 'subscriptions/listen' }));
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const frames = (await response.text()).split('\n\n').filter((frame) => frame.startsWith('event: message'));
    const messages: unknown[] = frames.map((frame) => JSON.parse(frame.slice('event: message\ndata: '.length)));
    expect(messages).toMatchObject([
      { method: 'notifications/subscriptions/acknowledged', params: { _meta: { 'io.modelcontextprotocol/subscriptionId': 'l' } } },
      { id: 'l', result: { resultType: 'complete' } },
    ]);
  });

  it('runs tools in process with the caller credentials and returns a JSON reply', async () => {
    const seen: Headers[] = [];
    const response = await buildApp(signedIn(seen)).request(MCP_PATH, rpc(toolsCall, { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'find_tasks' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toMatchObject({ jsonrpc: '2.0', id: 7, result: { structuredContent: { ok: true, data: { items: [] } } } });
    expect(seen.length).toBeGreaterThanOrEqual(2);
    expect(seen.every((headers) => headers.get('authorization') === 'Bearer good' && headers.get('taskoid-source') === 'mcp')).toBe(true);
    expect(seen.every((headers) => headers.get('mcp-name') === null)).toBe(true);
  });

  it('streams the reply as SSE with anti-buffering headers when the client accepts event streams', async () => {
    const response = await buildApp(signedIn()).request(MCP_PATH, rpc({ jsonrpc: '2.0', id: 'p', method: 'ping' }, { accept: 'application/json, text/event-stream' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-cache');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    const text = await response.text();
    expect(text).toBe(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 'p', result: {} })}\n\n: done\n\n`);
  });

  it('accepts notifications with 202 and refuses GET and DELETE with 405', async () => {
    const app = buildApp(signedIn());
    const notification = await app.request(MCP_PATH, rpc({ jsonrpc: '2.0', method: 'notifications/initialized' }));
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe('');
    expect((await app.request(MCP_PATH, rpc({ jsonrpc: '2.0', id: 'c1', result: {} }))).status).toBe(202);
    for (const method of ['GET', 'DELETE']) {
      const response = await app.request(MCP_PATH, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
  });

  it('checks MCP-Protocol-Version before accepting a client JSON-RPC response', async () => {
    const app = buildApp(signedIn());
    const reply = { jsonrpc: '2.0', id: 'c1', result: {} };
    const unsupported = await app.request(MCP_PATH, rpc(reply, { 'MCP-Protocol-Version': '1999-01-01', authorization: 'Bearer wrong' }));
    expect(unsupported.status).toBe(400);
    expect(rpcErrorSchema.parse(await unsupported.json()).error.code).toBe(-32022);
    const latest = await app.request(MCP_PATH, rpc(reply, { ...modern, authorization: 'Bearer wrong' }));
    expect(latest.status).toBe(400);
    expect(rpcErrorSchema.parse(await latest.json()).error.code).toBe(-32600);
    const legacy = await app.request(MCP_PATH, rpc(reply, { 'MCP-Protocol-Version': '2025-11-25' }));
    expect(legacy.status).toBe(202);
  });
});
