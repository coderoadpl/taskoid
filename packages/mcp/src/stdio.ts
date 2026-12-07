import { JSON_RPC_ERRORS, rpcError, type JsonRpcResponse } from './protocol.js';
import type { McpServer } from './server.js';

export interface StdioTransport {
  input: AsyncIterable<string | Uint8Array>;
  write: (line: string) => void;
}

const parseLine = (line: string): { ok: true; message: unknown } | { ok: false } => {
  try {
    return { ok: true, message: JSON.parse(line) };
  } catch {
    return { ok: false };
  }
};

export const runStdio = async (server: McpServer, transport: StdioTransport): Promise<void> => {
  const decoder = new TextDecoder();
  const pending = new Set<Promise<void>>();
  const send = (response: JsonRpcResponse | null) => {
    if (response !== null) transport.write(`${JSON.stringify(response)}\n`);
  };
  const handleLine = (raw: string) => {
    const line = raw.trim();
    if (line === '') return;
    const parsed = parseLine(line);
    if (!parsed.ok) {
      send(rpcError(null, JSON_RPC_ERRORS.parseError, 'Parse error'));
      return;
    }
    const task = server.handle(parsed.message).then(send, (cause: unknown) =>
      send(rpcError(null, JSON_RPC_ERRORS.internalError, `Internal error: ${String(cause)}`)));
    pending.add(task);
    void task.finally(() => pending.delete(task));
  };
  let buffer = '';
  for await (const chunk of transport.input) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      handleLine(buffer.slice(0, newline));
      buffer = buffer.slice(newline + 1);
      newline = buffer.indexOf('\n');
    }
  }
  handleLine(buffer + decoder.decode());
  await Promise.all(pending);
};
