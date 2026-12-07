import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildCliBundle } from './cli-binary.js';

const FINAL_FLUSH_MS = 5000;
const START_SLACK_MS = 2500;

let work: string;
let bundle: string;
let agent: string;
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

const AGENT_SCRIPT = [
  "const emit = (event) => process.stdout.write(`${JSON.stringify(event)}\\n`);",
  "emit({ type: 'thread.started', thread_id: 'th-wrap-process' });",
  "emit({ type: 'turn.started' });",
  "emit({ type: 'turn.failed', error: { message: 'model overloaded' } });",
  'setTimeout(() => process.exit(3), 50);',
].join('\n');

beforeAll(async () => {
  work = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-wrap-process-')));
  bundle = await buildCliBundle(join(work, 'taskoid.cjs'));
  agent = join(work, 'agent.mjs');
  writeFileSync(agent, AGENT_SCRIPT);
  silentServer = createServer(() => { silentRequests += 1; });
  silentOrigin = await listen(silentServer);
}, 60_000);

afterAll(async () => {
  await close(silentServer);
  rmSync(work, { recursive: true, force: true });
});

interface WrapRun { code: number | null; stdout: string; stderr: string; elapsedMs: number }

const spawnWrap = (outboxDir: string): Promise<WrapRun> => new Promise((resolve) => {
  const home = join(work, 'home');
  const cwd = join(work, 'cwd');
  mkdirSync(home, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const started = performance.now();
  const child = spawn(process.execPath, [bundle, 'wrap', '--outbox-dir', outboxDir, '--', process.execPath, agent], {
    cwd,
    env: { PATH: process.env['PATH'], HOME: home, TASKOID_ORIGIN: silentOrigin, TASKOID_WORKSPACE: 'acme', TMPDIR: tmpdir() },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  child.stdin.end();
  child.on('close', (code) => {
    resolve({ code, stdout, stderr, elapsedMs: performance.now() - started });
  });
});

const queuedEvents = (outboxDir: string): string[] => {
  const entries = join(outboxDir, 'entries');
  return readdirSync(entries).map((name) => z.object({ event: z.string() }).loose().parse(JSON.parse(readFileSync(join(entries, name), 'utf8'))).event);
};

describe('taskoid wrap as a spawned process', () => {
  it('exits with the agent exit code inside the final flush bound while the server never answers, keeping every event queued', async () => {
    const outboxDir = join(work, 'outbox');
    const run = await spawnWrap(outboxDir);
    expect(run.code, run.stderr).toBe(3);
    expect(run.stderr).toBe('');
    expect(run.stdout.split('\n').filter((line) => line !== '').map((line) => z.object({ type: z.string() }).loose().parse(JSON.parse(line)).type))
      .toEqual(['thread.started', 'turn.started', 'turn.failed']);
    expect(run.elapsedMs).toBeLessThan(FINAL_FLUSH_MS + START_SLACK_MS);
    expect(silentRequests).toBeGreaterThan(0);
    expect(queuedEvents(outboxDir).sort()).toEqual(['SessionEnd', 'SessionStart', 'Stop', 'StopFailure']);
  }, 30_000);
});
