import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  EXIT_CODE_BY_ERROR_CODE, HTTP_STATUS_BY_ERROR_CODE, RETRYABLE_BY_ERROR_CODE, TENANT_HEADER, problemSchema,
} from '@taskoid/contract';
import { ERROR_CODES, appError, encodePublicId, err, ok } from '@taskoid/domain';
import { JSON_RPC_ERRORS, createMcpApi, createMcpServer } from '@taskoid/mcp';
import type { AuthenticatedUser } from '#core/index.js';

import { buildApp } from './app.js';
import type { AppDeps } from './composition.js';
import { MCP_PATH } from './mcp-path.js';
import { respond } from './respond.js';
import { baseDeps } from './testing.js';

const user: AuthenticatedUser = { sessionId: 'session-1', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', emailVerified: true };
const acme = { id: 't-acme', slug: 'acme', name: 'Acme Inc' };
const TASK_ID = z.string().parse(encodePublicId('tsk', '018f1234-5678-7000-8000-000000000001'));

const signedIn = (overrides: { role?: 'owner' | 'admin' | 'member' | 'visitor'; disabled?: boolean; seen?: Headers[] } = {}): AppDeps => {
  const deps = baseDeps();
  const role = overrides.role ?? 'owner';
  deps.authPort = {
    getAuthenticatedUser: async (headers) => {
      overrides.seen?.push(new Headers(headers));
      return headers.get('authorization') === 'Bearer good' ? user : null;
    },
  };
  deps.tenants = { ...deps.tenants, findBySlug: async (slug) => (slug === 'acme' ? acme : null) };
  deps.tenantAccess = {
    ...deps.tenantAccess,
    findStaffGrant: async () => (role === 'owner' || role === 'admin' ? { tenant: acme, staffRole: role } : null),
    findMember: async () => (role === 'member'
      ? {
          id: 'member-1',
          tenantId: acme.id,
          userId: user.userId,
          email: user.email,
          displayName: user.name,
          tags: [],
          marketingConsents: [],
          externalCustomerIds: [],
          createdAt: '2026-07-01T00:00:00.000Z',
          lastSeenAt: null,
        }
      : null),
  };
  if (overrides.disabled === true) {
    deps.workspaces = {
      ...deps.workspaces,
      findActor: async (tenantId, userId) => ({
        id: '018f1234-5678-7000-8000-000000000001',
        tenantId,
        userId,
        displayName: userId,
        kind: 'human',
        agentKind: null,
        hostLabel: null,
        color: 'gray',
        disabledAt: '2026-07-01T00:00:00.000Z',
      }),
    };
  }
  return deps;
};

const rpcInit = (body: unknown, headers: Record<string, string> = {}): RequestInit => ({
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    accept: 'application/json',
    authorization: 'Bearer good',
    [TENANT_HEADER]: 'acme',
    ...headers,
  },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const rpcErrorSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }),
});

const toolCallReplySchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]),
  result: z.object({
    isError: z.literal(true).optional(),
    structuredContent: z.object({
      ok: z.boolean(),
      data: z.unknown().optional(),
      error: problemSchema.optional(),
    }),
  }),
});

const modern = { 'MCP-Protocol-Version': '2026-07-28' };
const modernMeta = { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } };
const findTasksCall = { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } };

