import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { API_TOKEN_SCOPES } from '@taskoid/domain';
import { createApiClient } from '@taskoid/client';

import { createMcpServer } from './server.js';
import { MCP_TOOL_ACCESS, grantAllows, toolAllowed, type McpTokenGrant } from './tool-access.js';
import { TOOLS } from './tools.js';

const READ_ONLY: McpTokenGrant = {
  scopes: ['profile:read', 'workspace:read', 'projects:read', 'tasks:read', 'comments:read', 'labels:read', 'epics:read', 'worklogs:read', 'changes:read'],
  projectAccess: { mode: 'all_including_future' },
};
const EVERYTHING: McpTokenGrant = { scopes: [...API_TOKEN_SCOPES], projectAccess: { mode: 'all_including_future' } };
const READ_TOOLS = ['get_context', 'find_tasks', 'get_tasks', 'get_changes', 'list_epics'];
const WRITE_TOOLS = ['create_tasks', 'update_tasks', 'complete_tasks', 'add_comments', 'link_session', 'append_session_event', 'create_epic', 'update_epic'];

const toolsListSchema = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) });
const callResultSchema = z.object({
  result: z.object({ isError: z.boolean().optional(), structuredContent: z.object({ ok: z.boolean(), error: z.object({ code: z.string() }).optional() }) }),
});

const serverWith = (grant: McpTokenGrant | undefined) => {
  const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true, data: { items: [], nextSeq: '0', hasMore: false } }), {
    status: 200, headers: { 'content-type': 'application/json' },
  }));
  const connect = vi.fn(async () => ({ ok: true as const, value: () => createApiClient({ baseUrl: 'http://taskoid.test', fetchImpl, headers: () => ({}) }) }));
  return { server: createMcpServer({ connect, ...(grant === undefined ? {} : { grant }) }), connect, fetchImpl };
};

const listTools = async (grant: McpTokenGrant | undefined) => {
  const { server } = serverWith(grant);
  const reply = toolsListSchema.parse(await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }));
  return reply.result.tools.map((tool) => tool.name);
};

describe('MCP per-tool token scopes', () => {
  it('declares the access of every tool', () => {
    expect(Object.keys(MCP_TOOL_ACCESS).sort()).toEqual(TOOLS.map((tool) => tool.name).sort());
  });

  it('keeps every tool for a session caller and a full-scope token', async () => {
    const all = TOOLS.map((tool) => tool.name);
    expect(await listTools(undefined)).toEqual(all);
    expect(await listTools(EVERYTHING)).toEqual(all);
  });

  it('SEC-32: a read-only token lists and reaches only the read tools', async () => {
    expect((await listTools(READ_ONLY)).sort()).toEqual([...READ_TOOLS].sort());
    for (const name of READ_TOOLS) expect(toolAllowed(READ_ONLY, name), name).toBe(true);
    for (const name of WRITE_TOOLS) expect(toolAllowed(READ_ONLY, name), name).toBe(false);
  });

  it('SEC-32: a write tool called with a read-only token is denied before any API call', async () => {
    const { server, connect, fetchImpl } = serverWith(READ_ONLY);
    for (const [index, name] of WRITE_TOOLS.entries()) {
      const reply = callResultSchema.parse(await server.handle({ jsonrpc: '2.0', id: index, method: 'tools/call', params: { name, arguments: {} } }));
      expect(reply.result.isError).toBe(true);
      expect(reply.result.structuredContent).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    }
    expect(connect).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a read tool called with a read-only token reaches the API', async () => {
    const { server, fetchImpl } = serverWith(READ_ONLY);
    const reply = callResultSchema.parse(await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_changes', arguments: { cursor: '0' } } }));
    expect(reply.result.structuredContent.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('needs the specific write scope a tool performs, not only the route scope', () => {
    const update: McpTokenGrant = { ...READ_ONLY, scopes: [...READ_ONLY.scopes, 'tasks:update'] };
    expect(toolAllowed(update, 'update_tasks')).toBe(true);
    expect(toolAllowed(update, 'create_tasks')).toBe(false);
    expect(toolAllowed(update, 'complete_tasks')).toBe(false);
    expect(toolAllowed({ ...update, scopes: [...update.scopes, 'tasks:complete'] }, 'complete_tasks')).toBe(true);
  });

  it('a project-limited token reaches only tools whose routes enforce project access', () => {
    const listed: McpTokenGrant = { ...EVERYTHING, projectAccess: { mode: 'listed' } };
    expect([...READ_TOOLS, ...WRITE_TOOLS].filter((name) => !toolAllowed(listed, name))).toEqual([]);
    expect(grantAllows(listed, { routes: ['tasksBulk', 'projectCreate'] })).toBe(false);
    expect(grantAllows(EVERYTHING, { routes: ['tasksBulk', 'projectCreate'] })).toBe(true);
  });

  it('denies an unknown tool name to a token', () => {
    expect(toolAllowed(EVERYTHING, 'drop_workspace')).toBe(false);
  });

  it('denies a resource read the token cannot reach', async () => {
    const { server, connect } = serverWith({ ...READ_ONLY, scopes: ['profile:read'] });
    const reply = z.object({ error: z.object({ data: z.object({ problem: z.object({ code: z.string() }) }) }) })
      .parse(await server.handle({ jsonrpc: '2.0', id: 1, method: 'resources/read', params: { uri: 'taskoid://task/tsk_01j0000000e008000000000001' } }));
    expect(reply.error.data.problem.code).toBe('forbidden');
    expect(connect).not.toHaveBeenCalled();
  });
});
