import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HOOK_EVENTS, HOOK_HARNESSES } from '@taskoid/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildCliBundle } from './cli-binary.js';

const WALL_LIMIT_MS = 1500;

interface HookRun { code: number | null; stdout: string; stderr: string; elapsedMs: number }

interface HookSpawn {
  harness: string;
  event: string;
  payload?: Record<string, unknown>;
  origin: string;
  outboxDir: string;
  cwd?: string;
  args?: string[];
  path?: string;
  holdStdin?: boolean;
  budgetMs?: number;
  home?: string;
}

let work: string;
let bundle: string;
let downOrigin: string;
let silentServer: Server;
let silentOrigin: string;
let silentRequests = 0;

const listen = (server: Server): Promise<string> => new Promise((resolve) => {
  server.listen(0, '127.0.0.1', () => {
    const address = z.object({ port: z.number() }).parse(server.address());
    resolve(`http://127.0.0.1:${String(address.port)}`);
  });
});

const close = (server: Server): Promise<void> => new Promise((resolve) => {
  server.closeAllConnections();
  server.close(() => { resolve(); });
});

beforeAll(async () => {
  work = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-hook-process-')));
  bundle = await buildCliBundle(join(work, 'taskoid.cjs'));
  const closed = createServer();
  downOrigin = await listen(closed);
  await close(closed);
  silentServer = createServer(() => { silentRequests += 1; });
  silentOrigin = await listen(silentServer);
}, 60_000);

afterAll(async () => {
  await close(silentServer);
  rmSync(work, { recursive: true, force: true });
});

let directories = 0;
const directory = (name: string): string => {
  directories += 1;
  const path = join(work, `${name}-${String(directories)}`);
  mkdirSync(path, { recursive: true });
  return path;
};

const spawnHook = (spec: HookSpawn): Promise<HookRun> => new Promise((resolve) => {
  const home = spec.home ?? directory('home');
  const cwd = spec.cwd ?? directory('cwd');
  const started = performance.now();
  const child = spawn(process.execPath, [bundle, ...(spec.args ?? []), 'hook', spec.harness, spec.event, '--outbox-dir', spec.outboxDir,
    ...(spec.budgetMs === undefined ? [] : ['--budget-ms', String(spec.budgetMs)])], {
    cwd,
    env: { PATH: spec.path ?? process.env['PATH'], HOME: home, TASKOID_ORIGIN: spec.origin, TASKOID_WORKSPACE: 'acme', TMPDIR: tmpdir() },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  child.stdin.on('error', () => undefined);
  child.on('close', (code) => {
    child.stdin.destroy();
    resolve({ code, stdout, stderr, elapsedMs: performance.now() - started });
  });
  if (spec.holdStdin === true) child.stdin.write('{"session_id":');
  else child.stdin.end(JSON.stringify({ session_id: `${spec.harness}-${spec.event}`, cwd, ...spec.payload }));
});

const inBatches = async <T, R>(items: readonly T[], size: number, task: (item: T) => Promise<R>): Promise<R[]> => {
  const results: R[] = [];
  for (let index = 0; index < items.length; index += size) results.push(...await Promise.all(items.slice(index, index + size).map(task)));
  return results;
};

const PAYLOAD: Record<string, unknown> = {
  source: 'startup', prompt: 'fix WEB-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1', agent_id: 'agent-1', thread_id: 'th-1',
  error: { type: 'rate_limit_error', message: 'secret sk-live-PROCESS' }, status: 'failed', reason: 'exit',
};

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
  }
};

