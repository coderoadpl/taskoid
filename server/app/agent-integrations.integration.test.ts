import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve, type ServerType } from '@hono/node-server';
import { encodePublicId } from '@taskoid/domain';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as schema from '#adapters/db/schema.js';
import { actors, tenantAdmins, tenants, workLogEvents, workLogs } from '#adapters/db/schema.js';
import { buildCliBundle } from '../../scripts/cli-binary.js';
import {
  hookPrelude,
  SUPERVISOR_WAITS_FOR_THE_WORKER,
  WORKER_BUDGET_AND_REQUEST_CLOCK_RUNS_60X_SLOW,
  WRAP_BUDGET_CLOCK_RUNS_60X_SLOW,
} from '../../scripts/hook-preludes.js';
import { integrationTimeout } from '../../scripts/runner-speed.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';

const database = `taskoid_agents_itest_${process.pid}`;
const base = process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid';
const url = new URL(base);
url.pathname = `/${database}`;
const admin = new pg.Client({ connectionString: base });
const pool = new pg.Pool({ connectionString: url.toString() });
const db = drizzle(pool, { schema });
const tenantId = 'agents-fixture';
const userId = 'agents-owner';
const token = 'agents-itest-token';
const host = hostname().replace(/[^\x21-\x7e]/gu, '').slice(0, 255);
const MOCK_CODEX = `
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const mode = process.argv[3];
out({ type: 'thread.started', thread_id: process.argv[2] });
out({ type: 'turn.started' });
if (mode === 'failed-then-started' || mode === 'failed-then-completed') {
  out({ type: 'turn.failed', error: { message: 'boom' } });
  out({ type: 'turn.started' });
}
if (mode !== 'failed-then-started') {
  out({ type: 'item.completed', item: { type: 'agent_message', text: 'done' } });
  out({ type: 'turn.completed', usage: { input_tokens: 1 } });
}
process.exitCode = mode === 'failed-then-started' ? 3 : 0;
`;

let server: ServerType | undefined;
let origin = '';
let root = '';
let repo = '';
let bundle = '';
let unhurriedHook = '';
let unhurriedWrap = '';
let databaseCreated = false;
let closing = false;
let outboxCounter = 0;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

interface Ran { code: number | null; stdout: string; stderr: string }

interface RunCliOptions {
  stdin?: string;
  env?: Record<string, string>;
  prelude?: string;
  timeoutMs?: number;
}

const runCli = (args: readonly string[], options: RunCliOptions = {}): Promise<Ran> => new Promise((resolve, reject) => {
  const timeoutMs = options.timeoutMs ?? integrationTimeout(15_000);
  const nodeArgs = options.prelude === undefined ? [bundle, ...args] : ['--require', options.prelude, bundle, ...args];
  const child = spawn(process.execPath, nodeArgs, {
    cwd: repo, stdio: ['pipe', 'pipe', 'pipe'], detached: true,
    env: { PATH: process.env['PATH'] ?? '', HOME: join(root, 'home'), TASKOID_TENANT: tenantId, ...options.env },
  });
  let stdout = '';
  let stderr = '';
  let settled = false;
  const killGroup = () => {
    try {
      if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  };
  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    killGroup();
    reject(new Error(`Timed out after ${String(timeoutMs)} ms waiting for CLI (${args.join(' ')}) to finish; stderr: ${stderr}`));
  }, timeoutMs);
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
  child.once('error', (error) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    reject(error);
  });
  child.once('close', (code) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve({ code, stdout, stderr });
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(options.stdin ?? '');
});

const newOutbox = () => {
  outboxCounter += 1;
  return join(root, `outbox-${String(outboxCounter)}`);
};

const pendingOutboxEntries = (outboxDir: string): string[] => {
  const entriesDir = join(outboxDir, 'entries');
  if (!existsSync(entriesDir)) return [];
  return readdirSync(entriesDir).filter((name) => name.endsWith('.json') && !name.startsWith('.'));
};

const waitForCondition = async <T>(
  probe: () => Promise<T>,
  predicate: (value: T) => boolean,
  description: string,
  timeoutMs = integrationTimeout(10_000),
): Promise<T> => {
  const deadline = performance.now() + timeoutMs;
  let last: T | undefined;
  for (;;) {
    last = await probe();
    if (predicate(last)) return last;
    if (performance.now() >= deadline) {
      throw new Error(`Timed out after ${String(timeoutMs)} ms waiting for ${description} (last observed: ${JSON.stringify(last)})`);
    }
    await sleep(25);
  }
};