describe('POST /mcp payload, header and HTTP method edge cases', () => {
  it('rejects bodies larger than 100KB with 413 payload_too_large before authentication', async () => {
    const seen: Headers[] = [];
    const app = buildApp(signedIn({ seen }));
    const oversized = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'find_tasks', arguments: { query: 'x'.repeat(105 * 1024) } },
    });
    const response = await app.request(MCP_PATH, rpcInit(oversized, { authorization: 'Bearer wrong' }));
    expect(response.status).toBe(413);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(problemSchema.parse(await response.json())).toMatchObject({ code: 'payload_too_large', status: 413 });
    expect(seen).toHaveLength(0);
  });

  it.each([
    ['empty body', '', JSON_RPC_ERRORS.parseError],
    ['truncated JSON', '{"jsonrpc":"2.0","id":1', JSON_RPC_ERRORS.parseError],
    ['plain text form body', 'method=ping&id=1', JSON_RPC_ERRORS.parseError],
    ['null root', 'null', JSON_RPC_ERRORS.invalidRequest],
    ['array root', '[]', JSON_RPC_ERRORS.invalidRequest],
    ['string root', '"ping"', JSON_RPC_ERRORS.invalidRequest],
    ['number root', '123', JSON_RPC_ERRORS.invalidRequest],
    ['boolean root', 'true', JSON_RPC_ERRORS.invalidRequest],
  ] as const)('rejects %s on POST /mcp with 400 and JSON-RPC code %i before authentication', async (_label, rawBody, expectedCode) => {
    const seen: Headers[] = [];
    const app = buildApp(signedIn({ seen }));
    const response = await app.request(MCP_PATH, rpcInit(rawBody, { authorization: 'Bearer wrong' }));
    expect(response.status).toBe(400);
    expect(rpcErrorSchema.parse(await response.json()).error.code).toBe(expectedCode);
    expect(seen).toHaveLength(0);
  });

  it.each(['text/plain', 'application/xml', 'application/x-www-form-urlencoded'])('rejects non-JSON body with content-type %s', async (contentType) => {
    const seen: Headers[] = [];
    const app = buildApp(signedIn({ seen }));
    const response = await app.request(MCP_PATH, {
      method: 'POST',
      headers: { 'content-type': contentType, authorization: 'Bearer wrong', [TENANT_HEADER]: 'acme' },
      body: '<xml>not json</xml>',
    });
    expect(response.status).toBe(400);
    expect(rpcErrorSchema.parse(await response.json()).error.code).toBe(JSON_RPC_ERRORS.parseError);
    expect(seen).toHaveLength(0);
  });

  it.each([
    ['invalid UTF-8 base64 in Mcp-Name', { 'Mcp-Method': 'tools/call', 'Mcp-Name': '=?base64?//8=?=' }],
    ['non-base64 chars in Mcp-Method', { 'Mcp-Method': '=?base64?!!!?=', 'Mcp-Name': 'find_tasks' }],
    ['control character in Mcp-Name', { 'Mcp-Method': 'tools/call', 'Mcp-Name': 'find_tasks\x7f' }],
  ] as const)('rejects %s with -32020 before authentication', async (_label, badHeaders) => {
    const seen: Headers[] = [];
    const app = buildApp(signedIn({ seen }));
    const call = { ...findTasksCall, params: { ...findTasksCall.params, ...modernMeta } };
    const response = await app.request(MCP_PATH, rpcInit(call, { ...modern, ...badHeaders, authorization: 'Bearer wrong' }));
    expect(response.status).toBe(400);
    expect(rpcErrorSchema.parse(await response.json()).error.code).toBe(JSON_RPC_ERRORS.headerMismatch);
    expect(seen).toHaveLength(0);
  });

  it('enforces 2026-07-28 headers on notifications', async () => {
    const app = buildApp(signedIn());
    const notification = { jsonrpc: '2.0', method: 'notifications/initialized' };
    const missingHeader = await app.request(MCP_PATH, rpcInit(notification, modern));
    expect(missingHeader.status).toBe(400);
    expect(rpcErrorSchema.parse(await missingHeader.json()).error.code).toBe(JSON_RPC_ERRORS.headerMismatch);

    const valid = await app.request(MCP_PATH, rpcInit(notification, { ...modern, 'Mcp-Method': 'notifications/initialized' }));
    expect(valid.status).toBe(202);
    expect(await valid.text()).toBe('');
  });

  it.each(['PUT', 'PATCH'] as const)('rejects unsupported HTTP %s on /mcp with 404', async (method) => {
    const response = await buildApp(signedIn()).request(MCP_PATH, { method });
    expect(response.status).toBe(404);
  });
});

