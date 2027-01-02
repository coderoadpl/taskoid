import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { workLogEventToWire, workLogToWire } from '@taskoid/contract';
import { decodePublicId, type WorkLog } from '@taskoid/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildCliBundle } from './cli-binary.js';
import { RECORD_HOST_STALL } from './host-stall.js';

const FINAL_FLUSH_MS = 5000;
const START_SLACK_MS = 2500;
const SLOW_RESPONSE_MS = 350;
const SLOW_TURNS = 10;
const THREAD = 'th-wrap-process';

let work: string;
let bundle: string;
let agent: string;
let silentServer: Server;
let silentOrigin: string;
let silentRequests = 0;
let slowAgent: string;
let slowServer: Server;
let slowOrigin: string;
const slowEvents: string[] = [];
let slowGitBin: string;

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

const AGENT_SCRIPT = [
  "const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\\n`);",
  `emit({ type: 'thread.started', thread_id: '${THREAD}' });`,
  "emit({ type: 'turn.started' });",
  "emit({ type: 'turn.failed', error: { message: 'model overloaded' } });",
  'setTimeout(() => process.exit(3), 50);',
].join('\n');

const SLOW_AGENT_SCRIPT = [
  "const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\\n`);",
  `emit({ type: 'thread.started', thread_id: '${THREAD}' });`,
  `for (let turn = 0; turn < ${String(SLOW_TURNS)}; turn += 1) {`,
  "  emit({ type: 'turn.started' });",
  "  emit({ type: 'turn.failed', error: { message: `overloaded ${turn}` } });",
  "  emit({ type: 'turn.started' });",
  "  emit({ type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } });",
  '}',
  'setTimeout(() => process.exit(3), 50);',
].join('\n');

const SLOW_GIT_SCRIPT = [
  '#!/bin/sh',
  'if mkdir "$SLOW_GIT_MARKER" 2>/dev/null; then sleep 1.5; fi',
  'PATH="$SLOW_GIT_PATH" exec git "$@"',
].join('\n');

const recordWrapClock = (file: string): string => `
${RECORD_HOST_STALL}
let agent = null;
let agentExit = null;
require('node:diagnostics_channel').subscribe('child_process', ({ process: child }) => {
  if (agent !== null) return;
  agent = child;
  child.once('exit', () => { agentExit = { atMs: performance.now(), stalledMs: hostStall.stalledMs() }; });
});
process.on('exit', () => {
  const exitedAtMs = performance.now();
  require('node:fs').writeFileSync(${JSON.stringify(file)}, JSON.stringify({ agentExit, exitedAtMs, stalledMs: hostStall.stalledMs() }));
});
`;

const REQUESTS_NEVER_TIME_OUT = `
AbortSignal.timeout = () => new AbortController().signal;
`;

const wrapClockSchema = z.object({
  agentExit: z.object({ atMs: z.number(), stalledMs: z.number() }).nullable(), exitedAtMs: z.number(), stalledMs: z.number(),
});

const sampleLog = (id: string): WorkLog => ({
  id, tenantId: 'acme', projectId: null, actorId: null, tokenId: null, installationId: null, agentKind: 'codex', provider: null,
  nativeSessionId: THREAD, nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
  t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'test-host', cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null,
  commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
  state: 'active', evidenceLevel: 'client-reported', startedAt: '2026-12-07T10:00:00.000Z', lastActivityAt: '2026-12-07T10:00:00.000Z',
  endedAt: null, localSequence: 0, version: 1,
});

const bodySchema = z.record(z.string(), z.unknown());

const readBody = (request: IncomingMessage): Promise<string> => new Promise((resolve) => {
  const chunks: Buffer[] = [];
  request.on('data', (chunk: Buffer) => { chunks.push(chunk); });
  request.on('end', () => { resolve(Buffer.concat(chunks).toString('utf8')); });
});

const slowAnswer = async (request: IncomingMessage, logId: string): Promise<unknown> => {
  const text = await readBody(request);
  const body = bodySchema.parse(JSON.parse(text === '' ? '{}' : text));
  await new Promise((resolve) => { setTimeout(resolve, SLOW_RESPONSE_MS); });
  const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
  if (path === '/api/me') return { ok: true, data: {
    userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
    tenant: { id: 'acme', slug: 'acme', name: 'Acme', memberId: null, staffRole: null },
  } };
  if (!path.endsWith('/events')) return { ok: true, data: { workLog: workLogToWire({ ...sampleLog(logId),
    nativeThreadId: THREAD, installationId: decodePublicId('ins', z.string().parse(body['installationId'])),
  }) } };
  const workLog = workLogToWire(sampleLog(logId));
  const eventName = z.string().parse(body['eventName']);
  slowEvents.push(eventName);
  return { ok: true, data: {
    workLog,
    event: workLogEventToWire({
      id: randomUUID(), workLogId: logId, eventName, sourceEventId: z.string().parse(body['sourceEventId']),
      occurredAt: z.string().parse(body['occurredAt']), receivedAt: '2026-12-07T10:00:00.000Z', data: bodySchema.parse(body['data'] ?? {}),
    }),
    duplicate: false,
  } };
};

