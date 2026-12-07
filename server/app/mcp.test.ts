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

const toolsCall = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } };
const rpcErrorSchema = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number(), z.null()]), error: z.object({ code: z.number(), message: z.string() }) });

describe('POST /mcp', () => {
  it('rejects Mcp-Method and Mcp-Name headers that disagree with the body', async () => {
    const app = buildApp(signedIn());
    const method = await app.request(MCP_PATH, rpc(toolsCall, { 'Mcp-Method': 'tools/list' }));
    expect(method.status).toBe(400);
    expect(rpcErrorSchema.parse(await method.json())).toMatchObject({ id: 7, error: { code: -32600, message: expect.stringContaining('Mcp-Method') } });
    const name = await app.request(MCP_PATH, rpc(toolsCall, { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'get_task' }));
    expect(name.status).toBe(400);
    expect(rpcErrorSchema.parse(await name.json()).error.message).toContain('Mcp-Name');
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

  it('rejects an unsupported MCP-Protocol-Version and malformed JSON with 400', async () => {
    const app = buildApp(signedIn());
    const version = await app.request(MCP_PATH, rpc(toolsCall, { 'MCP-Protocol-Version': '2024-11-05' }));
    expect(version.status).toBe(400);
    expect(rpcErrorSchema.parse(await version.json()).error.code).toBe(-32600);
    const parse = await app.request(MCP_PATH, { ...rpc(null), body: '{nope' });
    expect(parse.status).toBe(400);
    expect(rpcErrorSchema.parse(await parse.json()).error.code).toBe(-32700);
    expect((await app.request(MCP_PATH, rpc(toolsCall, { 'MCP-Protocol-Version': '2025-11-25' }))).status).toBe(200);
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
    for (const method of ['GET', 'DELETE']) {
      const response = await app.request(MCP_PATH, { method });
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('POST');
    }
  });
});