const hook = async (
  outboxDir: string,
  harness: 'claude-code' | 'codex',
  event: string,
  payload: Record<string, unknown>,
  env: Record<string, string> = {},
  timeoutMs = integrationTimeout(15_000),
) => {
  const ran = await runCli(['hook', harness, event, '--outbox-dir', outboxDir], {
    stdin: JSON.stringify({ cwd: repo, hook_event_name: event, ...payload }),
    env,
    prelude: unhurriedHook,
    timeoutMs,
  });
  expect(ran.code, ran.stderr).toBe(0);
  const pending = pendingOutboxEntries(outboxDir);
  if (pending.length > 0) {
    throw new Error(
      `Hook delivery timed out or failed for ${harness} ${event}: ${String(pending.length)} outbox entry(ies) remained pending (stdout=${JSON.stringify(ran.stdout)}, stderr=${JSON.stringify(ran.stderr)})`,
    );
  }
  return ran;
};

const runWrapCli = async (outboxDir: string, args: readonly string[], timeoutMs = integrationTimeout(20_000)): Promise<Ran> => {
  const ran = await runCli(['wrap', '--outbox-dir', outboxDir, '--', ...args], { prelude: unhurriedWrap, timeoutMs });
  const pending = pendingOutboxEntries(outboxDir);
  if (pending.length > 0) {
    throw new Error(
      `Wrap delivery timed out or failed (${args.join(' ')}): ${String(pending.length)} outbox entry(ies) remained pending (stderr=${JSON.stringify(ran.stderr)})`,
    );
  }
  return ran;
};

const logsFor = (agentKind: 'claude-code' | 'codex', sessions: readonly string[]) =>
  db.select().from(workLogs).where(and(eq(workLogs.tenantId, tenantId), eq(workLogs.agentKind, agentKind), inArray(workLogs.nativeSessionId, [...sessions])));

const waitForLogs = (
  agentKind: 'claude-code' | 'codex',
  sessions: readonly string[],
  expectedCount: number,
  timeoutMs = integrationTimeout(10_000),
) => waitForCondition(
  () => logsFor(agentKind, sessions),
  (rows) => rows.length >= expectedCount,
  `${String(expectedCount)} ${agentKind} WorkLog(s) for sessions [${sessions.join(', ')}]`,
  timeoutMs,
);

const logsByThread = async (threads: readonly string[]) => Object.fromEntries((await db.select().from(workLogs)
  .where(and(eq(workLogs.tenantId, tenantId), eq(workLogs.agentKind, 'codex'), inArray(workLogs.nativeThreadId, [...threads])))).map((log) => [log.nativeThreadId, log]));

const waitForLogsByThread = (threads: readonly string[], timeoutMs = integrationTimeout(10_000)) => waitForCondition(
  () => logsByThread(threads),
  (byThread) => threads.every((thread) => thread in byThread),
  `codex WorkLog(s) for threads [${threads.join(', ')}]`,
  timeoutMs,
);

const openArgv = async (workLogId: string): Promise<unknown> => {
  const response = await fetch(`${origin}/api/v1/worklogs/${encodePublicId('wl', workLogId) ?? workLogId}`, { headers: { authorization: `Bearer ${token}`, 'x-tenant': tenantId } });
  expect(response.status).toBe(200);
  const body: unknown = await response.json();
  return typeof body === 'object' && body !== null && 'data' in body && typeof body.data === 'object' && body.data !== null && 'open' in body.data ? body.data.open : body;
};

const eventCount = async (workLogIds: readonly string[]) =>
  (await db.select({ id: workLogEvents.id }).from(workLogEvents).where(inArray(workLogEvents.workLogId, [...workLogIds]))).length;

