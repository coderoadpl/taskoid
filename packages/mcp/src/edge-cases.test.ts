import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  HTTP_STATUS_BY_ERROR_CODE, RETRYABLE_BY_ERROR_CODE, currentMeSchema, epicToWire, problemSchema, taskToWire, toProblem,
} from '@taskoid/contract';
import { API_TOKEN_SCOPES, ERROR_CODES, PAT_ISSUE_SCOPE, appError, encodePublicId, notFound, ok, type ErrorCode } from '@taskoid/domain';
import { epicFixture } from '@taskoid/domain/epic-fixture.js';
import { taskFixture } from '@taskoid/domain/task-fixture.js';

import { createMcpApi } from './api.js';
import { resilientFetch } from './fetch.js';
import { JSON_RPC_ERRORS } from './protocol.js';
import { createMcpServer } from './server.js';
import { MCP_RESOURCE_ACCESS, grantAllows, toolAllowed, type McpTokenGrant } from './tool-access.js';
import { TOOLS, toolByName } from './tools.js';

const uuidFor = (n: number) => `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`;
const publicId = (prefix: string, n: number) => z.string().parse(encodePublicId(prefix, uuidFor(n)));
const TASK_1 = publicId('tsk', 1);
const TASK_2 = publicId('tsk', 2);
const PROJECT_1 = publicId('prj', 10);
const EPIC_1 = publicId('epc', 20);
const WORKLOG_1 = publicId('wl', 30);
const ACTOR_1 = publicId('act', 40);
const NOW = '2026-12-01T00:00:00.000Z';

const me = currentMeSchema.parse({
  user: { id: 'user' }, email: 'agent@example.test', name: 'Agent', emailVerified: true,
  actor: { id: ACTOR_1, kind: 'agent', displayName: 'Agent' },
  workspace: { id: publicId('wsp', 2), name: 'Acme', slug: 'acme', timezone: 'UTC', weekStart: 1, locale: 'en' },
  inboxProjectId: PROJECT_1, scopes: [],
});

const jsonResponse = (status: number, body: unknown, contentType = 'application/json') =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });

const problemResponse = (code: ErrorCode, message: string, instance: string) =>
  jsonResponse(
    HTTP_STATUS_BY_ERROR_CODE[code],
    toProblem(appError(code, message, { reason: `case_${code}` }), { instance, requestId: `req-${code}` }),
    'application/problem+json',
  );

const rpcResultSchema = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.number()]), result: z.record(z.string(), z.unknown()) });
const rpcErrorSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]),
  error: z.object({ code: z.number(), message: z.string(), data: z.unknown().optional() }),
});
const toolResultSchema = z.object({
  content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  structuredContent: z.object({
    ok: z.boolean(),
    data: z.unknown().optional(),
    error: problemSchema.optional(),
    meta: z.object({ requestId: z.string(), schemaVersion: z.string(), nextCursor: z.string().nullable(), truncated: z.boolean() }),
  }),
  isError: z.literal(true).optional(),
});

const makeServer = (fetchImpl: typeof fetch, options: { workLogId?: () => string | undefined } = {}) => createMcpServer({
  connect: async () => ok(createMcpApi({ baseUrl: 'http://api.test', fetchImpl: resilientFetch(fetchImpl), headers: () => ({ authorization: 'Bearer tok' }) })),
  newRequestId: () => 'mcp-edge-req',
  workLogId: options.workLogId ?? (() => undefined),
});

const rpc = (id: number, method: string, params?: Record<string, unknown>) =>
  ({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });

