import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { API_PATHS } from '@taskoid/contract';
import { appError, err, forbidden, ok, type Identity } from '@taskoid/domain';
import { JSON_RPC_ERRORS, createMcpApi, createMcpServer, isSupportedProtocolVersion, type McpServer } from '@taskoid/mcp';

import type { AppDeps } from './composition.js';
import { MCP_PATH } from './mcp-path.js';
import { inheritNativeIngress } from './native-ingress.js';
import { respond } from './respond.js';
import { APP_VERSION } from './version.js';

type Vars = { Variables: { identity: Identity; sessionId: string | null } };
type McpContext = Context<Vars>;

const KEEPALIVE_MS = 15_000;
const NOT_FORWARDED = new Set([
  'accept', 'accept-encoding', 'connection', 'content-length', 'content-type', 'idempotency-key', 'if-match',
  'last-event-id', 'taskoid-source', 'transfer-encoding',
]);

const envelopeSchema = z.looseObject({ method: z.unknown(), params: z.unknown() });
const toolCallSchema = z.looseObject({ name: z.unknown() });
const requestSchema = z.object({ id: z.union([z.string(), z.number()]), method: z.string() });

const forwardedHeaders = (source: Headers): Record<string, string> => {
  const headers: Record<string, string> = {};
  source.forEach((value, name) => {
    if (!NOT_FORWARDED.has(name) && !name.startsWith('mcp-')) headers[name] = value;
  });
  return { ...headers, 'Taskoid-Source': 'mcp' };
};

const rpcFailure = (status: number, code: number, message: string, id: string | number | null = null) =>
  new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const sseFrame = (text: string) => new TextEncoder().encode(text);

const streamReply = (pending: Promise<unknown>) => {
  let keepalive: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      keepalive = setInterval(() => controller.enqueue(sseFrame(': keepalive\n\n')), KEEPALIVE_MS);
      void pending
        .then((reply) => controller.enqueue(sseFrame(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)))
        .finally(() => {
          clearInterval(keepalive);
          controller.enqueue(sseFrame(': done\n\n'));
          controller.close();
        });
    },
    cancel() {
      clearInterval(keepalive);
    },
  });
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' },
  });
};

const headerMismatch = (c: McpContext, message: unknown): string | null => {
  const envelope = envelopeSchema.safeParse(message);
  if (!envelope.success) return null;
  const method = c.req.header('mcp-method');
  if (method !== undefined && method !== envelope.data.method) return 'Mcp-Method does not match the request method';
  const name = c.req.header('mcp-name');
  if (name === undefined || envelope.data.method !== 'tools/call') return null;
  const params = toolCallSchema.safeParse(envelope.data.params);
  return params.success && params.data.name === name ? null : 'Mcp-Name does not match params.name';
};

export const registerMcpRoute = (app: Hono<Vars>, deps: AppDeps) => {
  const trustedOrigin = (c: McpContext) => {
    if (deps.tailscaleOwner) return deps.tailscaleOwner.settings.origin;
    const target = new URL(c.req.url);
    target.protocol = deps.publicProtocol;
    return target.origin;
  };

  const inProcessFetch = (outer: Request): typeof fetch => async (input, init) => {
    const request = new Request(input, init);
    inheritNativeIngress(outer, request);
    return app.fetch(request);
  };

  const dispatch = (c: McpContext, server: McpServer, message: unknown) => {
    const pending = server.handle(message);
    if (!requestSchema.safeParse(message).success) return pending.then(() => new Response(null, { status: 202 }));
    if (c.req.header('accept')?.includes('text/event-stream')) {
      return Promise.resolve(streamReply(pending.catch(() => ({
        jsonrpc: '2.0', id: requestSchema.parse(message).id, error: { code: JSON_RPC_ERRORS.internalError, message: 'Internal error' },
      }))));
    }
    return pending.then((reply) => new Response(JSON.stringify(reply), {
      status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
    }));
  };

  const ingress = new WeakMap<McpContext, Request>();

  app.post(
    MCP_PATH,
    async (c, next) => {
      ingress.set(c, c.req.raw);
      await next();
    },
    bodyLimit({
      maxSize: 100 * 1024,
      onError: (c) => respond(c.req, err(appError('payload_too_large', 'Request body exceeds the 100KB limit'))),
    }),
    async (c) => {
      const origin = c.req.header('origin');
      if (origin !== undefined && origin !== trustedOrigin(c)) {
        return respond(c.req, err(forbidden('MCP requests require the configured Origin')));
      }
      const version = c.req.header('mcp-protocol-version');
      if (version !== undefined && !isSupportedProtocolVersion(version)) {
        return rpcFailure(400, JSON_RPC_ERRORS.invalidRequest, `Unsupported MCP-Protocol-Version: ${version}`);
      }
      let message: unknown;
      try {
        message = JSON.parse(await c.req.text());
      } catch {
        return rpcFailure(400, JSON_RPC_ERRORS.parseError, 'Parse error');
      }
      const mismatch = headerMismatch(c, message);
      if (mismatch !== null) {
        const id = requestSchema.safeParse(message);
        return rpcFailure(400, JSON_RPC_ERRORS.invalidRequest, mismatch, id.success ? id.data.id : null);
      }

      const outer = ingress.get(c) ?? c.req.raw;
      const baseUrl = new URL(outer.url).origin;
      const headers = forwardedHeaders(outer.headers);
      const fetchImpl = inProcessFetch(outer);
      const me = await fetchImpl(new URL(API_PATHS.me, baseUrl), { headers });
      if (me.status === 401) {
        const response = respond(c.req, err(appError('auth_required', 'Sign in or send a bearer token to use the MCP endpoint')));
        response.headers.set('WWW-Authenticate', 'Bearer realm="taskoid"');
        return response;
      }
      if (!me.ok) return me;

      const api = createMcpApi({ baseUrl, fetchImpl, headers: () => headers });
      const server = createMcpServer({ connect: async () => ok(api), serverInfo: { name: 'taskoid', version: APP_VERSION } });
      return dispatch(c, server, message);
    },
  );

  app.on(['GET', 'DELETE'], MCP_PATH, () => new Response(null, { status: 405, headers: { Allow: 'POST' } }));
};
