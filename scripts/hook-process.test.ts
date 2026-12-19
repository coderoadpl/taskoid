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
import { RECORD_HOST_STALL } from './host-stall.js';

const WALL_LIMIT_MS = 1500;
const HARD_LIMIT_MS = 1250;
const SLOW_WORKER_START_MS = 300;
const DEFAULT_BUDGET_MS = 1000;
// Hang detector only: every time bound below is asserted on the hook's own clock, and a
// contended host stretches a test of several cold Node starts past vitest's 5 s default.
const HANG_DETECTOR_MS = 30_000;

interface HookExit { code: number | null; stdout: string; stderr: string }
interface HookRun extends HookExit { elapsedMs: number; deadlineDelayMs: number | null }
interface UnhurriedHookRun extends HookExit { workerCpuMs: number }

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
  supervisorPrelude?: string;
}

const supervisorClockSchema = z.object({ deadlineDelayMs: z.number().nullable(), exitedAtMs: z.number(), stalledMs: z.number() });
const cpuUsageSchema = z.object({ user: z.number(), system: z.number() });

const recordSupervisorClock = (file: string): string => `
${RECORD_HOST_STALL}
let deadlineDelayMs = null;
const armTimer = globalThis.setTimeout;
globalThis.setTimeout = (callback, delayMs, ...args) => {
  deadlineDelayMs ??= delayMs;
  return armTimer(callback, delayMs, ...args);
};
process.on('exit', () => {
  const exitedAtMs = performance.now();
  require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify({ deadlineDelayMs, exitedAtMs, stalledMs: hostStall.stalledMs() }));
});
`;

const recordWorkerCpu = (file: string): string => `
process.on('exit', () => {
  require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify(process.threadCpuUsage()));
});
`;

const holdSupervisorDeadlineUntil = (released: string): string => `
const startTimer = globalThis.setTimeout;
globalThis.setTimeout = (callback, delayMs, ...args) => {
  const fireOnceReleased = () => { if (${released}) callback(...args); else startTimer(fireOnceReleased, 10); };
  return startTimer(fireOnceReleased, delayMs);
};
`;

const SUPERVISOR_WAITS_FOR_THE_WORKER = holdSupervisorDeadlineUntil('false');
const WORKER_BUDGET_CLOCK_RUNS_60X_SLOW = `
process.env.TASKOID_HOOK_DEADLINE_EPOCH = String(Date.now() + 60_000);
const realNow = performance.now.bind(performance);
const startedAtMs = realNow();
performance.now = () => startedAtMs + (realNow() - startedAtMs) / 60;
`;

const SUPERVISOR_STARTS_THE_WORKER_SLOWLY = `
require('node:diagnostics_channel').subscribe('child_process', () => {
  const until = performance.now() + ${String(SLOW_WORKER_START_MS)};
  while (performance.now() < until);
});
`;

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
  silentServer = createServer();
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

const countingSilentServer = async () => {
  let requests = 0;
  const server = createServer(() => { requests += 1; });
  return { origin: await listen(server), requests: () => requests, close: () => close(server) };
};

interface Preludes { file: string; supervisor: string; worker: string }

const runHookProcess = (spec: HookSpawn, preludes: Preludes): Promise<HookExit> => new Promise((resolve) => {
  const home = spec.home ?? directory('home');
  const cwd = spec.cwd ?? directory('cwd');
  writeFileSync(preludes.file, `if (process.env.TASKOID_HOOK_INNER === '1') {\n${preludes.worker}\n} else {\n${preludes.supervisor}\n}\n`);
  const child = spawn(process.execPath, ['--require', preludes.file, bundle, ...(spec.args ?? []), 'hook', spec.harness, spec.event, '--outbox-dir', spec.outboxDir,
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
    resolve({ code, stdout, stderr });
  });
  if (spec.holdStdin === true) child.stdin.write('{"session_id":');
  else if (spec.stdinBytes !== undefined) child.stdin.end(Buffer.alloc(spec.stdinBytes, 0x20));
  else child.stdin.end(JSON.stringify({ session_id: `${spec.harness}-${spec.event}`, cwd, ...spec.payload }));
});