const eventNames = async (workLogId: string) =>
  (await db.select({ eventName: workLogEvents.eventName, occurredAt: workLogEvents.occurredAt }).from(workLogEvents).where(eq(workLogEvents.workLogId, workLogId)))
    .sort((left, right) => left.occurredAt.getTime() - right.occurredAt.getTime()).map(({ eventName }) => eventName);

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-agents-')));
  repo = join(root, 'repo');
  mkdirSync(repo);
  mkdirSync(join(root, 'home'));
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: repo });
  writeFileSync(join(root, 'mock-codex.mjs'), MOCK_CODEX);
  bundle = await buildCliBundle(join(root, 'taskoid.cjs'));
  unhurriedHook = join(root, 'unhurried-hook.cjs');
  writeFileSync(unhurriedHook, hookPrelude({ supervisor: SUPERVISOR_WAITS_FOR_THE_WORKER, worker: WORKER_BUDGET_AND_REQUEST_CLOCK_RUNS_60X_SLOW }));
  unhurriedWrap = join(root, 'unhurried-wrap.cjs');
  writeFileSync(unhurriedWrap, WRAP_BUDGET_CLOCK_RUNS_60X_SLOW);
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const appOrigin = 'http://localhost:46317';
  const env = parseEnv({ DATABASE_URL: url.toString(), DB_DRIVER: 'node-postgres', APP_BASE_URL: appOrigin });
  if (!env.success) throw new Error(env.error.message);
  const deps = createDeps({ ...env.data, APP_BASE_URL: appOrigin }, { db, email: { sendMail: async () => {} } });
  const app = buildApp({ ...deps, authPort: { getAuthenticatedUser: async (requestHeaders) => (
    requestHeaders.get('authorization') === `Bearer ${token}` ? { userId, email: `${userId}@example.test`, name: userId, emailVerified: true } : null
  ) } });
  await db.insert(tenants).values({ id: tenantId, slug: tenantId, name: 'Agents', createdAt: new Date().toISOString() });
  await db.insert(tenantAdmins).values({ id: 'grant-agents-owner', role: 'owner', userId, tenantId });
  await db.insert(actors).values({ id: '019b0000-0000-7000-8000-000000000001', tenantId, kind: 'human', displayName: 'Owner', userId });
  const started = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
  server = started;
  await new Promise<void>((resolve) => { started.once('listening', () => { resolve(); }); });
  const address = started.address();
  if (address === null || typeof address === 'string') throw new Error('the test server has no port');
  origin = `http://127.0.0.1:${String((address satisfies AddressInfo).port)}`;
  mkdirSync(join(root, 'home/.config/taskoid'), { recursive: true });
  writeFileSync(join(root, 'home/.config/taskoid/config.json'), JSON.stringify({ version: 2, currentOrigin: origin, profiles: { [origin]: { token, tenant: tenantId } } }), { mode: 0o600 });
}, integrationTimeout(120_000));

afterAll(async () => {
  try {
    closing = true;
    await new Promise<void>((resolve) => { if (server === undefined) resolve(); else server.close(() => { resolve(); }); });
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
    if (root !== '') rmSync(root, { recursive: true, force: true });
  }
});