beforeAll(async () => {
  work = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-wrap-process-')));
  bundle = await buildCliBundle(join(work, 'taskoid.cjs'));
  agent = join(work, 'agent.mjs');
  writeFileSync(agent, AGENT_SCRIPT);
  silentServer = createServer(() => { silentRequests += 1; });
  silentOrigin = await listen(silentServer);
  slowAgent = join(work, 'slow-agent.mjs');
  writeFileSync(slowAgent, SLOW_AGENT_SCRIPT);
  const logId = randomUUID();
  slowServer = createServer((request, response) => {
    void slowAnswer(request, logId).then((value) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    }, () => { response.destroy(); });
  });
  slowOrigin = await listen(slowServer);
  slowGitBin = join(work, 'slow-git');
  mkdirSync(slowGitBin);
  writeFileSync(join(slowGitBin, 'git'), SLOW_GIT_SCRIPT, { mode: 0o755 });
}, 60_000);

afterAll(async () => {
  await close(silentServer);
  await close(slowServer);
  rmSync(work, { recursive: true, force: true });
});

interface WrapRun {
  code: number | null;
  stdout: string;
  stderr: string;
  elapsedMs: number;
  flush: { wallMs: number; elapsedMs: number } | null;
}

interface SpawnTarget { origin: string; agentPath: string; prelude?: string; env?: Record<string, string> }

const spawnWrap = (outboxDir: string, target: SpawnTarget): Promise<WrapRun> => new Promise((resolve) => {
  const home = join(work, 'home');
  const cwd = join(work, 'cwd');
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const clockFile = `${outboxDir}-clock.json`;
  const prelude = `${outboxDir}-prelude.cjs`;
  writeFileSync(prelude, `${recordWrapClock(clockFile)}${target.prelude ?? ''}`);
  const child = spawn(process.execPath, ['--require', prelude, bundle, 'wrap', '--outbox-dir', outboxDir, '--', process.execPath, target.agentPath], {
    cwd,
    env: { PATH: process.env['PATH'], HOME: home, TASKOID_ORIGIN: target.origin, TASKOID_WORKSPACE: 'acme', TMPDIR: tmpdir(), ...target.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  child.stdin.end();
  child.on('close', (code) => {
    const { agentExit, exitedAtMs, stalledMs } = wrapClockSchema.parse(JSON.parse(readFileSync(clockFile, 'utf8')));
    resolve({
      code, stdout, stderr, elapsedMs: exitedAtMs - stalledMs,
      flush: agentExit === null ? null : { wallMs: exitedAtMs - agentExit.atMs, elapsedMs: exitedAtMs - agentExit.atMs - (stalledMs - agentExit.stalledMs) },
    });
  });
});

const queuedEvents = (outboxDir: string): string[] => {
  const entries = join(outboxDir, 'entries');
  return readdirSync(entries).map((name) => z.object({ event: z.string() }).loose().parse(JSON.parse(readFileSync(join(entries, name), 'utf8'))).event);
};

describe('taskoid wrap as a spawned process', () => {
  it('exits with the agent exit code inside the final flush bound while the server never answers, keeping every event queued', async () => {
    const outboxDir = join(work, 'outbox');
    const run = await spawnWrap(outboxDir, { origin: silentOrigin, agentPath: agent });
    expect(run.code, run.stderr).toBe(3);
    expect(run.stderr).toBe('');
    expect(run.stdout.split('\n').filter((line) => line !== '').map((line) => z.object({ type: z.string() }).loose().parse(JSON.parse(line)).type))
      .toEqual(['thread.started', 'turn.started', 'turn.failed']);
    expect(run.elapsedMs).toBeLessThan(FINAL_FLUSH_MS + START_SLACK_MS);
    expect(silentRequests).toBeGreaterThan(0);
    expect(queuedEvents(outboxDir).sort()).toEqual(['SessionEnd', 'SessionStart', 'StopFailure']);
  }, 30_000);

  it('waits for a git lookup slower than a harness hook may take, keeping SessionStart queued', async () => {
    const outboxDir = join(work, 'outbox-slow-git');
    const marker = join(work, 'slow-git-answered');
    const realPath = process.env['PATH'] ?? '';
    const run = await spawnWrap(outboxDir, {
      origin: silentOrigin, agentPath: agent,
      env: { PATH: `${slowGitBin}${delimiter}${realPath}`, SLOW_GIT_PATH: realPath, SLOW_GIT_MARKER: marker },
    });
    expect(run.code, run.stderr).toBe(3);
    expect(run.stderr).toBe('');
    expect(existsSync(marker)).toBe(true);
    expect(queuedEvents(outboxDir).sort()).toEqual(['SessionEnd', 'SessionStart', 'StopFailure']);
  }, 30_000);

  it('stops flushing a slow server at the final flush bound after the agent is done, keeping the rest queued', async () => {
    const outboxDir = join(work, 'outbox-slow');
    const run = await spawnWrap(outboxDir, { origin: slowOrigin, agentPath: slowAgent, prelude: REQUESTS_NEVER_TIME_OUT });
    expect(run.code, run.stderr).toBe(3);
    expect(run.stderr).toBe('');
    expect(run.flush).not.toBeNull();
    expect(run.flush?.wallMs ?? 0).toBeGreaterThanOrEqual(FINAL_FLUSH_MS - 500);
    expect(run.flush?.elapsedMs ?? Infinity).toBeLessThan(FINAL_FLUSH_MS + START_SLACK_MS);
    const queued = queuedEvents(outboxDir);
    expect(slowEvents.length).toBeGreaterThan(0);
    expect(queued.length).toBeGreaterThan(0);
    expect(queued.length).toBeLessThan(2 + 2 * SLOW_TURNS);
    expect(queued).toContain('SessionEnd');
  }, 30_000);
});