const spawnHook = async (spec: HookSpawn): Promise<HookRun> => {
  const scratch = directory('run');
  const clockFile = join(scratch, 'supervisor-clock.json');
  const exit = await runHookProcess(spec, {
    file: join(scratch, 'prelude.cjs'),
    supervisor: `${recordSupervisorClock(clockFile)}${spec.supervisorPrelude ?? ''}`,
    worker: spec.workerPrelude ?? '',
  });
  const clock = supervisorClockSchema.parse(JSON.parse(readFileSync(clockFile, 'utf8')));
  return { ...exit, elapsedMs: clock.exitedAtMs - clock.stalledMs, deadlineDelayMs: clock.deadlineDelayMs };
};

const spawnUnhurriedHook = async (spec: HookSpawn): Promise<UnhurriedHookRun> => {
  const scratch = directory('run');
  const cpuFile = join(scratch, 'worker-cpu.json');
  const exit = await runHookProcess(spec, {
    file: join(scratch, 'prelude.cjs'),
    supervisor: SUPERVISOR_WAITS_FOR_THE_WORKER,
    worker: `${WORKER_BUDGET_CLOCK_RUNS_60X_SLOW}${recordWorkerCpu(cpuFile)}${spec.workerPrelude ?? ''}`,
  });
  const cpu = cpuUsageSchema.parse(JSON.parse(readFileSync(cpuFile, 'utf8')));
  return { ...exit, workerCpuMs: (cpu.user + cpu.system) / 1000 };
};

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

type GitHang = 'hang' | 'slow-start';

