import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { currentMeSchema } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import { runStdio, type McpServer } from '@taskoid/mcp';

import { migrateTodoistJson } from './todoist-json-migration.js';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const tsxLoader = pathToFileURL(createRequire(join(rootDir, 'package.json')).resolve('tsx')).href;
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

const tempHome = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-mcp-stdio-')));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  return home;
};

const spawnMcp = (cwd: string, home: string, port: number) => {
  const child = spawn(process.execPath, ['--import', tsxLoader, join(rootDir, 'packages/cli/src/main.ts'), 'mcp'], {
    cwd,
    env: { ...process.env, HOME: home, TASKOID_API_URL: `http://127.0.0.1:${String(port)}`, TASKOID_WORKSPACE: 'acme', TASKOID_ORIGIN: undefined, TASKOID_WORKLOG_ID: undefined },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  cleanups.push(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  });
  return child;
};

const startMcp = (cwd: string, home: string, port: number) => {
  const child = spawnMcp(cwd, home, port);
  const exited = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(code)));
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const exchange = async (message: unknown) => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    const next = await replies.next();
    if (next.done === true) throw new Error('the MCP process closed stdout');
    return replySchema.parse(JSON.parse(next.value));
  };
  return { child, exited, exchange };
};

const OVERFLOW_NOTICE = 'taskoid mcp: replies backed up behind a stdout nobody reads; shutting down';

const floodUntilExit = async (
  child: ReturnType<typeof spawnMcp>,
  { closeStderr = false, onOverflowNotice }: { closeStderr?: boolean; onOverflowNotice?: () => void } = {},
) => {
  const exited = new Promise<{ code: number | null }>((resolve) => child.on('exit', (code) => resolve({ code })));
  let stderr = '';
  let notified = false;
  const stderrClosed = new Promise<void>((resolve) => child.stderr.on('close', () => resolve()));
  if (closeStderr) child.stderr.destroy();
  else {
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
      if (!notified && stderr.includes(OVERFLOW_NOTICE)) {
        notified = true;
        onOverflowNotice?.();
      }
    });
  }
  child.stdin.on('error', () => undefined);
  child.stdin.write('{\n'.repeat(65_000));
  expect(child.stdout.readableFlowing).toBeNull();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hung = new Promise<'hung'>((resolve) => { timer = setTimeout(() => resolve('hung'), 10_000); });
  const outcome = await Promise.race([exited, hung]);
  clearTimeout(timer);
  if (outcome === 'hung') child.kill('SIGKILL');
  await stderrClosed;
  return { outcome, stderr, signal: child.signalCode };
};

const uuidFor = (n: number) => `018f1234-5678-7000-8000-${String(n).padStart(12, '0')}`;
const publicId = (prefix: string, n: number) => z.string().parse(encodePublicId(prefix, uuidFor(n)));
const PROJECT = publicId('prj', 30);
const me = currentMeSchema.parse({
  user: { id: 'user' }, email: 'agent@example.test', name: 'Agent', emailVerified: true,
  actor: { id: publicId('act', 5), kind: 'agent', displayName: 'Agent' },
  workspace: { id: publicId('wsp', 2), name: 'Acme', slug: 'acme', timezone: 'UTC', weekStart: 1, locale: 'en' },
  inboxProjectId: publicId('prj', 3), scopes: [],
});

const git = (cwd: string, ...args: string[]) => {
  execFileSync('git', ['-c', 'user.name=taskoid', '-c', 'user.email=taskoid@example.test', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'ignore' });
};