describe('POST /mcp authentication, workspace and actor authorization edge cases', () => {
  it('returns 401 auth_required with WWW-Authenticate when Authorization is missing', async () => {
    const response = await buildApp(signedIn()).request(MCP_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [TENANT_HEADER]: 'acme' },
      body: JSON.stringify(findTasksCall),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer realm="taskoid"');
    expect(problemSchema.parse(await response.json())).toMatchObject({ code: 'auth_required', status: 401 });
  });

  it('includes resource_metadata in WWW-Authenticate when OAuth settings are enabled', async () => {
    const deps = signedIn();
    deps.oauthSettings = {
      issuer: 'https://taskoid.example.test',
      crypto: {
        currentPepperVersion: 1,
        newSelector: () => 'sel',
        newSecret: () => 'sec',
        newUserCode: () => 'code',
        digest: () => 'digest',
        equals: () => false,
        s256: () => 's256',
      },
      refreshRetryGrace: false,
    };
    const response = await buildApp(deps).request(MCP_PATH, rpcInit(findTasksCall, { authorization: 'Bearer wrong' }));
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('resource_metadata="https://taskoid.example.test/.well-known/oauth-protected-resource/mcp"');
  });

  it.each([
    'taskoid_invalid',
    'taskoid_revoked_0000000000000000000000000000000000000000000',
    'tkat_expired_token',
  ])('returns 401 auth_required for rejected bearer token %s without calling downstream tools', async (token) => {
    let tasksListed = 0;
    const deps = signedIn();
    deps.tasks = { ...deps.tasks, listPageByTenant: async () => { tasksListed += 1; return { items: [], next: null }; } };
    const response = await buildApp(deps).request(MCP_PATH, rpcInit(findTasksCall, { authorization: `Bearer ${token}` }));
    expect(response.status).toBe(401);
    expect(problemSchema.parse(await response.json())).toMatchObject({ code: 'auth_required', status: 401 });
    expect(tasksListed).toBe(0);
  });

  it('returns 404 workspace_not_found when the workspace header names a nonexistent tenant', async () => {
    const response = await buildApp(signedIn()).request(MCP_PATH, rpcInit(findTasksCall, { [TENANT_HEADER]: 'ghost' }));
    expect(response.status).toBe(404);
    expect(problemSchema.parse(await response.json())).toMatchObject({ code: 'workspace_not_found', status: 404 });
  });

  it('denies a visitor (authenticated non-member) on POST /mcp without querying tasks', async () => {
    let tasksListed = 0;
    const deps = signedIn({ role: 'visitor' });
    deps.tasks = { ...deps.tasks, listPageByTenant: async () => { tasksListed += 1; return { items: [], next: null }; } };
    const slugResponse = await buildApp(deps).request(MCP_PATH, rpcInit(findTasksCall));
    expect(slugResponse.status).toBe(404);
    expect(problemSchema.parse(await slugResponse.json())).toMatchObject({ code: 'workspace_not_found', status: 404 });

    deps.tenantDomains = {
      ...deps.tenantDomains,
      findByDomain: async (domain) => (domain === 'acme.custom.test' ? { id: 'dom-1', tenantId: acme.id, domain, kind: 'custom', verified: true } : null),
    };
    deps.tenants = { ...deps.tenants, findById: async (id) => (id === acme.id ? acme : null) };
    const domainResponse = await buildApp(deps).request(`http://acme.custom.test${MCP_PATH}`, rpcInit(findTasksCall, { host: 'acme.custom.test' }));
    expect(domainResponse.status).toBe(403);
    expect(problemSchema.parse(await domainResponse.json())).toMatchObject({ code: 'forbidden', status: 403 });
    expect(tasksListed).toBe(0);
  });

  it('denies a disabled actor writing through POST /mcp without applying any write', async () => {
    let applied = 0;
    const deps = signedIn({ disabled: true });
    deps.catalog = { ...deps.catalog, apply: async (...args) => { applied += 1; return baseDeps().catalog.apply(...args); } };
    const createCall = {
      jsonrpc: '2.0',
      id: 12,
      method: 'tools/call',
      params: { name: 'create_tasks', arguments: { commandId: 'disabled-1', items: [{ clientItemId: 'a', title: 'Blocked' }] } },
    };
    const response = await buildApp(deps).request(MCP_PATH, rpcInit(createCall));
    expect(response.status).toBe(200);
    const reply = toolCallReplySchema.parse(await response.json());
    expect(reply.result.isError).toBe(true);
    expect(reply.result.structuredContent).toMatchObject({ ok: false, error: { code: 'forbidden', status: 403 } });
    expect(applied).toBe(0);
  });
});