describe('Claude Code plugin hooks against a live server', () => {
  it('records one WorkLog per session with a child per subagent, and a replayed payload adds no event', async () => {
    const outboxDir = newOutbox();
    const session = 'cc-session-1';
    const t3 = { T3CODE_THREAD_ID: 't3-thread-1', T3CODE_ENVIRONMENT_ID: 'env-1' };
    const script: [string, Record<string, unknown>][] = [
      ['SessionStart', { session_id: session, source: 'startup' }],
      ['PostToolUse', { session_id: session, tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tool-1' }],
      ['SubagentStart', { session_id: session, agent_id: 'agent-1', agent_type: 'Explore' }],
      ['SubagentStop', { session_id: session, agent_id: 'agent-1', agent_type: 'Explore' }],
      ['Stop', { session_id: session, stop_hook_active: false }],
    ];
    const outputs: string[] = [];
    for (const [event, payload] of script) outputs.push((await hook(outboxDir, 'claude-code', event, payload, t3)).stdout);
    expect(outputs[4]).toBe('');
    const replayed = await eventCount((await logsFor('claude-code', [session])).map((log) => log.id));
    const replayOutputs: string[] = [];
    for (const [event, payload] of script.filter(([event]) => event === 'PostToolUse' || event === 'Stop')) replayOutputs.push((await hook(outboxDir, 'claude-code', event, payload, t3)).stdout);
    expect(replayOutputs.at(-1)).toBe('');
    expect(await eventCount((await logsFor('claude-code', [session])).map((log) => log.id))).toBe(replayed);
    await hook(outboxDir, 'claude-code', 'SessionEnd', { session_id: session, reason: 'exit' }, t3);

    const logs = await waitForLogs('claude-code', [session], 2);
    expect(logs).toHaveLength(2);
    const parent = logs.find((log) => log.agentId === null);
    const child = logs.find((log) => log.agentId === 'agent-1');
    expect(parent).toMatchObject({
      nativeSessionId: session, t3ThreadId: 't3-thread-1', t3EnvironmentId: 'env-1', host, state: 'ended',
      resume: { executable: 'claude', args: ['--resume', session] }, cwd: repo,
    });
    expect(parent?.endedAt).not.toBeNull();
    expect(child).toMatchObject({ nativeSessionId: session, parentWorkLogId: parent?.id, agentType: 'Explore' });
    expect(await eventCount(logs.map((log) => log.id))).toBe(replayed + 1);
  }, integrationTimeout(60_000));

  it('reports a clear timeout instead of an empty result when a hook never delivers', async () => {
    const outboxDir = newOutbox();
    const silent: Server = createServer(() => undefined);
    await new Promise<void>((resolve) => { silent.listen(0, '127.0.0.1', () => { resolve(); }); });
    try {
      const address = silent.address();
      if (address === null || typeof address === 'string') throw new Error('silent server has no port');
      const silentOrigin = `http://127.0.0.1:${String(address.port)}`;
      await expect(
        hook(outboxDir, 'claude-code', 'SessionStart', { session_id: 'never-delivered', source: 'startup' }, { TASKOID_ORIGIN: silentOrigin }, 600),
      ).rejects.toThrow(/timed out/i);
      await expect(
        waitForLogs('claude-code', ['never-delivered'], 1, 150),
      ).rejects.toThrow(/Timed out after 150 ms waiting for 1 claude-code WorkLog\(s\) for sessions \[never-delivered\]/);
    } finally {
      silent.closeAllConnections();
      await new Promise<void>((resolve) => { silent.close(() => { resolve(); }); });
    }
  }, integrationTimeout(30_000));
});

describe('Codex hooks against a live server', () => {
  it('marks an interrupted session and a failed model request', async () => {
    const outboxDir = newOutbox();
    await hook(outboxDir, 'codex', 'SessionStart', { session_id: 'cx-int', thread_id: 'cx-int', source: 'startup' });
    await hook(outboxDir, 'codex', 'Interrupt', { session_id: 'cx-int', thread_id: 'cx-int' });
    await hook(outboxDir, 'codex', 'SessionStart', { session_id: 'cx-fail', thread_id: 'cx-fail', source: 'startup' });
    await hook(outboxDir, 'codex', 'PostModelRequest', { session_id: 'cx-fail', thread_id: 'cx-fail', model: 'gpt-test', success: false, error: { type: 'rate_limit', status: 429 } });
    const logs = await waitForLogs('codex', ['cx-int', 'cx-fail'], 2);
    expect(Object.fromEntries(logs.map((log) => [log.nativeSessionId, log.state]))).toEqual({ 'cx-int': 'interrupted', 'cx-fail': 'failed' });
    expect(logs.find((log) => log.nativeSessionId === 'cx-int')?.resume).toEqual({ executable: 'codex', args: ['exec', 'resume', 'cx-int'] });
  }, integrationTimeout(60_000));

  it('keeps a fork as its own WorkLog sharing the root session and upserts later events of a thread', async () => {
    const outboxDir = newOutbox();
    await hook(outboxDir, 'codex', 'SessionStart', { session_id: 'th-root', thread_id: 'th-root', source: 'startup' });
    const fork = { session_id: 'th-fork', thread_id: 'th-fork', parent_session_id: 'th-root', forked_from_thread_id: 'th-root' };
    await hook(outboxDir, 'codex', 'SessionStart', { ...fork, source: 'resume' });
    const [forkLog] = await waitForLogs('codex', ['th-fork'], 1);
    await hook(outboxDir, 'codex', 'Stop', fork);
    await hook(outboxDir, 'codex', 'Stop', { session_id: 'th-root', thread_id: 'th-root' });
    const logs = await waitForLogs('codex', ['th-root', 'th-fork'], 2);
    expect(logs).toHaveLength(2);
    const byThread = Object.fromEntries(logs.map((log) => [log.nativeThreadId, log]));
    expect(byThread['th-root']).toMatchObject({ rootSessionId: 'th-root', forkedFromThreadId: null, resume: { executable: 'codex', args: ['exec', 'resume', 'th-root'] } });
    expect(byThread['th-fork']).toMatchObject({
      id: forkLog?.id, rootSessionId: 'th-root', forkedFromThreadId: 'th-root', resume: { executable: 'codex', args: ['exec', 'resume', 'th-fork'] },
    });
    expect(byThread['th-fork']?.version).toBeGreaterThan(forkLog?.version ?? Number.POSITIVE_INFINITY);
  }, integrationTimeout(60_000));

  it('records a fork inside the root session as its own WorkLog without moving the root thread', async () => {
    const outboxDir = newOutbox();
    await hook(outboxDir, 'codex', 'SessionStart', { session_id: 'sh-root', thread_id: 'sh-root', source: 'startup' });
    await hook(outboxDir, 'codex', 'SessionStart', { session_id: 'sh-root', thread_id: 'sh-fork', source: 'fork', forked_from_id: 'sh-root' });
    await hook(outboxDir, 'codex', 'Stop', { session_id: 'sh-root', thread_id: 'sh-fork' });
    await hook(outboxDir, 'codex', 'Stop', { session_id: 'sh-root', thread_id: 'sh-root' });
    await hook(outboxDir, 'codex', 'Stop', { session_id: 'sh-root' });
    const byThread = await waitForLogsByThread(['sh-root', 'sh-fork']);
    expect(Object.keys(byThread).sort()).toEqual(['sh-fork', 'sh-root']);
    expect(await waitForLogs('codex', ['sh-root'], 2)).toHaveLength(2);
    expect(byThread['sh-root']).toMatchObject({ rootSessionId: 'sh-root', forkedFromThreadId: null, resume: { executable: 'codex', args: ['exec', 'resume', 'sh-root'] } });
    expect(byThread['sh-fork']).toMatchObject({
      nativeSessionId: 'sh-root', rootSessionId: 'sh-root', forkedFromThreadId: 'sh-root', resume: { executable: 'codex', args: ['exec', 'resume', 'sh-fork'] },
    });
    expect(await openArgv(byThread['sh-fork']?.id ?? '')).toMatchObject({ kind: 'terminal', argv: ['codex', 'resume', 'sh-fork'] });
  }, integrationTimeout(60_000));

  it('keeps the lineage of a fork in its own session, even after a bare resume with a lost session state', async () => {
    const outboxDir = newOutbox();
    await hook(outboxDir, 'codex', 'SessionStart', { session_id: 'ds-root', thread_id: 'ds-root', source: 'startup' });
    const fork = { session_id: 'ds-fork', thread_id: 'ds-fork' };
    await hook(outboxDir, 'codex', 'SessionStart', { ...fork, source: 'fork', forked_from_id: 'ds-root' });
    await hook(outboxDir, 'codex', 'Stop', fork);
    const [before] = await waitForLogs('codex', ['ds-fork'], 1);
    rmSync(join(outboxDir, 'sessions'), { recursive: true, force: true });
    await hook(outboxDir, 'codex', 'SessionStart', { ...fork, source: 'resume' });
    await hook(outboxDir, 'codex', 'Stop', fork);
    const forkLogs = await waitForLogs('codex', ['ds-fork'], 1);
    expect(forkLogs).toHaveLength(1);
    expect(forkLogs[0]).toMatchObject({
      id: before?.id, nativeSessionId: 'ds-fork', rootSessionId: 'ds-root', forkedFromThreadId: 'ds-root', resume: { executable: 'codex', args: ['exec', 'resume', 'ds-fork'] },
    });
    expect(forkLogs[0]?.version).toBeGreaterThan(before?.version ?? Number.POSITIVE_INFINITY);
    const byThread = await waitForLogsByThread(['ds-root', 'ds-fork']);
    expect(byThread['ds-root']).toMatchObject({ rootSessionId: 'ds-root', forkedFromThreadId: null });
    expect(await openArgv(forkLogs[0]?.id ?? '')).toMatchObject({ kind: 'terminal', argv: ['codex', 'resume', 'ds-fork'] });
  }, integrationTimeout(60_000));

  it('adds no event for a replayed end and records a resumed session again', async () => {
    const outboxDir = newOutbox();
    const session = { session_id: 'rp-1', thread_id: 'rp-1' };
    await hook(outboxDir, 'codex', 'SessionStart', { ...session, source: 'startup' });
    await hook(outboxDir, 'codex', 'SessionEnd', { ...session, reason: 'exit' });
    const ids = async () => (await waitForLogs('codex', ['rp-1'], 1)).map((log) => log.id);
    const ended = await eventCount(await ids());
    await hook(outboxDir, 'codex', 'SessionEnd', { ...session, reason: 'exit' });
    await hook(outboxDir, 'codex', 'Stop', session);
    expect(await eventCount(await ids())).toBe(ended);
    await hook(outboxDir, 'codex', 'SessionStart', { ...session, source: 'resume' });
    await hook(outboxDir, 'codex', 'SessionEnd', { ...session, reason: 'exit' });
    expect(await eventCount(await ids())).toBe(ended + 2);
    const [log] = await waitForLogs('codex', ['rp-1'], 1);
    expect(log?.state).toBe('ended');
  }, integrationTimeout(60_000));

  it('adds nothing when the whole startup, end, resume and end script is replayed', async () => {
    const outboxDir = newOutbox();
    const session = { session_id: 'rp-2', thread_id: 'rp-2' };
    const script: [string, Record<string, unknown>][] = [
      ['SessionStart', { ...session, source: 'startup' }],
      ['SessionEnd', { ...session, reason: 'exit' }],
      ['SessionStart', { ...session, source: 'resume', run_id: 'rp-2-run-2' }],
      ['SessionEnd', { ...session, reason: 'exit' }],
    ];
    for (const [event, payload] of script) await hook(outboxDir, 'codex', event, payload);
    const [first] = await waitForLogs('codex', ['rp-2'], 1);
    if (first === undefined) throw new Error('Expected WorkLog for rp-2');
    expect(await eventNames(first.id)).toEqual(['session.started', 'session.ended', 'session.started', 'session.ended']);
    for (const [event, payload] of script) await hook(outboxDir, 'codex', event, payload);
    const logs = await waitForLogs('codex', ['rp-2'], 1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ id: first.id, state: 'ended' });
    expect(await eventCount([first.id])).toBe(4);
  }, integrationTimeout(60_000));
});

describe('taskoid wrap against a live server', () => {
  it('mirrors codex exec and records the whole run as one WorkLog', async () => {
    const thread = '019a0000-0000-7000-8000-0000000000aa';
    const ran = await runWrapCli(newOutbox(), [process.execPath, join(root, 'mock-codex.mjs'), thread]);
    expect(ran.code, ran.stderr).toBe(0);
    expect(ran.stdout.split('\n')[0]).toBe(JSON.stringify({ type: 'thread.started', thread_id: thread }));
    const logs = await waitForLogs('codex', [thread], 1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ nativeThreadId: thread, state: 'ended', host, cwd: repo, resume: { executable: 'codex', args: ['exec', 'resume', thread] } });
    expect(logs[0]?.endedAt).not.toBeNull();
    expect(await eventNames(logs[0]?.id ?? '')).toEqual(['session.started', 'session.ended']);
  }, integrationTimeout(60_000));

  it.each([
    ['failed-then-started', 3, 'failed', ['session.started', 'stop.failed', 'stop.failed', 'session.ended']],
    ['failed-then-completed', 0, 'ended', ['session.started', 'stop.failed', 'session.ended']],
  ])('records a %s run with the state and events of its last turn', async (mode, exitCode, state, events) => {
    const thread = mode === 'failed-then-started' ? '019a0000-0000-7000-8000-0000000000ab' : '019a0000-0000-7000-8000-0000000000ac';
    const ran = await runWrapCli(newOutbox(), [process.execPath, join(root, 'mock-codex.mjs'), thread, mode]);
    expect(ran.code, ran.stderr).toBe(exitCode);
    const logs = await waitForLogs('codex', [thread], 1);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ nativeThreadId: thread, state });
    expect((await eventNames(logs[0]?.id ?? '')).sort()).toEqual([...events].sort());
  }, integrationTimeout(60_000));
});