const fakeHungGit = (outboxDir: string, mode: GitHang) => {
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

const hungGitRepo = async (name: string, mode: GitHang) => {
  const repo = directory('repo');
  await tool('git', ['init', '-q'], repo);
  const outboxDir = join(directory(name), 'outbox');
  return { repo, outboxDir, git: fakeHungGit(outboxDir, mode) };
};

const GIT_HANGS = [
  { scenario: 'git hangs', mode: 'hang' },
  { scenario: 'git hangs before recording PIDs', mode: 'slow-start' },
] as const;

const SILENT_SERVER_BUDGETS = [
  { budget: 'the default budget', flags: {} },
  { budget: 'a 600 ms budget', flags: { budgetMs: 600 } },
];

const HOOK_CASES = HOOK_HARNESSES.flatMap((harness) => HOOK_EVENTS.map((event) => ({ harness, event })));

const timeoutEnvelope = (harness: string, event: string) => ({ ok: true, data: { harness, event, action: 'failed', error: 'Timeout' } });

const queuedTexts = (outboxDir: string): string[] => {
  const entries = join(outboxDir, 'entries');
  return readdirSync(entries).map((name) => readFileSync(join(entries, name), 'utf8'));
};

describe('taskoid hook as a spawned process', { timeout: HANG_DETECTOR_MS }, () => {
  it('exits 0 inside the wall limit for every event of every harness while the server is down', async () => {
    const outboxDir = join(directory('matrix'), 'outbox');
    expect(HOOK_CASES).toHaveLength(33);
    const runs = await inBatches(HOOK_CASES, 2, ({ harness, event }) => spawnHook({ harness, event, payload: PAYLOAD, origin: downOrigin, outboxDir }));
    for (const [index, run] of runs.entries()) {
      const hookCase = `${HOOK_CASES[index]?.harness ?? ''} ${HOOK_CASES[index]?.event ?? ''}`;
      expect(run.code, hookCase).toBe(0);
      expect(run.elapsedMs, hookCase).toBeLessThan(WALL_LIMIT_MS);
      expect(run.stderr, hookCase).toBe('');
    }
  }, 120_000);

  it('queues redacted entries for every harness on less worker CPU than the default budget while the server is down', async () => {
    const outboxDir = join(directory('matrix-queued'), 'outbox');
    const runs = await inBatches(HOOK_CASES, 6, ({ harness, event }) => spawnUnhurriedHook({ harness, event, payload: PAYLOAD, origin: downOrigin, outboxDir }));
    for (const [index, run] of runs.entries()) {
      expect(run, `${HOOK_CASES[index]?.harness ?? ''} ${HOOK_CASES[index]?.event ?? ''}`).toMatchObject({ code: 0, stderr: '' });
      expect(run.workerCpuMs).toBeLessThan(DEFAULT_BUDGET_MS);
    }
    const texts = queuedTexts(outboxDir);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text).not.toMatch(/sk-live-PROCESS|WEB-1/u);
  }, 120_000);

  it('counts the hard limit from its own start, however long starting the worker takes', async () => {
    const run = await spawnHook({
      harness: 'claude-code', event: 'Stop', origin: silentOrigin, outboxDir: join(directory('slow-worker-start'), 'outbox'),
      supervisorPrelude: SUPERVISOR_STARTS_THE_WORKER_SLOWLY,
    });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.deadlineDelayMs).not.toBeNull();
    expect(run.deadlineDelayMs ?? Infinity).toBeLessThanOrEqual(HARD_LIMIT_MS - SLOW_WORKER_START_MS);
  });

  it('exits 0 when stdin never closes', async () => {
    const run = await spawnHook({ harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir: join(directory('stdin'), 'outbox'), holdStdin: true, budgetMs: 600 });
    expect(run).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
  });

  it.each(GIT_HANGS)('exits 0 inside the wall limit, records nothing and leaves no git process behind when $scenario', async ({ mode }) => {
    const { repo, outboxDir, git } = await hungGitRepo('git', mode);
    const run = await spawnHook({ harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir, cwd: repo, path: git.path });
    expect(run.code).toBe(0);
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(() => readdirSync(join(outboxDir, 'entries'))).toThrow();
    const pids = await expectHungGitToBeReaped(outboxDir, git.pidFile, 1000);
    if (mode === 'slow-start') expect(pids).toEqual([]);
  });

  it.each(GIT_HANGS)('gives up on git by itself, says so and records nothing when $scenario', async ({ mode }) => {
    const { repo, outboxDir, git } = await hungGitRepo('git-given-up', mode);
    const run = await spawnUnhurriedHook({ harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir, cwd: repo, path: git.path });
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('git could not resolve the repository');
    expect(() => readdirSync(join(outboxDir, 'entries'))).toThrow();
    const pids = await expectHungGitToBeReaped(outboxDir, git.pidFile, 1000);
    if (mode === 'slow-start') expect(pids).toEqual([]);
  });

  it('kills a hung git and its grandchild on the supervisor deadline while the worker cannot run its own git timeout', async () => {
    const { repo, outboxDir, git } = await hungGitRepo('git-stopped', 'hang');
    const gitAndItsGrandchildRun = `require('node:fs').readFileSync(${JSON.stringify(git.pidFile)}, 'utf8').trim().split('\\n').length === 2`;
    const run = await spawnHook({
      harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir, cwd: repo, path: git.path, args: ['--json'],
      workerPrelude: `${WORKER_BUDGET_CLOCK_RUNS_60X_SLOW}${STOP_WORKER_ON_GIT_SPAWN}`, supervisorPrelude: holdSupervisorDeadlineUntil(gitAndItsGrandchildRun),
    });
    expect(run).toMatchObject({ code: 0, stderr: '' });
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

  it.each(SILENT_SERVER_BUDGETS)('exits 0 inside the wall limit on $budget when the server accepts but never answers', async ({ flags }) => {
    const outboxDir = join(directory('silent'), 'outbox');
    const run = await spawnHook({ harness: 'codex', event: 'SessionStart', origin: silentOrigin, outboxDir, payload: { thread_id: 'th-1' }, ...flags });
    expect(run).toMatchObject({ code: 0, stderr: '' });
    expect(run.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(await hookProcessesAfterReaping(outboxDir)).toEqual([]);
  });

  it.each(SILENT_SERVER_BUDGETS)('keeps the event queued after its one request on $budget when the server accepts but never answers', async ({ flags }) => {
    const outboxDir = join(directory('silent-queued'), 'outbox');
    const server = await countingSilentServer();
    try {
      const run = await spawnUnhurriedHook({ harness: 'codex', event: 'SessionStart', origin: server.origin, outboxDir, payload: { thread_id: 'th-2' }, ...flags });
      expect(run).toMatchObject({ code: 0, stderr: '' });
      expect(queuedTexts(outboxDir)).toHaveLength(1);
      expect(server.requests()).toBe(1);
    } finally {
      await server.close();
    }
  });

  it('exits 0 inside the wall limit on the default budget when reading the config blocks in the kernel', async () => {
    const home = directory('fifo-home');
    mkdirSync(join(home, '.config', 'taskoid'), { recursive: true });
    await tool('mkfifo', [join(home, '.config', 'taskoid', 'config.json')]);
    const outboxDir = join(directory('fifo'), 'outbox');
    const plain = await spawnHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, home });
    expect(plain).toMatchObject({ code: 0, stdout: '', stderr: '' });
    expect(plain.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    const json = await spawnHook({
      harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, home, args: ['--json'], workerPrelude: WORKER_BUDGET_CLOCK_RUNS_60X_SLOW,
    });
    expect(json).toMatchObject({ code: 0, stderr: '' });
    expect(json.elapsedMs).toBeLessThan(WALL_LIMIT_MS);
    expect(JSON.parse(json.stdout)).toEqual(timeoutEnvelope('claude-code', 'Stop'));
    expect(await hookProcessesAfterReaping(outboxDir)).toEqual([]);
  });

  it('prints the hook output alone, or one JSON envelope with --json', async () => {
    const outboxDir = join(directory('output'), 'outbox');
    const plain = await spawnUnhurriedHook({ harness: 'claude-code', event: 'SessionStart', origin: downOrigin, outboxDir });
    const hookOutputSchema = z.object({ hookSpecificOutput: z.object({ hookEventName: z.literal('SessionStart'), additionalContext: z.string() }) }).strict();
    expect(hookOutputSchema.safeParse(JSON.parse(plain.stdout)).success).toBe(true);
    expect(plain.stderr).toBe('');
    const json = await spawnUnhurriedHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir, args: ['--json'] });
    expect(json.stderr).toBe('');
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: true, data: { harness: 'claude-code', event: 'Stop', action: 'recorded', hookOutput: null } });
    const stop = await spawnUnhurriedHook({ harness: 'claude-code', event: 'Stop', origin: downOrigin, outboxDir: join(directory('stop'), 'outbox') });
    expect(stop).toMatchObject({ code: 0, stdout: '', stderr: '' });
  });

  it('serializes concurrent hooks of one session into distinct sequences', async () => {
    const outboxDir = join(directory('concurrent'), 'outbox');
    const runs = await Promise.all(Array.from({ length: 3 }, (_, index) => spawnUnhurriedHook({
      harness: 'claude-code', event: 'PostToolUse', origin: downOrigin, outboxDir, args: ['--json'],
      payload: { session_id: 'shared-session', tool_name: 'mcp__taskoid__task_get', tool_use_id: `tu-${String(index)}` },
    })));
    expect(runs.every((run) => run.code === 0)).toBe(true);
    const sequences = queuedTexts(outboxDir).map((text) => z.object({ sequence: z.number() }).parse(JSON.parse(text)).sequence);
    expect(sequences, JSON.stringify(runs)).toHaveLength(3);
    expect(new Set(sequences).size).toBe(3);
  });
});