describe('taskoid mcp over stdio', () => {
  it('answers initialize, reports unavailable while the API is down and recovers without a restart', async () => {
    const api = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }));
    });
    const port = await listen(api);
    await close(api);
    const { child, exited, exchange } = startMcp(rootDir, tempHome(), port);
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

  it('exits on its own when replies back up behind a stdout the client never reads', async () => {
    const child = spawnMcp(rootDir, tempHome(), 1);
    const { outcome, stderr } = await floodUntilExit(child);
    expect(outcome).toEqual({ code: 8 });
    expect(stderr).toContain(OVERFLOW_NOTICE);
    expect(child.stdin.writableEnded).toBe(false);
  }, 30_000);

  it('exits 8 with the overflow notice on stderr while a get_context call is in flight and stdout is blocked', async () => {
    let reached: () => void = () => undefined;
    const requested = new Promise<void>((resolve) => { reached = resolve; });
    const api = createServer(() => reached());
    const port = await listen(api);
    cleanups.push(() => close(api));
    const child = spawnMcp(rootDir, tempHome(), port);
    const getContext = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_context', arguments: { include: [] } } };
    child.stdin.write(`${JSON.stringify(getContext)}\n`);
    await requested;
    const { outcome, stderr, signal } = await floodUntilExit(child);
    expect(outcome).toEqual({ code: 8 });
    expect(signal).toBeNull();
    expect(stderr).toContain(OVERFLOW_NOTICE);
  }, 30_000);

  it('still exits 8 on an overflow when the client has closed its end of stderr', async () => {
    const child = spawnMcp(rootDir, tempHome(), 1);
    const { outcome, signal } = await floodUntilExit(child, { closeStderr: true });
    expect(outcome).toEqual({ code: 8 });
    expect(signal).toBeNull();
  }, 30_000);

  it('releases a real stream parked on the next chunk when the outbound bound overflows', async () => {
    const input = new PassThrough();
    let signal: AbortSignal | undefined;
    const noisy: McpServer = {
      handle: async (message, options) => {
        const id = z.object({ id: z.number() }).parse(message).id;
        signal = options?.signal;
        const aborted = new Promise<void>((resolve) => options?.signal?.addEventListener('abort', () => resolve(), { once: true }));
        await new Promise((resolve) => setTimeout(resolve, 5));
        const note = { jsonrpc: '2.0' as const, method: 'notifications/message', params: { data: 'x'.repeat(200) } };
        void options?.notify?.(note);
        void options?.notify?.(note);
        await aborted;
        return { jsonrpc: '2.0', id, result: {} };
      },
    };
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })}\n`);
    const outcome = await Promise.race([
      runStdio(noisy, { input, write: () => new Promise<void>(() => undefined), close: () => { input.destroy(); } }, { maxOutboundBytes: 300 }).then(() => 'finished'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), 1000)),
    ]);
    expect(outcome).toBe('finished');
    expect(input.destroyed).toBe(true);
    expect(signal?.reason).toBe('closed');
  });

  it.each(['app', 'app '])('routes get_context by the .taskoid.json that migrate todoist-json wrote into %j', async (name) => {
    const api = createServer((request, response) => {
      const found = request.method === 'GET' && request.url === '/api/v1/me';
      response.writeHead(found ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(found ? { ok: true, data: me } : { ok: false }));
    });
    const port = await listen(api);
    cleanups.push(() => close(api));
    const home = tempHome();
    const repo = join(home, name);
    mkdirSync(join(repo, '.claude'), { recursive: true });
    git(repo, 'init', '-q');
    writeFileSync(join(repo, '.claude', 'todoist.json'), JSON.stringify({ projectId: 'a', projectName: 'App' }));
    const report = migrateTodoistJson([repo], { workspaceId: 'acme', projectMap: { a: PROJECT }, write: true });
    expect(report.items).toMatchObject([{ status: 'convert', write: 'written', target: join(repo, '.taskoid.json') }]);

    const { child, exited, exchange } = startMcp(repo, home, port);
    const context = await exchange({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_context', arguments: { include: [] } } });
    expect(context).toMatchObject({ id: 1, result: { structuredContent: {
      ok: true,
      data: { routing: 'project', targetProjectId: PROJECT, repository: { path: join(repo, '.taskoid.json'), config: { workspaceId: 'acme', projectId: PROJECT } } },
    } } });

    child.stdin.end();
    expect(await exited).toBe(0);
  }, 30_000);

  it('lets an in-flight OAuth refresh finish and save before exiting 8 on outbound overflow', async () => {
    let refreshReceived: () => void = () => undefined;
    const onRefresh = new Promise<void>((resolve) => { refreshReceived = resolve; });
    let releaseRefreshReply: () => void = () => undefined;
    const allowRefreshReply = new Promise<void>((resolve) => { releaseRefreshReply = resolve; });
    let tokenRequests = 0;
    let exitedBeforeReply = false;
    const api = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        if (path === '/oauth/token') {
          tokenRequests += 1;
          refreshReceived();
          void allowRefreshReply.then(() => {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({
              access_token: 'tkat_mcp_rotated_1',
              token_type: 'Bearer',
              expires_in: 600,
              refresh_token: 'tkrt_mcp_rotated_1',
              scope: 'projects:read tasks:read',
            }));
          });
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }));
      });
    });
    const port = await listen(api);
    cleanups.push(() => {
      releaseRefreshReply();
      return close(api);
    });

    const home = tempHome();
    const origin = `http://127.0.0.1:${String(port)}`;
    const configDir = join(home, '.config', 'taskoid');
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeFileSync(join(configDir, 'config.json'), JSON.stringify({
      version: 2,
      currentOrigin: origin,
      profiles: {
        [origin]: {
          token: null,
          tenant: 'acme',
          oauth: {
            accessToken: 'tkat_mcp_expired_0',
            refreshToken: 'tkrt_mcp_initial_0',
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
            clientId: 'taskoid-cli',
            issuer: origin,
            resource: origin,
            scopes: ['projects:read', 'tasks:read'],
            tokenEndpoint: `${origin}/oauth/token`,
            revocationEndpoint: null,
          },
        },
      },
    }), { mode: 0o600 });

    const child = spawnMcp(rootDir, home, port);
    const findTasks = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } };
    child.stdin.write(`${JSON.stringify(findTasks)}\n`);
    await onRefresh;

    const { outcome, stderr, signal } = await floodUntilExit(child, {
      onOverflowNotice: () => {
        setTimeout(() => {
          exitedBeforeReply = child.exitCode !== null;
          releaseRefreshReply();
        }, 50);
      },
    });
    expect(exitedBeforeReply).toBe(false);
    expect(outcome).toEqual({ code: 8 });
    expect(signal).toBeNull();
    expect(stderr).toContain(OVERFLOW_NOTICE);
    expect(tokenRequests).toBe(1);

    const saved = z.object({
      profiles: z.record(z.string(), z.object({ oauth: z.object({ accessToken: z.string(), refreshToken: z.string() }).nullable().optional() })),
    }).parse(JSON.parse(execFileSync('cat', [join(configDir, 'config.json')], { encoding: 'utf8' })));
    expect(saved.profiles[origin]?.oauth?.refreshToken).toBe('tkrt_mcp_rotated_1');
    expect(saved.profiles[origin]?.oauth?.accessToken).toBe('tkat_mcp_rotated_1');
  }, 30_000);

  it('N4: flushes a pending unsaved OAuth pair before exiting when stdin closes after disk recovery', async () => {
    const home = tempHome();
    const configDir = join(home, '.config', 'taskoid');
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    cleanups.push(() => { chmodSync(configDir, 0o700); });
    const configPath = join(configDir, 'config.json');
    let currentAccess = 'tkat_mcp_n4_expired_0';
    const api = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
        if (path === '/oauth/token') {
          currentAccess = 'tkat_mcp_n4_rotated_1';
          chmodSync(configPath, 0o400);
          chmodSync(configDir, 0o500);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            access_token: currentAccess,
            token_type: 'Bearer',
            expires_in: 600,
            refresh_token: 'tkrt_mcp_n4_rotated_1',
            scope: 'projects:read tasks:read',
          }));
          return;
        }
        if (req.headers.authorization !== `Bearer ${currentAccess}`) {
          res.writeHead(401, { 'content-type': 'application/problem+json' });
          res.end(JSON.stringify({ type: 'about:blank', title: 'unauthorized', status: 401, detail: 'Unauthorized', instance: path, ok: false, code: 'unauthorized', requestId: 'r1', retryable: false }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, data: { items: [], nextCursor: null } }));
      });
    });
    const port = await listen(api);
    cleanups.push(() => close(api));

    const origin = `http://127.0.0.1:${String(port)}`;
    writeFileSync(configPath, JSON.stringify({
      version: 2,
      currentOrigin: origin,
      profiles: {
        [origin]: {
          token: null,
          tenant: 'acme',
          oauth: {
            accessToken: currentAccess,
            refreshToken: 'tkrt_mcp_n4_initial_0',
            expiresAt: new Date(Date.now() - 60_000).toISOString(),
            clientId: 'taskoid-cli',
            issuer: origin,
            resource: origin,
            scopes: ['projects:read', 'tasks:read'],
            tokenEndpoint: `${origin}/oauth/token`,
            revocationEndpoint: null,
          },
        },
      },
    }), { mode: 0o600 });

    const { child, exited, exchange } = startMcp(rootDir, home, port);
    const result = await exchange({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } });
    expect(result).toMatchObject({ id: 1, result: { structuredContent: { ok: true } } });

    chmodSync(configDir, 0o700);
    chmodSync(configPath, 0o600);
    rmSync(join(configDir, 'oauth-refresh.lock'), { force: true });

    child.stdin.end();
    expect(await exited).toBe(0);

    const saved = z.object({
      profiles: z.record(z.string(), z.object({ oauth: z.object({ accessToken: z.string(), refreshToken: z.string() }).nullable().optional() })),
    }).parse(JSON.parse(execFileSync('cat', [configPath], { encoding: 'utf8' })));
    expect(saved.profiles[origin]?.oauth?.refreshToken).toBe('tkrt_mcp_n4_rotated_1');
    expect(saved.profiles[origin]?.oauth?.accessToken).toBe('tkat_mcp_n4_rotated_1');
  }, 30_000);
});
