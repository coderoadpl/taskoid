import { z } from 'zod';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25'] as const;
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];
export type ProtocolVersion = (typeof SUPPORTED_PROTOCOL_VERSIONS)[number];

export const isSupportedProtocolVersion = (value: string): value is ProtocolVersion =>
  SUPPORTED_PROTOCOL_VERSIONS.some((version) => version === value);

export const negotiateProtocolVersion = (requested: unknown): ProtocolVersion =>
  typeof requested === 'string' && isSupportedProtocolVersion(requested) ? requested : LATEST_PROTOCOL_VERSION;

export const JSON_RPC_ERRORS = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  resourceNotFound: -32002,
} as const;

const jsonRpcIdSchema = z.union([z.string(), z.number().int()]);
export type JsonRpcId = z.infer<typeof jsonRpcIdSchema>;

const paramsSchema = z.record(z.string(), z.unknown());

export const jsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'), id: jsonRpcIdSchema, method: z.string().min(1), params: paramsSchema.optional(),
});
export type JsonRpcRequest = z.infer<typeof jsonRpcRequestSchema>;

export const jsonRpcNotificationSchema = z.object({
  jsonrpc: z.literal('2.0'), method: z.string().min(1), params: paramsSchema.optional(),
});

export const jsonRpcReplySchema = z.object({
  jsonrpc: z.literal('2.0'), id: jsonRpcIdSchema.nullable(),
}).and(z.union([z.object({ result: z.unknown() }), z.object({ error: z.unknown() })]));

interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export type JsonRpcResponse =
  | { jsonrpc: '2.0'; id: JsonRpcId; result: unknown }
  | { jsonrpc: '2.0'; id: JsonRpcId | null; error: JsonRpcErrorObject };

export const rpcResult = (id: JsonRpcId, result: unknown): JsonRpcResponse => ({ jsonrpc: '2.0', id, result });

export const rpcError = (id: JsonRpcId | null, code: number, message: string, data?: unknown): JsonRpcResponse =>
  ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });

export const messageIdOf = (message: unknown): JsonRpcId | null => {
  const parsed = z.object({ id: jsonRpcIdSchema }).safeParse(message);
  return parsed.success ? parsed.data.id : null;
};