const diesWithin = async (pid: number, timeoutMs: number): Promise<boolean> => {
  const until = performance.now() + timeoutMs;
  while (isAlive(pid)) {
    if (performance.now() > until) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
};

const hookProcesses = (outboxDir: string): string[] =>
  execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n').filter((line) => line.includes(outboxDir));

const queuedTexts = (outboxDir: string): string[] => {
  const entries = join(outboxDir, 'entries');
  return readdirSync(entries).map((name) => readFileSync(join(entries, name), 'utf8'));
};

describe('taskoid hook as a spawned process', () => {
  it('exits 0 inside the wall limit for every event of every harness while the server is down', async () => {
    const outboxDir = join(directory('matrix'), 'outbox');
    const cases = HOOK_HARNESSES.flatMap((harness) => HOOK_EVENTS.map((event) => ({ harness, event })));
    expect(cases).toHaveLength(33);
    const runs = await inBatches(cases, 4, ({ harness, event }) => spawnHook({ harness, event, payload: PAYLOAD, origin: downOrigin, outboxDir, budgetMs: 600 }));
    for (const [index, run] of runs.entries()) {
      expect(run.code, `${cases[index]?.harness ?? ''} ${cases[index]?.event ?? ''}`).toBe(0);
      expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
      expect(run.stderr).toBe('');
    }
    const texts = queuedTexts(outboxDir);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text).not.toMatch(/sk-live-PROCESS|WEB-1/u);
  }, 120_000);

  it('exits 0 when stdin never closes', async () => {
    const run = await spawnHook({ harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir: join(directory('stdin'), 'outbox'), holdStdin: true, budgetMs: 600 });
    expect(run).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
  });

  it('exits 0, records nothing and leaves no git process behind when git hangs', async () => {
    const repo = directory('repo');
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const bin = directory('bin');
    const pidFile = join(bin, 'pids');
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nsleep 30 &\necho $! > '${pidFile}'\necho $$ >> '${pidFile}'\nwait\n`);
    chmodSync(join(bin, 'git'), 0o755);
    const outboxDir = join(directory('git'), 'outbox');
    const run = await spawnHook({
      harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir, cwd: repo, path: `${bin}:${process.env['PATH'] ?? ''}`, budgetMs: 600,
    });
    expect(run.code).toBe(0);
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(run.stdout).toContain('git could not resolve the repository');
    expect(() => readdirSync(join(outboxDir, 'entries'))).toThrow();
    const pids = readFileSync(pidFile, 'utf8').trim().split('\n').map(Number);
    expect(pids).toHaveLength(2);
    for (const pid of pids) expect(await diesWithin(pid, 1000), String(pid)).toBe(true);
    expect(hookProcesses(outboxDir)).toEqual([]);
  });

  it('exits 0 inside the wall limit on the default budget when the server never answers', async () => {
    const outboxDir = join(directory('default-silent'), 'outbox');
    const requestsBefore = silentRequests;
    const run = await spawnHook({ harness: 'codex', event: 'SessionStart', origin: silentOrigin, outboxDir, payload: { thread_id: 'th-2' } });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(queuedTexts(outboxDir)).toHaveLength(1);
    expect(silentRequests).toBe(requestsBefore + 1);
    expect(hookProcesses(outboxDir)).toEqual([]);
  });

  it('exits 0 inside the wall limit on the default budget when reading the config blocks in the kernel', async () => {
    const home = directory('fifo-home');
    mkdirSync(join(home, '.config', 'taskoid'), { recursive: true });
    execFileSync('mkfifo', [join(home, '.config', 'taskoid', 'config.json')]);
    const outboxDir = join(directory('fifo'), 'outbox');
    const plain = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, home });
    expect(plain).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(plain.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    const json = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, home, args: ['--json'] });
    expect(json).toMatchObject({ code: 0, stderr: '' });
    expect(json.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(JSON.parse(json.stdout)).toEqual({ ok: true, data: { harness: 'claude-code', event: 'Stop', action: 'failed', error: 'Timeout' } });
    expect(hookProcesses(outboxDir)).toEqual([]);
  });

  it('exits 0 inside the wall limit when the server accepts but never answers', async () => {
    const outboxDir = join(directory('silent'), 'outbox');
    const requestsBefore = silentRequests;
    const run = await spawnHook({ harness: 'codex', event: 'SessionStart', origin: silentOrigin, outboxDir, payload: { thread_id: 'th-1' }, budgetMs: 600 });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(queuedTexts(outboxDir)).toHaveLength(1);
    expect(silentRequests).toBe(requestsBefore + 1);
  });

  it('prints the hook output alone, or one JSON envelope with --json', async () => {
    const outboxDir = join(directory('output'), 'outbox');
    const plain = await spawnHook({ harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir, budgetMs: 600 });
    const hookOutputSchema = z.object({ hookSpecificOutput: z.object({ hookEventName: z.literal('SessionStart'), additionalContext: z.string() }) }).strict();
    expect(hookOutputSchema.safeParse(JSON.parse(plain.stdout)).success).toBe(true);
    expect(plain.stderr).toBe('');
    const json = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, args: ['--json'], budgetMs: 600 });
    expect(json.stderr).toBe('');
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, data: { harness: 'claude-code', event: 'Stop', action: 'recorded', hookOutput: null } });
    const stop = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir: join(directory('stop'), 'outbox'), budgetMs: 600 });
    expect(stop).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('serializes concurrent hooks of one session into distinct sequences', async () => {
    const outboxDir = join(directory('concurrent'), 'outbox');
    const runs = await Promise.all(Array.from({ length: 4 }, (_, index) => spawnHook({
      harness: 'claude-code', event: 'PostToolUse', origin: downOrigin, outboxDir,
      payload: { session_id: 'shared-session', tool_name: 'mcp__taskoid__task_get', tool_use_id: `tu-${String(index)}` }, budgetMs: 600,
    })));
    expect(runs.every((run) => run.code === 0)).toBe(true);
    const sequences = queuedTexts(outboxDir).map((text) => z.object({ sequence: z.number() }).parse(JSON.parse(text)).sequence);
    expect(sequences).toHaveLength(4);
    expect(new Set(sequences).size).toBe(4);
  });
});