describe('MCP malformed JSON-RPC envelopes and invalid resource URIs', () => {
  const fetchSpy = vi.fn<typeof fetch>(async () => jsonResponse(200, { ok: true, data: {} }));
  const server = makeServer(fetchSpy);

  it.each([
    ['null root', null, null],
    ['boolean root', true, null],
    ['number root', 42, null],
    ['string root', 'ping', null],
    ['empty array batch', [], null],
    ['missing jsonrpc field', { id: 1, method: 'ping' }, 1],
    ['wrong jsonrpc version', { jsonrpc: '1.0', id: 'a', method: 'ping' }, 'a'],
    ['empty method', { jsonrpc: '2.0', id: 2, method: '' }, 2],
    ['numeric method', { jsonrpc: '2.0', id: 3, method: 123 }, 3],
    ['float request id', { jsonrpc: '2.0', id: 1.5, method: 'ping' }, null],
    ['boolean request id', { jsonrpc: '2.0', id: true, method: 'ping' }, null],
    ['null request id', { jsonrpc: '2.0', id: null, method: 'ping' }, null],
    ['array params', { jsonrpc: '2.0', id: 4, method: 'ping', params: [] }, 4],
    ['string params', { jsonrpc: '2.0', id: 5, method: 'ping', params: 'bad' }, 5],
    ['null params', { jsonrpc: '2.0', id: 6, method: 'ping', params: null }, 6],
    ['request carrying result', { jsonrpc: '2.0', id: 7, method: 'ping', result: {} }, 7],
    ['request carrying error', { jsonrpc: '2.0', id: 8, method: 'ping', error: { code: -1, message: 'x' } }, 8],
    ['notification carrying result', { jsonrpc: '2.0', method: 'notifications/initialized', result: {} }, null],
    ['response missing result and error', { jsonrpc: '2.0', id: 9 }, 9],
    ['error response with float code', { jsonrpc: '2.0', id: 10, error: { code: 1.5, message: 'x' } }, 10],
  ] as const)('rejects %s with -32600 without calling the API', async (_label, payload, expectedId) => {
    fetchSpy.mockClear();
    const reply = rpcErrorSchema.parse(await server.handle(payload));
    expect(reply).toMatchObject({ id: expectedId, error: { code: JSON_RPC_ERRORS.invalidRequest } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['tools/call missing name', rpc(1, 'tools/call', { arguments: {} })],
    ['tools/call empty name', rpc(2, 'tools/call', { name: '' })],
    ['tools/call array arguments', rpc(3, 'tools/call', { name: 'find_tasks', arguments: [] })],
    ['tools/call string arguments', rpc(4, 'tools/call', { name: 'find_tasks', arguments: 'bad' })],
    ['tools/call null arguments', rpc(5, 'tools/call', { name: 'find_tasks', arguments: null })],
    ['resources/read missing uri', rpc(6, 'resources/read', {})],
    ['resources/read empty uri', rpc(7, 'resources/read', { uri: '' })],
    ['resources/read numeric uri', rpc(8, 'resources/read', { uri: 123 })],
  ] as const)('rejects %s with -32602', async (_label, message) => {
    fetchSpy.mockClear();
    const reply = rpcErrorSchema.parse(await server.handle(message));
    expect(reply.error.code).toBe(JSON_RPC_ERRORS.invalidParams);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each([
    'taskoid://task/not-an-id',
    'taskoid://task/INB-1',
    `taskoid://task/${PROJECT_1}`,
    `taskoid://task/${TASK_1}/extra`,
    'taskoid://project/not-an-id/agent-context',
    `taskoid://project/${TASK_1}/agent-context`,
    `taskoid://project/${PROJECT_1}/unknown`,
    'taskoid://epic/E-1',
    'file:///etc/passwd',
  ])('rejects invalid resource URI %s with -32002 without touching the API', async (uri) => {
    fetchSpy.mockClear();
    const reply = rpcErrorSchema.parse(await server.handle(rpc(99, 'resources/read', { uri })));
    expect(reply.error.code).toBe(JSON_RPC_ERRORS.resourceNotFound);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('MCP invalid tool arguments across all 13 tools', () => {
  const cases: readonly (readonly [string, string, Record<string, unknown>])[] = [
    ['get_context', 'unknown field', { extra: true }],
    ['get_context', 'empty cwd', { cwd: '' }],
    ['get_context', 'oversized cwd', { cwd: 'a'.repeat(4097) }],
    ['get_context', 'empty route', { route: '' }],
    ['get_context', 'oversized route', { route: 'r'.repeat(101) }],
    ['get_context', 'unknown include part', { include: ['comments'] }],
    ['get_context', 'too many include entries', { include: ['projects', 'statuses', 'labels', 'epics', 'tasks', 'tasks'] }],

    ['find_tasks', 'limit zero', { limit: 0 }],
    ['find_tasks', 'negative limit', { limit: -5 }],
    ['find_tasks', 'limit above max 100', { limit: 101 }],
    ['find_tasks', 'fractional limit', { limit: 1.5 }],
    ['find_tasks', 'string limit', { limit: '10' }],
    ['find_tasks', 'empty cursor', { cursor: '' }],
    ['find_tasks', 'oversized cursor', { cursor: 'c'.repeat(501) }],
    ['find_tasks', 'empty query', { query: '' }],
    ['find_tasks', 'oversized query', { query: 'q'.repeat(201) }],
    ['find_tasks', 'wrong projectId prefix', { projectId: TASK_1 }],
    ['find_tasks', 'bad statusId', { statusId: 'sts_invalid' }],
    ['find_tasks', 'too many fields', { fields: Array.from({ length: 41 }, (_, i) => `f${i}`) }],
    ['find_tasks', 'unknown field', { sort: 'asc' }],

    ['get_tasks', 'empty ids', { ids: [] }],
    ['get_tasks', 'more than 50 ids', { ids: Array.from({ length: 51 }, (_, i) => publicId('tsk', i + 1)) }],
    ['get_tasks', 'zero ref number', { ids: ['INB-0'] }],
    ['get_tasks', 'lowercase short ref', { ids: ['inb-1'] }],
    ['get_tasks', 'one-letter project key', { ids: ['A-1'] }],
    ['get_tasks', 'wrong prefix id', { ids: [PROJECT_1] }],
    ['get_tasks', 'unknown include value', { ids: [TASK_1], include: ['comments'] }],
    ['get_tasks', 'unknown field', { ids: [TASK_1], extra: 1 }],

    ['create_tasks', 'empty commandId', { commandId: '', items: [{ clientItemId: 'a', title: 'T' }] }],
    ['create_tasks', 'commandId with whitespace', { commandId: 'cmd 1', items: [{ clientItemId: 'a', title: 'T' }] }],
    ['create_tasks', 'commandId longer than 150', { commandId: 'c'.repeat(151), items: [{ clientItemId: 'a', title: 'T' }] }],
    ['create_tasks', 'empty items', { commandId: 'c1', items: [] }],
    ['create_tasks', 'more than 50 items', { commandId: 'c1', items: Array.from({ length: 51 }, (_, i) => ({ clientItemId: `i${i}`, title: 'T' })) }],
    ['create_tasks', 'blank title', { commandId: 'c1', items: [{ clientItemId: 'a', title: '   ' }] }],
    ['create_tasks', 'title over 500 chars', { commandId: 'c1', items: [{ clientItemId: 'a', title: 'x'.repeat(501) }] }],
    ['create_tasks', 'unknown field in item', { commandId: 'c1', items: [{ clientItemId: 'a', title: 'T', version: 2 }] }],
    ['create_tasks', 'invalid mode', { commandId: 'c1', items: [{ clientItemId: 'a', title: 'T' }], mode: 'force' }],

    ['update_tasks', 'empty items', { commandId: 'u1', items: [] }],
    ['update_tasks', 'more than 50 items', { commandId: 'u1', items: Array.from({ length: 51 }, (_, i) => ({ id: publicId('tsk', i + 1), set: { title: 'X' } })) }],
    ['update_tasks', 'short ref instead of tsk id', { commandId: 'u1', items: [{ id: 'INB-1', set: { title: 'X' } }] }],
    ['update_tasks', 'expectedVersion zero', { commandId: 'u1', items: [{ id: TASK_1, expectedVersion: 0, set: { title: 'X' } }] }],
    ['update_tasks', 'expectedVersion float', { commandId: 'u1', items: [{ id: TASK_1, expectedVersion: 1.5, set: { title: 'X' } }] }],
    ['update_tasks', 'empty set object', { commandId: 'u1', items: [{ id: TASK_1, set: {} }] }],
    ['update_tasks', 'unknown field in set', { commandId: 'u1', items: [{ id: TASK_1, set: { title: 'X', id: TASK_2 } }] }],

    ['complete_tasks', 'empty items', { commandId: 'k1', items: [] }],
    ['complete_tasks', 'more than 50 items', { commandId: 'k1', items: Array.from({ length: 51 }, (_, i) => ({ id: publicId('tsk', i + 1), action: 'complete' })) }],
    ['complete_tasks', 'invalid action', { commandId: 'k1', items: [{ id: TASK_1, action: 'delete' }] }],
    ['complete_tasks', 'expectedVersion negative', { commandId: 'k1', items: [{ id: TASK_1, action: 'complete', expectedVersion: -1 }] }],
    ['complete_tasks', 'unsupported occurrenceKey', { commandId: 'k1', items: [{ id: TASK_1, action: 'complete', occurrenceKey: '2026-12-01' }] }],
    ['complete_tasks', 'unknown field', { commandId: 'k1', items: [{ id: TASK_1, action: 'complete' }], cascade: true }],

    ['add_comments', 'empty items', { commandId: 'm1', items: [] }],
    ['add_comments', 'more than 50 items', { commandId: 'm1', items: Array.from({ length: 51 }, (_, i) => ({ taskId: TASK_1, clientCommentId: `c${i}`, body: 'hi' })) }],
    ['add_comments', 'clientCommentId with space', { commandId: 'm1', items: [{ taskId: TASK_1, clientCommentId: 'c 1', body: 'hi' }] }],
    ['add_comments', 'empty body', { commandId: 'm1', items: [{ taskId: TASK_1, clientCommentId: 'c1', body: '' }] }],
    ['add_comments', 'body over 15000 chars', { commandId: 'm1', items: [{ taskId: TASK_1, clientCommentId: 'c1', body: 'b'.repeat(15_001) }] }],
    ['add_comments', 'unsupported attachments', { commandId: 'm1', items: [{ taskId: TASK_1, clientCommentId: 'c1', body: 'hi', attachments: [{ uri: 'https://example.test/a.png' }] }] }],
    ['add_comments', 'unknown field', { commandId: 'm1', items: [{ taskId: TASK_1, clientCommentId: 'c1', body: 'hi', author: 'spoof' }] }],

    ['link_session', 'missing workLogId without env', { commandId: 'l1', taskIds: [TASK_1] }],
    ['link_session', 'bad workLogId', { commandId: 'l1', workLogId: 'bad', taskIds: [TASK_1] }],
    ['link_session', 'empty taskIds', { commandId: 'l1', workLogId: WORKLOG_1, taskIds: [] }],
    ['link_session', 'more than 50 taskIds', { commandId: 'l1', workLogId: WORKLOG_1, taskIds: Array.from({ length: 51 }, (_, i) => publicId('tsk', i + 1)) }],
    ['link_session', 'invalid relation', { commandId: 'l1', workLogId: WORKLOG_1, taskIds: [TASK_1], relation: 'blocks' }],
    ['link_session', 'unknown field', { commandId: 'l1', workLogId: WORKLOG_1, taskIds: [TASK_1], extra: 1 }],

    ['append_session_event', 'missing workLogId without env', { sourceEventId: 'e1', event: 'turn.completed' }],
    ['append_session_event', 'missing sourceEventId', { workLogId: WORKLOG_1, event: 'turn.completed' }],
    ['append_session_event', 'empty event', { workLogId: WORKLOG_1, sourceEventId: 'e1', event: '' }],
    ['append_session_event', 'wrong ended type', { workLogId: WORKLOG_1, sourceEventId: 'e1', event: 'turn.completed', ended: 'yes' }],
    ['append_session_event', 'unknown field', { workLogId: WORKLOG_1, sourceEventId: 'e1', event: 'turn.completed', unknown: 1 }],

    ['get_changes', 'leading-zero cursor', { cursor: '01' }],
    ['get_changes', 'negative cursor', { cursor: '-1' }],
    ['get_changes', 'non-numeric cursor', { cursor: 'seq_1' }],
    ['get_changes', 'limit zero', { limit: 0 }],
    ['get_changes', 'limit above 100', { limit: 101 }],
    ['get_changes', 'unknown field', { since: '0' }],

    ['list_epics', 'invalid state', { state: 'archived' }],
    ['list_epics', 'limit zero', { limit: 0 }],
    ['list_epics', 'limit above 100', { limit: 101 }],
    ['list_epics', 'empty cursor', { cursor: '' }],
    ['list_epics', 'unknown field', { projectId: PROJECT_1 }],

    ['create_epic', 'empty name', { commandId: 'ce1', epic: { name: '' } }],
    ['create_epic', 'name over 120 chars', { commandId: 'ce1', epic: { name: 'e'.repeat(121) } }],
    ['create_epic', 'targetOn before startOn', { commandId: 'ce1', epic: { name: 'E', startOn: '2026-12-10', targetOn: '2026-12-01' } }],
    ['create_epic', 'year zero date', { commandId: 'ce1', epic: { name: 'E', targetOn: '0000-01-01' } }],
    ['create_epic', 'unknown field in epic', { commandId: 'ce1', epic: { name: 'E', ref: 'E-1' } }],

    ['update_epic', 'neither set nor action', { commandId: 'ue1', id: EPIC_1 }],
    ['update_epic', 'both set and action', { commandId: 'ue1', id: EPIC_1, set: { name: 'A' }, action: 'start' }],
    ['update_epic', 'short ref instead of epc id', { commandId: 'ue1', id: 'E-1', action: 'start' }],
    ['update_epic', 'expectedVersion zero', { commandId: 'ue1', id: EPIC_1, expectedVersion: 0, action: 'start' }],
    ['update_epic', 'invalid openTasks', { commandId: 'ue1', id: EPIC_1, action: 'complete', openTasks: 'delete' }],
    ['update_epic', 'unknown field', { commandId: 'ue1', id: EPIC_1, action: 'start', force: true }],
  ];

  it('covers every registered MCP tool in the invalid-argument matrix', () => {
    const covered = new Set(cases.map(([name]) => name));
    expect([...covered].sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
  });

  it.each(cases)('%s rejects %s with validation error and zero HTTP calls', async (toolName, _label, args) => {
    const fetchSpy = vi.fn<typeof fetch>(async () => jsonResponse(200, { ok: true, data: {} }));
    const server = makeServer(fetchSpy);
    const reply = rpcResultSchema.parse(await server.handle(rpc(1, 'tools/call', { name: toolName, arguments: args })));
    const result = toolResultSchema.parse(reply.result);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      error: { code: 'validation', status: 400, instance: `mcp:tools/${toolName}` },
    });
    expect(toolByName(toolName)?.output.safeParse(result.structuredContent).success).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('MCP fine-grained scope enforcement matrix', () => {
  const toolMinimumScopes: readonly (readonly [string, readonly string[]])[] = [
    ['get_context', ['profile:read']],
    ['find_tasks', ['tasks:read']],
    ['get_tasks', ['tasks:read']],
    ['create_tasks', ['tasks:update', 'tasks:create']],
    ['update_tasks', ['tasks:update']],
    ['complete_tasks', ['tasks:update', 'tasks:complete']],
    ['add_comments', ['comments:create']],
    ['link_session', ['worklogs:write']],
    ['append_session_event', ['worklogs:write']],
    ['get_changes', ['changes:read']],
    ['list_epics', ['epics:read']],
    ['create_epic', ['epics:write']],
    ['update_epic', ['epics:write']],
  ];

  it('covers every tool in the minimum-scope matrix', () => {
    expect(toolMinimumScopes.map(([name]) => name).sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
  });

  it.each(toolMinimumScopes)('requires exact scopes for %s and denies missing any single scope before connecting', async (toolName, requiredScopes) => {
    const fullMinimal: McpTokenGrant = { scopes: requiredScopes, projectAccess: { mode: 'all_including_future' } };
    expect(toolAllowed(fullMinimal, toolName)).toBe(true);

    const listedMinimal: McpTokenGrant = { scopes: requiredScopes, projectAccess: { mode: 'listed' } };
    expect(toolAllowed(listedMinimal, toolName)).toBe(true);

    for (const omitted of requiredScopes) {
      const reduced: McpTokenGrant = {
        scopes: API_TOKEN_SCOPES.filter((scope) => scope !== omitted),
        projectAccess: { mode: 'all_including_future' },
      };
      expect(toolAllowed(reduced, toolName), `omitted ${omitted}`).toBe(false);
      const connect = vi.fn(async () => ok(createMcpApi({ baseUrl: 'http://api.test', fetchImpl: async () => jsonResponse(200, {}), headers: () => ({}) })));
      const server = createMcpServer({ connect, grant: reduced, newRequestId: () => 'scope-req' });
      const listed = z.object({ tools: z.array(z.object({ name: z.string() })) }).parse(
        rpcResultSchema.parse(await server.handle(rpc(1, 'tools/list'))).result,
      );
      expect(listed.tools.map((tool) => tool.name)).not.toContain(toolName);
      const call = toolResultSchema.parse(
        rpcResultSchema.parse(await server.handle(rpc(2, 'tools/call', { name: toolName, arguments: {} }))).result,
      );
      expect(call.isError).toBe(true);
      expect(call.structuredContent).toMatchObject({ ok: false, error: { code: 'forbidden', status: 403 } });
      expect(connect).not.toHaveBeenCalled();
    }

    const selfIssueOnly: McpTokenGrant = { scopes: [PAT_ISSUE_SCOPE, ...requiredScopes], projectAccess: { mode: 'all_including_future' } };
    expect(toolAllowed(selfIssueOnly, toolName)).toBe(false);
  });

  it.each([
    ['task', `taskoid://task/${TASK_1}`, MCP_RESOURCE_ACCESS.task, ['tasks:read']],
    ['projectContext', `taskoid://project/${PROJECT_1}/agent-context`, MCP_RESOURCE_ACCESS.projectContext, ['projects:read', 'tasks:read']],
  ] as const)('enforces every required scope on %s resource reads', async (_name, uri, access, requiredScopes) => {
    expect(grantAllows({ scopes: requiredScopes, projectAccess: { mode: 'all_including_future' } }, access)).toBe(true);
    for (const omitted of requiredScopes) {
      const grant: McpTokenGrant = { scopes: API_TOKEN_SCOPES.filter((scope) => scope !== omitted), projectAccess: { mode: 'all_including_future' } };
      expect(grantAllows(grant, access), `omitted ${omitted}`).toBe(false);
      const connect = vi.fn(async () => ok(createMcpApi({ baseUrl: 'http://api.test', fetchImpl: async () => jsonResponse(200, {}), headers: () => ({}) })));
      const server = createMcpServer({ connect, grant, newRequestId: () => 'res-scope' });
      const reply = rpcErrorSchema.parse(await server.handle(rpc(1, 'resources/read', { uri })));
      expect(reply.error.code).toBe(JSON_RPC_ERRORS.invalidParams);
      expect(reply.error.data).toMatchObject({ uri, problem: { code: 'forbidden', status: 403 } });
      expect(connect).not.toHaveBeenCalled();
    }
  });
});

describe('MCP error taxonomy mapping across all 22 error codes', () => {
  it.each(ERROR_CODES)('maps API %s through tools/call into a schema-valid RFC 9457 isError result', async (code) => {
    const server = makeServer(async () => problemResponse(code, `Failure ${code}`, '/api/v1/tasks'));
    const reply = rpcResultSchema.parse(await server.handle(rpc(1, 'tools/call', { name: 'find_tasks', arguments: {} })));
    const result = toolResultSchema.parse(reply.result);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      error: {
        code,
        status: HTTP_STATUS_BY_ERROR_CODE[code],
        retryable: RETRYABLE_BY_ERROR_CODE[code],
        detail: `Failure ${code}`,
        details: { reason: `case_${code}` },
      },
    });
    expect(JSON.parse(result.content[0]?.text ?? '')).toEqual(result.structuredContent);
    expect(toolByName('find_tasks')?.output.safeParse(result.structuredContent).success).toBe(true);
  });

  it.each(ERROR_CODES)('maps API %s through resources/read to the right JSON-RPC code and problem payload', async (code) => {
    const uri = `taskoid://task/${TASK_1}`;
    const server = makeServer(async () => problemResponse(code, `Resource failure ${code}`, `/api/v1/tasks/${TASK_1}`));
    const reply = rpcErrorSchema.parse(await server.handle(rpc(2, 'resources/read', { uri })));
    expect(reply.error.code).toBe(code === 'not_found' ? JSON_RPC_ERRORS.resourceNotFound : JSON_RPC_ERRORS.internalError);
    expect(reply.error.data).toMatchObject({
      uri,
      problem: {
        code,
        status: HTTP_STATUS_BY_ERROR_CODE[code],
        retryable: RETRYABLE_BY_ERROR_CODE[code],
        detail: `Resource failure ${code}`,
      },
    });
  });
});

describe('MCP timeouts, aborts and transport failures', () => {
  it.each([
    ['AbortError throw', async () => { throw new DOMException('Aborted', 'AbortError'); }],
    ['TimeoutError throw', async () => { throw new DOMException('Timed out', 'TimeoutError'); }],
    ['504 HTML gateway timeout', async () => new Response('<html>504</html>', { status: 504, headers: { 'content-type': 'text/html' } })],
    ['503 plain text unavailable', async () => new Response('maintenance', { status: 503, headers: { 'content-type': 'text/plain' } })],
  ] as const)('resilientFetch turns %s into a retryable 503 unavailable problem', async (_label, fetchImpl) => {
    const response = await resilientFetch(fetchImpl)('http://api.test/api/v1/tasks');
    expect(response.status).toBe(503);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(problemSchema.parse(await response.json())).toMatchObject({
      code: 'unavailable',
      status: 503,
      retryable: true,
      instance: '/api/v1/tasks',
    });
  });

  it('resilientFetch preserves a structured 503 application/problem+json from the API', async () => {
    const backend = problemResponse('sign_in_unavailable', 'Upstream down', '/api/v1/tasks');
    const response = await resilientFetch(async () => backend)('http://api.test/api/v1/tasks');
    expect(response.status).toBe(503);
    expect(problemSchema.parse(await response.json())).toMatchObject({
      code: 'sign_in_unavailable',
      detail: 'Upstream down',
      retryable: false,
    });
  });

  it('aborts get_tasks between items and stops collectEach on fatal transport errors but continues on not_found', async () => {
    const t1 = taskFixture({ id: uuidFor(1), ref: 'INB-1' });
    const controller = new AbortController();
    const seen: string[] = [];
    const server = makeServer(async (input) => {
      const path = new URL(String(input)).pathname;
      seen.push(path);
      if (path.endsWith(TASK_1)) {
        controller.abort();
        return jsonResponse(200, { ok: true, data: { task: { ...taskToWire(t1), openBlockerCount: 0, openBlockerRef: null }, labels: [], relations: [] } });
      }
      return jsonResponse(200, { ok: true, data: {} });
    });
    const aborted = toolResultSchema.parse(
      rpcResultSchema.parse(await server.handle(rpc(1, 'tools/call', { name: 'get_tasks', arguments: { ids: [TASK_1, TASK_2] } }), { signal: controller.signal })).result,
    );
    expect(aborted.isError).toBe(true);
    expect(aborted.structuredContent).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(seen).toEqual([`/api/v1/tasks/${TASK_1}`]);

    for (const fatalCode of ['auth_required', 'unauthorized', 'rate_limited', 'unavailable'] as const) {
      const calls: string[] = [];
      const fatalServer = makeServer(async (input) => {
        calls.push(new URL(String(input)).pathname);
        return problemResponse(fatalCode, `Fatal ${fatalCode}`, '/api/v1/tasks');
      });
      const reply = toolResultSchema.parse(
        rpcResultSchema.parse(await fatalServer.handle(rpc(2, 'tools/call', { name: 'get_tasks', arguments: { ids: [TASK_1, TASK_2] } }))).result,
      );
      expect(reply.isError, fatalCode).toBe(true);
      expect(reply.structuredContent.error?.code).toBe(fatalCode);
      expect(calls).toHaveLength(1);
    }

    const partialCalls: string[] = [];
    const partialServer = makeServer(async (input) => {
      const path = new URL(String(input)).pathname;
      partialCalls.push(path);
      if (path.endsWith(TASK_1)) return jsonResponse(404, toProblem(notFound('Missing'), { instance: path, requestId: 'r1' }), 'application/problem+json');
      return jsonResponse(200, { ok: true, data: { task: { ...taskToWire(t1), id: TASK_2, openBlockerCount: 0, openBlockerRef: null }, labels: [], relations: [] } });
    });
    const partial = toolResultSchema.parse(
      rpcResultSchema.parse(await partialServer.handle(rpc(3, 'tools/call', { name: 'get_tasks', arguments: { ids: [TASK_1, TASK_2] } }))).result,
    );
    expect(partial.isError).toBeUndefined();
    expect(partialCalls).toEqual([`/api/v1/tasks/${TASK_1}`, `/api/v1/tasks/${TASK_2}`]);
    expect(partial.structuredContent.data).toMatchObject({
      items: [{ id: TASK_1, ok: false, error: { code: 'not_found' } }, { id: TASK_2, ok: true }],
    });
  });

  it('aborts link_session mid-loop and reports unavailable without sending remaining links', async () => {
    const controller = new AbortController();
    const calls: string[] = [];
    const server = makeServer(async (input) => {
      const path = new URL(String(input)).pathname;
      calls.push(path);
      controller.abort();
      return jsonResponse(200, {
        ok: true,
        data: {
          workLog: {
            id: WORKLOG_1, projectId: null, actorId: null, installationId: null, agentKind: 'codex', provider: null,
            nativeSessionId: 's', nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null,
            agentType: null, parentWorkLogId: null, t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'mac',
            cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null, commitSha: null, worktreePath: null, resume: null,
            modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [], state: 'active',
            evidenceLevel: 'client-reported', startedAt: NOW, lastActivityAt: NOW, endedAt: null, localSequence: 0, version: 1,
            open: { kind: 'terminal', agentKind: 'codex', sessionId: 's', host: 'mac', cwd: null, argv: ['codex', 'resume', 's'] },
          },
          link: { taskId: TASK_1, relation: 'primary' },
        },
      });
    }, { workLogId: () => WORKLOG_1 });

    const reply = toolResultSchema.parse(
      rpcResultSchema.parse(await server.handle(
        rpc(1, 'tools/call', { name: 'link_session', arguments: { commandId: 'lnk-abort', taskIds: [TASK_1, TASK_2] } }),
        { signal: controller.signal },
      )).result,
    );
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(calls).toHaveLength(1);
  });

  it('handles AbortSignal.timeout cleanly on tools/call and resources/read', async () => {
    const hangingFetch: typeof fetch = (_input, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'));
      }, { once: true });
    });
    const server = makeServer(hangingFetch);

    const toolReply = toolResultSchema.parse(
      rpcResultSchema.parse(await server.handle(
        rpc(1, 'tools/call', { name: 'find_tasks', arguments: {} }),
        { signal: AbortSignal.timeout(15) },
      )).result,
    );
    expect(toolReply.isError).toBe(true);
    expect(toolReply.structuredContent).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });

    const resourceReply = rpcErrorSchema.parse(await server.handle(
      rpc(2, 'resources/read', { uri: `taskoid://project/${PROJECT_1}/agent-context` }),
      { signal: AbortSignal.timeout(15) },
    ));
    expect(resourceReply.error.code).toBe(JSON_RPC_ERRORS.internalError);
    expect(resourceReply.error.data).toMatchObject({ problem: { code: 'unavailable', retryable: true } });
  });

  it('propagates a timeout inside get_context parallel fetches without leaving an unhandled rejection', async () => {
    const server = makeServer(async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/api/v1/me') return jsonResponse(200, { ok: true, data: me });
      if (path === '/api/v1/tasks') {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Timed out', 'TimeoutError')), { once: true });
        });
      }
      return jsonResponse(200, { ok: true, data: { items: [], nextCursor: null } });
    });
    const reply = toolResultSchema.parse(
      rpcResultSchema.parse(await server.handle(
        rpc(1, 'tools/call', { name: 'get_context', arguments: { include: ['tasks', 'projects'] } }),
        { signal: AbortSignal.timeout(20) },
      )).result,
    );
    expect(reply.isError).toBe(true);
    expect(reply.structuredContent).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: true } });
  });

  it('returns an internal error without leaking details if an unexpected exception occurs in resources/read', async () => {
    const server = createMcpServer({
      connect: async () => { throw new Error('secret-db-credentials'); },
      newRequestId: () => 'err-res',
    });
    const reply = rpcErrorSchema.parse(await server.handle(rpc(1, 'resources/read', { uri: `taskoid://task/${TASK_1}` })));
    expect(reply.error.code).toBe(JSON_RPC_ERRORS.internalError);
    expect(JSON.stringify(reply)).not.toContain('secret-db-credentials');
  });

  it('allows list_epics pagination boundary limits 1 and 100 while rejecting 0 and 101', async () => {
    const progress = { total: 0, notStarted: 0, started: 0, completed: 0, cancelled: 0, percent: null, points: null };
    const seenLimits: (string | null)[] = [];
    const server = makeServer(async (input) => {
      const url = new URL(String(input));
      seenLimits.push(url.searchParams.get('limit'));
      return jsonResponse(200, { ok: true, data: { items: [epicToWire(epicFixture(1), progress)], nextCursor: null } });
    });
    for (const validLimit of [1, 100]) {
      const reply = toolResultSchema.parse(
        rpcResultSchema.parse(await server.handle(rpc(validLimit, 'tools/call', { name: 'list_epics', arguments: { limit: validLimit } }))).result,
      );
      expect(reply.isError).toBeUndefined();
    }
    expect(seenLimits).toEqual(['1', '100']);
  });
});
