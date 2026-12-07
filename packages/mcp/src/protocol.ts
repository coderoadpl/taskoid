import { z } from 'zod';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
export const LEGACY_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[1];
export type ProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export const isSupportedProtocolVersion = (value: string): value is ProtocolVersion =>
  SUPPORTED_PROTOCOL_VERSIONS.some((version) => version === value);

export const JSON_RPC_ERRORS = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  resourceNotFound: -32002,
  headerMismatch: -32020,
  unsupportedProtocolVersion: -32022,
} as const;

export const META_PROTOCOL_VERSION = 'io.modelcontextprotocol/protocolVersion';
export const META_SUBSCRIPTION_ID = 'io.modelcontextprotocol/subscriptionId';
export const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo';

const jsonRpcIdSchema = z.union([z.string(), z.int()]);
export type JsonRpcId = z.infer<typeof jsonRpcIdSchema>;

const paramsSchema = z.record(z.string(), z.unknown());

const jsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'), id: jsonRpcIdSchema, method: z.string().min(1), params: paramsSchema.optional(),
});
export type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>;

const jsonRpcNotificationSchema = z.object({ jsonrpc: z.literal('2.0'), method: z.string().min(1), params: paramsSchema.optional() });
type JsonRpcNotification = z.infer<typeof jsonRpcNotificationSchema>;

const jsonRpcSuccessSchema = z.object({ jsonrpc: z.literal('2.0'), id: jsonRpcIdSchema, result: z.unknown() });
const jsonRpcFailureSchema = z.object({
  jsonrpc: z.literal('2.0'), id: jsonRpcIdSchema.nullable(),
  error: z.object({ code: z.int(), message: z.string(), data: z.unknown().optional() }),
});

interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId | null; error: JsonRpcErrorObject };

export type JsonRpcOutbound = JsonRpcResponse | { jsonrpc: '2.0'; method: string; params?: Record<string, unknown> };

export const rpcResult = (id: JsonRpcId, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });

export const rpcError = (id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse =>
  ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });

export const invalidMessage = (id: JsonRpcId | null): JsonRpcResponse => rpcError(id, JSON_RPC_ERRORS.invalidRequest, 'Invalid JSON-RPC message');

const messageIdOf = (message: unknown): JsonRpcId | null => {
  const parsed = z.object({ id: jsonRpcIdSchema }).safeParse(message);
  return parsed.success ? parsed.data.id : null;
};

export type IncomingMessage =
  | { kind: 'request'; request: JsonRpcRequest }
  | { kind: 'notification'; notification: JsonRpcNotification }
  | { kind: 'response' }
  | { kind: 'invalid'; id: JsonRpcId | null };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const classifyMessage = (message: unknown): IncomingMessage => {
  const invalid: IncomingMessage = { kind: 'invalid', id: messageIdOf(message) };
  if (!isRecord(message)) return invalid;
  const has = (key: string) => Object.hasOwn(message, key);
  if (has('method')) {
    if (has('result') || has('error')) return invalid;
    if (!has('id')) {
      const notification = jsonRpcNotificationSchema.safeParse(message);
      return notification.success ? { kind: 'notification', notification: notification.data } : invalid;
    }
    const request = jsonRpcRequestSchema.safeParse(message);
    return request.success ? { kind: 'request', request: request.data } : invalid;
  }
  if (!has('id') || has('result') === has('error')) return invalid;
  const reply = has('result') ? jsonRpcSuccessSchema.safeParse(message) : jsonRpcFailureSchema.safeParse(message);
  return reply.success ? { kind: 'response' } : invalid;
};

const metaSchema = z.looseObject({ _meta: z.looseObject({ [META_PROTOCOL_VERSION]: z.string().optional() }).optional() });

export const requestedProtocolVersion = (params: Record<string, unknown> | undefined): string | undefined => {
  const parsed = metaSchema.safeParse(params ?? {});
  return parsed.success ? parsed.data._meta?.[META_PROTOCOL_VERSION] : undefined;
};

const NAMED_METHODS: Record<string, 'name' | 'uri'> = { 'tools/call': 'name', 'prompts/get': 'name', 'resources/read': 'uri' };

export const expectedMcpName = (method: string, params: Record<string, unknown> | undefined): string | null | undefined => {
  const field = NAMED_METHODS[method];
  if (field === undefined) return undefined;
  const value = params?.[field];
  return typeof value === 'string' ? value : null;
};

const BASE64_SENTINEL = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/;
const VISIBLE_ASCII = /^[\x20-\x7e]*$/;

export const decodeHeaderValue = (value: string): string | null => {
  const encoded = BASE64_SENTINEL.exec(value);
  if (encoded === null) return VISIBLE_ASCII.test(value) ? value : null;
  try {
    const bytes = Uint8Array.from(atob(encoded[1] ?? ''), (char) => char.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
};
