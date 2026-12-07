import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { HOOK_EVENTS, HOOK_HARNESSES } from '@taskoid/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { runProbe } from '../config-regression/probe-process.js';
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
  trailing?: string[];
  path?: string;
  holdStdin?: boolean;
  stdinBytes?: number;
  budgetMs?: number;
  home?: string;
  workerPrelude?: string;
}

const STOP_WORKER_ON_GIT_SPAWN = `
require('node:diagnostics_channel').subscribe('child_process', ({ process: child }) => {
  child.once('spawn', () => {
    if (child.spawnfile === 'git') process.kill(process.pid, 'SIGSTOP');
  });
});
`;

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

const workerPreludeArgs = (prelude: string | undefined): string[] => {
  if (prelude === undefined) return [];
  const file = join(directory('preload'), 'worker.cjs');
  writeFileSync(file, `if (process.env.TASKOID_HOOK_INNER === '1') {\n${prelude}\n}\n`);
  return ['--require', file];
};

const spawnHook = (spec: HookSpawn): Promise<HookRun> => new Promise((resolve) => {
  const home = spec.home ?? directory('home');
  const cwd = spec.cwd ?? directory('cwd');
  const prelude = workerPreludeArgs(spec.workerPrelude);
  const started = performance.now();
  const child = spawn(process.execPath, [...prelude, bundle, ...(spec.args ?? []), 'hook', spec.harness, spec.event, '--outbox-dir', spec.outboxDir,
    ...(spec.budgetMs === undefined ? [] : ['--budget-ms', String(spec.budgetMs)]), ...(spec.trailing ?? [])], {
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
  else if (spec.stdinBytes !== undefined) child.stdin.end(Buffer.alloc(spec.stdinBytes, 0x20));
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

const tool = async (command: string, args: readonly string[], cwd?: string): Promise<string> => {
  const result = await runProbe(command, args, { encoding: 'utf8', timeout: 10_000, ...(cwd === undefined ? {} : { cwd }) });
  expect(result.status, `${command} ${args.join(' ')}: ${result.stderr}`).toBe(0);
  return result.stdout;
};

const hookProcesses = async (outboxDir: string): Promise<string[]> =>
  (await tool('ps', ['-axo', 'pid=,command='])).split('\n').filter((line) => line.includes(outboxDir));

const hookProcessesAfterReaping = async (outboxDir: string): Promise<string[]> => {
  const until = performance.now() + 500;
  let left = await hookProcesses(outboxDir);
  while (left.length > 0 && performance.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    left = await hookProcesses(outboxDir);
  }
  return left;
};

const fakeHungGit = (outboxDir: string, mode: 'hang' | 'slow-start' = 'hang') => {
  const bin = `${outboxDir}-git`;
  mkdirSync(bin);
  const git = join(bin, 'git');
  const pidFile = `${git}-pids`;
  writeFileSync(pidFile, '');
  mkdirSync(`${git}-hang`);
  symlinkSync('/bin/sleep', `${git}-hang/sleep`);
  writeFileSync(git, [
    '#!/bin/sh',
    ...(mode === 'slow-start' ? ['"$0-hang/sleep" 30'] : []),
    '"$0-hang/sleep" 30 &',
    'printf \'%s\\n\' "$$" "$!" > "$0-pids"',
    'wait\n',
  ].join('\n'));
  chmodSync(git, 0o755);
  return { path: `${bin}:${process.env['PATH'] ?? ''}`, pidFile };
};

const expectHungGitToBeReaped = async (outboxDir: string, pidFile: string, timeoutMs: number): Promise<number[]> => {
  const pids = readFileSync(pidFile, 'utf8').trim().split('\n').filter(Boolean).map(Number);
  for (const pid of pids) expect(await diesWithin(pid, timeoutMs), String(pid)).toBe(true);
  expect(await hookProcessesAfterReaping(outboxDir)).toEqual([]);
  return pids;
};

const timeoutEnvelope = (harness: string, event: string) => ({ ok: true, data: { harness, event, action: 'failed', error: 'Timeout' } });

const queuedTexts = (outboxDir: string): string[] => {
  const entries = join(outboxDir, 'entries');
  return readdirSync(entries).map((name) => readFileSync(join(entries, name), 'utf8'));
};

describe('taskoid hook as a spawned process', () => {
  it('exits 0 inside the wall limit for every event of every harness while the server is down', async () => {
    const outboxDir = join(directory('matrix'), 'outbox');
    const cases = HOOK_HARNESSES.flatMap((harness) => HOOK_EVENTS.map((event) => ({ harness, event })));
    expect(cases).toHaveLength(33);
    const runs = await inBatches(cases, 2, ({ harness, event }) => spawnHook({ harness, event, payload: PAYLOAD, origin: downOrigin, outboxDir }));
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

  it.each([
    { scenario: 'git hangs', mode: 'hang' },
    { scenario: 'git hangs before recording PIDs', mode: 'slow-start' },
  ] as const)('exits 0, records nothing and leaves no git process behind when $scenario', async ({ mode }) => {
    const repo = directory('repo');
    await tool('git', ['init', '-q'], repo);
    const outboxDir = join(directory('git'), 'outbox');
    const git = fakeHungGit(outboxDir, mode);
    const run = await spawnHook({
      harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir, cwd: repo, path: git.path,
    });
    expect(run.code).toBe(0);
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(run.stdout).toContain('git could not resolve the repository');
    expect(() => readdirSync(join(outboxDir, 'entries'))).toThrow();
    const pids = await expectHungGitToBeReaped(outboxDir, git.pidFile, 1000);
    if (mode === 'slow-start') expect(pids).toEqual([]);
  });

  it('kills a hung git and its grandchild on the supervisor deadline while the worker cannot run its own git timeout', async () => {
    const repo = directory('repo');
    await tool('git', ['init', '-q'], repo);
    const outboxDir = join(directory('git-stopped'), 'outbox');
    const git = fakeHungGit(outboxDir);
    const run = await spawnHook({
      harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir, cwd: repo, path: git.path, args: ['--json'],
      workerPrelude: STOP_WORKER_ON_GIT_SPAWN,
    });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(JSON.parse(run.stdout)).toEqual(timeoutEnvelope('claude-code', 'SessionStart'));
    expect(await expectHungGitToBeReaped(outboxDir, git.pidFile, 500)).toHaveLength(2);
  });

  it('prints the fallback JSON envelope when the worker dies early without output', async () => {
    const outboxDir = join(directory('worker-killed'), 'outbox');
    const spec = { harness: 'codex', event: 'Stop', origin: downOrigin, outboxDir, workerPrelude: 'process.kill(process.pid, "SIGKILL");' };
    const run = await spawnHook({ ...spec, args: ['--json'] });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(JSON.parse(run.stdout)).toEqual(timeoutEnvelope('codex', 'Stop'));
    const plain = await spawnHook(spec);
    expect(plain).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('supervises a hook that the fast parser leaves to Commander', async () => {
    const outboxDir = join(directory('commander-fallback'), 'outbox');
    const run = await spawnHook({
      harness: 'codex', event: 'Stop', origin: downOrigin, outboxDir, args: ['--json'], trailing: ['--budget-ms', '-h'],
      workerPrelude: 'process.kill(process.pid, "SIGSTOP");',
    });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(JSON.parse(run.stdout)).toEqual(timeoutEnvelope('codex', 'Stop'));
    expect(await hookProcessesAfterReaping(outboxDir)).toEqual([]);
  });

  it('caps a huge stdin and still answers with one JSON envelope inside the wall limit', async () => {
    const outboxDir = join(directory('huge-stdin'), 'outbox');
    const run = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, args: ['--json'], stdinBytes: 16 * 1024 * 1024, budgetMs: 600 });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, data: { harness: 'claude-code', event: 'Stop' } });
    expect(await hookProcessesAfterReaping(outboxDir)).toEqual([]);
  });

  it('exits 0 inside the wall limit on the default budget when the server never answers', async () => {
    const outboxDir = join(directory('default-silent'), 'outbox');
    const requestsBefore = silentRequests;
    const run = await spawnHook({ harness: 'codex', event: 'SessionStart', origin: silentOrigin, outboxDir, payload: { thread_id: 'th-2' } });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(queuedTexts(outboxDir)).toHaveLength(1);
    expect(silentRequests).toBe(requestsBefore + 1);
    expect(await hookProcessesAfterReaping(outboxDir)).toEqual([]);
  });

  it('exits 0 inside the wall limit on the default budget when reading the config blocks in the kernel', async () => {
    const home = directory('fifo-home');
    mkdirSync(join(home, '.config', 'taskoid'), { recursive: true });
    await tool('mkfifo', [join(home, '.config', 'taskoid', 'config.json')]);
    const outboxDir = join(directory('fifo'), 'outbox');
    const plain = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, home });
    expect(plain).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(plain.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    const json = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, home, args: ['--json'] });
    expect(json).toMatchObject({ code: 0, stderr: '' });
    expect(json.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(JSON.parse(json.stdout)).toEqual({ ok: true, data: { harness: 'claude-code', event: 'Stop', action: 'failed', error: 'Timeout' } });
    expect(await hookProcessesAfterReaping(outboxDir)).toEqual([]);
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
    const plain = await spawnHook({ harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir });
    const hookOutputSchema = z.object({ hookSpecificOutput: z.object({ hookEventName: z.literal('SessionStart'), additionalContext: z.string() }) }).strict();
    expect(hookOutputSchema.safeParse(JSON.parse(plain.stdout)).success).toBe(true);
    expect(plain.stderr).toBe('');
    const json = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, args: ['--json'] });
    expect(json.stderr).toBe('');
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, data: { harness: 'claude-code', event: 'Stop', action: 'recorded', hookOutput: null } });
    const stop = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir: join(directory('stop'), 'outbox') });
    expect(stop).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('serializes concurrent hooks of one session into distinct sequences', async () => {
    const outboxDir = join(directory('concurrent'), 'outbox');
    const runs = await Promise.all(Array.from({ length: 3 }, (_, index) => spawnHook({
      harness: 'claude-code', event: 'PostToolUse', origin: downOrigin, outboxDir, args: ['--json'],
      payload: { session_id: 'shared-session', tool_name: 'mcp__taskoid__task_get', tool_use_id: `tu-${String(index)}` },
    })));
    expect(runs.every((run) => run.code === 0)).toBe(true);
    const sequences = queuedTexts(outboxDir).map((text) => z.object({ sequence: z.number() }).parse(JSON.parse(text)).sequence);
    expect(sequences, JSON.stringify(runs)).toHaveLength(3);
    expect(new Set(sequences).size).toBe(3);
  });
});
