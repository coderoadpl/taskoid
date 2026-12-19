import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { API_PATHS } from '@taskoid/contract';
import { appError, err, forbidden, ok, type Identity } from '@taskoid/domain';
import {
  JSON_RPC_ERRORS, LATEST_PROTOCOL_VERSION, LEGACY_PROTOCOL_VERSION, MCP_METHODS, SUPPORTED_PROTOCOL_VERSIONS, classifyMessage,
  createMcpApi, createMcpServer, decodeHeaderValue, expectedMcpName, isSupportedProtocolVersion, requestedProtocolVersion, rpcError,
  type JsonRpcId, type McpServer, type McpTokenGrant,
} from '@taskoid/mcp';

import { bearerApiToken } from './api-token-auth.js';
import type { AppDeps } from './composition.js';
import { streamExchange } from './mcp-sse.js';
import { MCP_PATH } from './mcp-path.js';
import { inheritNativeIngress } from './native-ingress.js';
import { markMcpRequest } from './oauth-audience.js';
import { mcpResourceMetadataUrl } from './oauth-routes.js';
import { respond } from './respond.js';
import { APP_VERSION } from './version.js';

type Vars = { Variables: { identity: Identity; sessionId: string | null } };
type McpContext = Context<Vars>;

const NOT_FORWARDED = new Set([
  'accept', 'accept-encoding', 'connection', 'content-length', 'content-type', 'idempotency-key', 'if-match',
  'last-event-id', 'taskoid-source', 'transfer-encoding',
]);

const JSON_HEADERS = { 'content-type': 'application/json', 'cache-control': 'no-store' };

const forwardedHeaders = (source: Headers): Record<string, string> => {
  const headers: Record<string, string> = {};
  source.forEach((value, name) => {
    if (!NOT_FORWARDED.has(name) && !name.startsWith('mcp-')) headers[name] = value;
  });
  return { ...headers, 'Taskoid-Source': 'mcp' };
};

const rpcFailure = (status: number, id: JsonRpcId | null, code: number, message: string, data?: unknown) =>
  new Response(JSON.stringify(rpcError(id, code, message, data)), { status, headers: JSON_HEADERS });

const unsupportedVersion = (id: JsonRpcId | null, requested: string) =>
  rpcFailure(400, id, JSON_RPC_ERRORS.unsupportedProtocolVersion, 'Unsupported protocol version', { supported: [...SUPPORTED_PROTOCOL_VERSIONS], requested });

const headerMismatch = (id: JsonRpcId | null, message: string) => rpcFailure(400, id, JSON_RPC_ERRORS.headerMismatch, message);

const validateClientResponse = (c: McpContext): Response | null => {
  const headerVersion = c.req.header('mcp-protocol-version');
  if (headerVersion === undefined || headerVersion === LEGACY_PROTOCOL_VERSION) return null;
  if (!isSupportedProtocolVersion(headerVersion)) return unsupportedVersion(null, headerVersion);
  return rpcFailure(400, null, JSON_RPC_ERRORS.invalidRequest, `MCP ${LATEST_PROTOCOL_VERSION} accepts no JSON-RPC responses from clients`);
};

interface Envelope {
  id: JsonRpcId | null;
  method: string;
  params: Record<string, unknown> | undefined;
  isRequest: boolean;
}

const decodedHeader = (c: McpContext, name: string): string | null | undefined => {
  const raw = c.req.header(name);
  return raw === undefined ? undefined : decodeHeaderValue(raw);
};