describe('Unhandled throws, SSE aborts and 4-layer error taxonomy agreement', () => {
  it('normalizes an unhandled repository throw to 500 internal across REST, MCP JSON and MCP SSE without leaking details', async () => {
    const secretMessage = 'postgres://db-user:fake-pass@db.example.test/app failed';
    const deps = signedIn();
    deps.tasks = { ...deps.tasks, listPageByTenant: async () => { throw new Error(secretMessage); } };
    const app = buildApp(deps);

    const rest = await app.request('/api/v1/tasks', {
      headers: { authorization: 'Bearer good', [TENANT_HEADER]: 'acme' },
    });
    expect(rest.status).toBe(500);
    expect(rest.headers.get('content-type')).toBe('application/problem+json');
    const restText = await rest.text();
    expect(restText).not.toContain('fake-pass');
    expect(problemSchema.parse(JSON.parse(restText))).toMatchObject({ code: 'internal', status: 500, retryable: false });

    const mcpJson = await app.request(MCP_PATH, rpcInit(findTasksCall));
    expect(mcpJson.status).toBe(200);
    const mcpJsonText = await mcpJson.text();
    expect(mcpJsonText).not.toContain('fake-pass');
    expect(toolCallReplySchema.parse(JSON.parse(mcpJsonText)).result).toMatchObject({
      isError: true,
      structuredContent: { ok: false, error: { code: 'internal', status: 500, retryable: false } },
    });

    const mcpSse = await app.request(MCP_PATH, rpcInit(findTasksCall, { accept: 'application/json, text/event-stream' }));
    expect(mcpSse.status).toBe(200);
    expect(mcpSse.headers.get('content-type')).toBe('text/event-stream');
    const sseText = await mcpSse.text();
    expect(sseText).not.toContain('fake-pass');
    expect(sseText).toContain('"code":"internal"');
    expect(sseText.endsWith(': done\n\n')).toBe(true);
  });

  it('closes an SSE MCP request immediately without writes when the signal aborts after authentication', async () => {
    const controller = new AbortController();
    let snapshots = 0;
    const deps = signedIn();
    const authenticate = deps.authPort.getAuthenticatedUser;
    deps.authPort = {
      getAuthenticatedUser: async (headers) => {
        const result = await authenticate(headers);
        controller.abort();
        return result;
      },
    };
    deps.catalog = { ...deps.catalog, snapshot: async (...args) => { snapshots += 1; return baseDeps().catalog.snapshot(...args); } };
    const createCall = {
      jsonrpc: '2.0',
      id: 14,
      method: 'tools/call',
      params: { name: 'create_tasks', arguments: { commandId: 'sse-abort', items: [{ clientItemId: 'a', title: 'Cancelled' }] } },
    };
    const response = await buildApp(deps).request(MCP_PATH, {
      ...rpcInit(createCall, { accept: 'application/json, text/event-stream' }),
      signal: controller.signal,
    });
    expect(controller.signal.aborted).toBe(true);
    expect(snapshots).toBe(0);
    if (response.headers.get('content-type') === 'text/event-stream') {
      expect(await response.text()).toBe('');
    }
  });

  const TAXONOMY_TABLE: readonly (readonly [(typeof ERROR_CODES)[number], number, number, boolean])[] = [
    ['validation', 400, 2, false],
    ['unauthorized', 401, 3, false],
    ['auth_required', 401, 3, false],
    ['forbidden', 403, 4, false],
    ['insufficient_scope', 403, 4, false],
    ['proposal_required', 403, 11, false],
    ['sign_in_denied', 403, 4, false],
    ['recent_auth_required', 403, 3, false],
    ['not_found', 404, 5, false],
    ['workspace_not_found', 404, 7, false],
    ['conflict', 409, 6, false],
    ['idempotency_in_progress', 409, 6, true],
    ['precondition_failed', 412, 6, false],
    ['cursor_expired', 410, 6, false],
    ['payload_too_large', 413, 2, false],
    ['idempotency_key_reused', 422, 2, false],
    ['sensitive_content_rejected', 422, 12, false],
    ['quota_exceeded', 402, 13, false],
    ['rate_limited', 429, 9, true],
    ['unavailable', 503, 8, true],
    ['sign_in_unavailable', 503, 8, false],
    ['internal', 500, 10, false],
  ];

  it('covers every ERROR_CODES member in the explicit 4-layer taxonomy table', () => {
    expect(TAXONOMY_TABLE.map(([code]) => code).sort()).toEqual([...ERROR_CODES].sort());
  });

  it.each(TAXONOMY_TABLE)(
    'maps %s to HTTP %i, CLI exit %i, retryable=%s across respond, client and MCP',
    async (code, expectedStatus, expectedExit, expectedRetryable) => {
      expect(HTTP_STATUS_BY_ERROR_CODE[code]).toBe(expectedStatus);
      expect(EXIT_CODE_BY_ERROR_CODE[code]).toBe(expectedExit);
      expect(RETRYABLE_BY_ERROR_CODE[code]).toBe(expectedRetryable);

      const request = new Request('http://api.test/api/v1/tasks');
      const rawResponse = respond(request, err(appError(code, `Mapped ${code}`, { tag: code })));

      expect(rawResponse.status).toBe(expectedStatus);
      expect(rawResponse.headers.get('content-type')).toBe('application/problem+json');

      const mcpApi = createMcpApi({ baseUrl: 'http://api.test', fetchImpl: async () => rawResponse.clone(), headers: () => ({}) });
      const clientResult = await mcpApi().listTasks();
      expect(clientResult.ok).toBe(false);
      if (clientResult.ok) return;
      expect(clientResult.error).toMatchObject({
        code,
        status: expectedStatus,
        retryable: expectedRetryable,
        detail: `Mapped ${code}`,
        details: { tag: code },
      });

      const mcpServer = createMcpServer({
        connect: async () => ok(mcpApi),
        newRequestId: () => `mcp-${code}`,
      });
      const toolReply = toolCallReplySchema.parse(
        await mcpServer.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } }),
      );
      expect(toolReply.result.isError).toBe(true);
      expect(toolReply.result.structuredContent).toMatchObject({
        ok: false,
        error: {
          code,
          status: expectedStatus,
          retryable: expectedRetryable,
          detail: `Mapped ${code}`,
          details: { tag: code },
        },
      });

      const resourceReply = rpcErrorSchema.parse(
        await mcpServer.handle({ jsonrpc: '2.0', id: 2, method: 'resources/read', params: { uri: `taskoid://task/${TASK_ID}` } }),
      );
      expect(resourceReply.error.code).toBe(code === 'not_found' ? JSON_RPC_ERRORS.resourceNotFound : JSON_RPC_ERRORS.internalError);
      expect(resourceReply.error.data).toMatchObject({
        problem: { code, status: expectedStatus, retryable: expectedRetryable },
      });
    },
  );
});
