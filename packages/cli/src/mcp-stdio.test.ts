import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const replySchema = z.looseObject({
  id: z.union([z.string(), z.number()]),
  result: z.looseObject({ structuredContent: z.looseObject({ ok: z.boolean(), error: z.looseObject({ code: z.string() }).optional() }).optional() }).optional(),
});

const listen = (server: Server, port = 0) => new Promise<number>((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => {
    const address: AddressInfo | string | null = server.address();
    resolve(typeof address === 'object' && address !== null ? address.port : 0);
  });
});
const close = (server: Server) => new Promise<void>((resolve) => {
  server.close(() => resolve());
  server.closeAllConnections();
});

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('taskoid mcp over stdio', () => {
  it('answers initialize, reports unavailable while the API is down and recovers without a restart', async () => {
    const api = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }));
    });
    const port = await listen(api);
    await close(api);
    const home = mkdtempSync(join(tmpdir(), 'taskoid-mcp-stdio-'));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));

    const child = spawn(process.execPath, ['--import', 'tsx', join(rootDir, 'packages/cli/src/main.ts'), 'mcp'], {
      cwd: rootDir,
      env: { ...process.env, HOME: home, TASKOID_API_URL: `http://127.0.0.1:${String(port)}`, TASKOID_WORKSPACE: 'acme', TASKOID_ORIGIN: undefined, TASKOID_WORKLOG_ID: undefined },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    cleanups.push(() => {
      if (child.exitCode === null) child.kill('SIGKILL');
    });
    const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
    const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const exchange = async (message: unknown) => {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      const next = await replies.next();
      if (next.done === true) throw new Error('the MCP process closed stdout');
      return replySchema.parse(JSON.parse(next.value));
    };
    const findTasks = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } });

    expect(await exchange({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }))
      .toMatchObject({ id: 1, result: { protocolVersion: '2025-11-25', serverInfo: { name: 'taskoid' } } });
    expect(await exchange(findTasks(2))).toMatchObject({ id: 2, result: { isError: true, structuredContent: { ok: false, error: { code: 'unavailable' } } } });
    expect(child.exitCode).toBeNull();

    await listen(api, port);
    cleanups.push(() => close(api));
    expect(await exchange(findTasks(3))).toMatchObject({ id: 3, result: { structuredContent: { ok: true, data: { items: [] } } } });

    child.stdin.end();
    expect(await exited).toBe(0);
  }, 30_000);
});