const validateHeaders = (c: McpContext, envelope: Envelope): Response | null => {
  const { id, method, params, isRequest } = envelope;
  const headerVersion = c.req.header('mcp-protocol-version');
  if (headerVersion !== undefined && !isSupportedProtocolVersion(headerVersion)) return unsupportedVersion(id, headerVersion);
  const metaVersion = requestedProtocolVersion(params);
  if (metaVersion !== undefined && !isSupportedProtocolVersion(metaVersion)) return unsupportedVersion(id, metaVersion);
  const methodHeader = decodedHeader(c, 'mcp-method');
  if (methodHeader !== undefined && methodHeader !== method) return headerMismatch(id, 'Mcp-Method does not match the request method');
  const expectedName = expectedMcpName(method, params);
  const nameHeader = decodedHeader(c, 'mcp-name');
  if (nameHeader !== undefined && expectedName !== undefined && nameHeader !== expectedName) return headerMismatch(id, 'Mcp-Name does not match the request');
  if (headerVersion === undefined) {
    return metaVersion === LATEST_PROTOCOL_VERSION ? headerMismatch(id, `MCP-Protocol-Version ${LATEST_PROTOCOL_VERSION} is required by _meta`) : null;
  }
  if (metaVersion !== undefined && metaVersion !== headerVersion) return headerMismatch(id, 'MCP-Protocol-Version does not match _meta protocolVersion');
  if (headerVersion === LEGACY_PROTOCOL_VERSION) return null;
  if (methodHeader === undefined) return headerMismatch(id, 'Mcp-Method is required');
  if (isRequest && metaVersion === undefined) return headerMismatch(id, 'A request must carry _meta protocolVersion');
  return typeof expectedName === 'string' && nameHeader === undefined ? headerMismatch(id, 'Mcp-Name is required') : null;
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
    markMcpRequest(request);
    request.signal.throwIfAborted();
    return app.fetch(request);
  };

  const dispatch = async (c: McpContext, server: McpServer, message: unknown, envelope: Envelope): Promise<Response> => {
    const signal = c.req.raw.signal;
    const wantsStream = envelope.method === 'subscriptions/listen' || (c.req.header('accept')?.includes('text/event-stream') ?? false);
    if (envelope.isRequest && wantsStream) {
      return streamExchange(signal, async (cancelled, send) => server.handle(message, { signal: cancelled, notify: send }),
        rpcError(envelope.id, JSON_RPC_ERRORS.internalError, 'Internal error'));
    }
    let reply;
    try {
      reply = await server.handle(message, { signal });
    } catch {
      return rpcFailure(500, envelope.id, JSON_RPC_ERRORS.internalError, 'Internal error');
    }
    if (reply === null) return new Response(null, { status: 202 });
    return new Response(JSON.stringify(reply), { status: 200, headers: JSON_HEADERS });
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
      let message: unknown;
      try {
        message = JSON.parse(await c.req.text());
      } catch {
        return rpcFailure(400, null, JSON_RPC_ERRORS.parseError, 'Parse error');
      }
      const classified = classifyMessage(message);
      if (classified.kind === 'invalid') return rpcFailure(400, classified.id, JSON_RPC_ERRORS.invalidRequest, 'Invalid JSON-RPC message');
      if (classified.kind === 'response') {
        const rejected = validateClientResponse(c);
        if (rejected !== null) return rejected;
      }
      const envelope: Envelope | null = classified.kind === 'request'
        ? { id: classified.request.id, method: classified.request.method, params: classified.request.params, isRequest: true }
        : classified.kind === 'notification'
          ? { id: null, method: classified.notification.method, params: classified.notification.params, isRequest: false }
          : null;
      if (envelope !== null) {
        const invalidHeaders = validateHeaders(c, envelope);
        if (invalidHeaders !== null) return invalidHeaders;
        if (envelope.isRequest && !MCP_METHODS.has(envelope.method)) {
          return rpcFailure(404, envelope.id, JSON_RPC_ERRORS.methodNotFound, `Method not found: ${envelope.method}`);
        }
      }

      const outer = ingress.get(c) ?? c.req.raw;
      const baseUrl = new URL(outer.url).origin;
      const headers = forwardedHeaders(outer.headers);
      const fetchImpl = inProcessFetch(outer);
      const authRequired = () => {
        const response = respond(c.req, err(appError('auth_required', 'Sign in or send a bearer token to use the MCP endpoint')));
        response.headers.set('WWW-Authenticate', deps.oauthSettings === null
          ? 'Bearer realm="taskoid"'
          : `Bearer realm="taskoid", resource_metadata="${mcpResourceMetadataUrl(deps.oauthSettings)}"`);
        return response;
      };
      let grant: McpTokenGrant | undefined;
      if (!deps.tailscaleOwner && bearerApiToken(outer.headers) !== null) {
        const principal = await deps.authPort.getAuthenticatedUser(outer.headers, { dryRun: true });
        if (principal?.apiToken === undefined) return authRequired();
        grant = { scopes: principal.apiToken.scopes, projectAccess: principal.apiToken.projectAccess };
      }
      const me = await fetchImpl(new URL(API_PATHS.me, baseUrl), { headers });
      if (me.status === 401) return authRequired();
      if (!me.ok) return me;

      const api = createMcpApi({ baseUrl, fetchImpl, headers: () => headers });
      const server = createMcpServer({
        connect: async () => ok(api), serverInfo: { name: 'taskoid', version: APP_VERSION }, ...(grant === undefined ? {} : { grant }),
      });
      if (envelope === null) return new Response(null, { status: 202 });
      return dispatch(c, server, message, envelope);
    },
  );

  app.on(['GET', 'DELETE'], MCP_PATH, () => new Response(null, { status: 405, headers: { Allow: 'POST' } }));
};
