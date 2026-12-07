import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { CliConfig } from './config.js';
import { openHookOutbox } from './hook-outbox.js';
import { runWrap, type WrapDeps } from './wrap.js';

const ORIGIN = 'http://taskoid.test';
const THREAD = '019a0000-0000-7000-8000-000000000001';
const PARENT = '019a0000-0000-7000-8000-000000000000';
const config: CliConfig = { version: 2, currentOrigin: ORIGIN, profiles: { [ORIGIN]: { token: 'tok', tenant: 'acme' } } };
const downFetch: typeof fetch = () => Promise.reject(new TypeError('fetch failed'));
const hangingFetch: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')); });
});

const MOCK_CODEX = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
const mode = process.argv[2] ?? 'ok';
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const finish = (code) => { process.exitCode = code; };
const holdStdout = () => {
  const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'ignore'] });
  grandchild.unref();
  writeFileSync(process.argv[3], String(grandchild.pid));
};
if (mode === 'plain') {
  process.stdout.write('plain output\\n');
  finish(4);
} else {
  out({ type: 'thread.started', thread_id: ${JSON.stringify(THREAD)}, ...(mode === 'fork' ? { forked_from_id: ${JSON.stringify(PARENT)} } : {}) });
  if (mode.startsWith('grandchild')) holdStdout();
  out({ type: 'turn.started' });
  process.stdout.write('not json at all\\n');
  if (mode === 'huge') process.stdout.write('{"type":"turn.failed","pad":"' + 'x'.repeat(1100000) + '"}\\n');
  process.stdout.write(Buffer.from([0x7b, 0x22, 0x74, 0x65, 0x78, 0x74, 0x22, 0x3a, 0x22, 0xc5]));
  process.stdout.write(Buffer.from([0x82, 0x22, 0x7d, 0x0a]));
  if (mode === 'failed') {
    out({ type: 'error', message: 'stream lost' });
    out({ type: 'turn.failed', error: { message: 'boom' } });
    finish(3);
  } else if (mode === 'error') {
    out({ type: 'error', message: 'stream lost' });
    finish(5);
  } else if (mode === 'recovered') {
    out({ type: 'turn.failed', error: { message: 'boom' } });
    out({ type: 'turn.completed', usage: { input_tokens: 1 } });
    finish(0);
  } else if (mode === 'hang' || mode === 'grandchild-hang') {
    setInterval(() => {}, 1000);
  } else if (mode === 'grandchild') {
    out({ type: 'turn.completed', usage: { input_tokens: 1 } });
    finish(0);
  } else {
    out({ type: 'turn.completed', usage: { input_tokens: 1 } });
    finish(Number(process.argv[3] ?? 0));
  }
}
`;

let root: string;
let mock: string;
let repo: string;
let counter = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-wrap-')));
  mock = join(root, 'mock-codex.mjs');
  writeFileSync(mock, MOCK_CODEX);
  repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['-c', 'init.defaultBranch=main', 'init', '-q'], { cwd: repo });
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const capture = (onText?: (text: string) => void) => {
  const chunks: Buffer[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk);
      onText?.(Buffer.concat(chunks).toString('utf8'));
      done();
    },
  });
  return { stream, bytes: () => Buffer.concat(chunks), text: () => Buffer.concat(chunks).toString('utf8') };
};

interface WrapOptions {
  fetchImpl?: typeof fetch;
  command?: string;
  signals?: EventEmitter;
  onText?: (text: string) => void;
  stdinIsTTY?: boolean;
  finalFlushMs?: number;
}

const wrap = async (args: string[], options: WrapOptions = {}) => {
  counter += 1;
  const outboxDir = join(root, `outbox-${String(counter)}`);
  const stdout = capture(options.onText);
  const stderr = capture();
  const deps: WrapDeps = {
    env: {}, cwd: repo, hostname: 'test-host', now: Date.now, loadConfig: () => config, fetchImpl: options.fetchImpl ?? downFetch,
    stdout: stdout.stream, stderr: stderr.stream, ...(options.signals === undefined ? {} : { signals: options.signals }),
    stdinIsTTY: options.stdinIsTTY ?? false, shutdownGraceMs: 1000, drainGraceMs: 100,
  };
  const started = performance.now();
  const exitCode = await runWrap({
    command: options.command ?? process.execPath, args: [mock, ...args], outboxDir, budgetMs: 2000,
    ...(options.finalFlushMs === undefined ? {} : { finalFlushMs: options.finalFlushMs }),
  }, deps);
  const entries = openHookOutbox(outboxDir).list().map(({ entry }) => entry).sort((left, right) => left.sequence - right.sequence);
  return { exitCode, stdout, stderr, entries, elapsedMs: performance.now() - started };
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const eventually = async (check: () => boolean, timeoutMs = 2000): Promise<boolean> => {
  const until = performance.now() + timeoutMs;
  while (performance.now() < until) {
    if (check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return check();
};

const summary = (entries: Awaited<ReturnType<typeof wrap>>['entries']) =>
  entries.map((entry) => [entry.event, entry.workLogEvent?.eventName ?? null, entry.upsert['state'] ?? null]);

describe('runWrap', () => {
  it('passes stdout through byte for byte, keeps the exit code and records the session lifecycle', async () => {
    const result = await wrap([]);
    expect(result.exitCode).toBe(0);
    const lines = result.stdout.text().split('\n');
    expect(lines.slice(0, 4)).toEqual([JSON.stringify({ type: 'thread.started', thread_id: THREAD }), '{"type":"turn.started"}', 'not json at all', '{"text":"ł"}']);
    expect(summary(result.entries)).toEqual([
      ['SessionStart', 'session.started', 'active'],
      ['Stop', null, null],
      ['SessionEnd', 'session.ended', 'ended'],
    ]);
    expect(result.entries.every((entry) => entry.harness === 'codex' && entry.nativeSessionId === THREAD && entry.threadId === THREAD)).toBe(true);
    expect(result.entries[0]?.upsert).toMatchObject({ nativeThreadId: THREAD, resume: { executable: 'codex', args: ['exec', 'resume', THREAD] }, cwd: repo });
    expect(result.entries[0]?.upsert['startedAt']).toEqual(expect.any(String));
    expect(result.entries[2]?.upsert['endedAt']).toEqual(expect.any(String));
  });

  it('records a non-zero exit without a failed turn as a failure before the end', async () => {
    const result = await wrap(['ok', '7']);
    expect(result.exitCode).toBe(7);
    expect(summary(result.entries)).toEqual([
      ['SessionStart', 'session.started', 'active'],
      ['Stop', null, null],
      ['StopFailure', 'stop.failed', 'failed'],
      ['SessionEnd', 'session.ended', 'failed'],
    ]);
    expect(result.entries.at(-1)?.upsert['endedAt']).toEqual(expect.any(String));
  });

  it('records a failed turn once and keeps the exit code', async () => {
    const result = await wrap(['failed']);
    expect(result.exitCode).toBe(3);
    expect(summary(result.entries)).toEqual([
      ['SessionStart', 'session.started', 'active'],
      ['Stop', null, null],
      ['StopFailure', 'stop.failed', 'failed'],
      ['SessionEnd', 'session.ended', 'failed'],
    ]);
    expect(result.entries.at(-1)?.upsert['endedAt']).toEqual(expect.any(String));
  });

  it('turns a trailing error event into the failure of the exit', async () => {
    const result = await wrap(['error']);
    expect(result.exitCode).toBe(5);
    expect(summary(result.entries).slice(-2)).toEqual([['StopFailure', 'stop.failed', 'failed'], ['SessionEnd', 'session.ended', 'failed']]);
  });

  it('ends a session whose failed turn was followed by a completed one as ended', async () => {
    const result = await wrap(['recovered']);
    expect(result.exitCode).toBe(0);
    expect(summary(result.entries).map(([event]) => event)).toEqual(['SessionStart', 'Stop', 'StopFailure', 'Stop', 'SessionEnd']);
    expect(result.entries.at(-2)?.upsert['state']).toBe('active');
    expect(result.entries.at(-1)?.upsert['state']).toBe('ended');
  });

  it('marks a resumed or forked thread as such', async () => {
    const resumed = await wrap(['resume']);
    expect(resumed.entries[0]?.workLogEvent?.data).toMatchObject({ source: 'resume' });
    expect(resumed.entries[0]?.upsert['startedAt']).toBeUndefined();
    const forked = await wrap(['fork']);
    expect(forked.entries[0]?.workLogEvent?.data).toMatchObject({ source: 'fork' });
    expect(forked.entries[0]?.upsert).toMatchObject({ nativeThreadId: THREAD, forkedFromThreadId: PARENT, rootSessionId: PARENT });
  });

  it('forwards SIGINT, exits 128 + 2 and records the interruption after the end', async () => {
    const signals = new EventEmitter();
    let sent = false;
    const result = await wrap(['hang'], { signals, onText: (text) => {
      if (!sent && text.includes('{"text":"ł"}')) {
        sent = true;
        signals.emit('SIGINT', 'SIGINT');
      }
    } });
    expect(result.exitCode).toBe(130);
    expect(summary(result.entries)).toEqual([
      ['SessionStart', 'session.started', 'active'],
      ['Stop', null, null],
      ['Interrupt', 'session.interrupted', 'interrupted'],
      ['SessionEnd', 'session.ended', 'interrupted'],
    ]);
    expect(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('fails open within the final flush bound when the API hangs and keeps every event queued', async () => {
    const result = await wrap([], { fetchImpl: hangingFetch, finalFlushMs: 300 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.text()).toContain('"turn.completed"');
    expect(result.elapsedMs).toBeLessThan(1500);
    expect(summary(result.entries).map(([event]) => event)).toEqual(['SessionStart', 'Stop', 'SessionEnd']);
  });

  it.each([
    ['a normal exit', 'grandchild', false],
    ['SIGINT', 'grandchild-hang', true],
  ])('stops a grandchild that keeps stdout open after %s', async (_label, mode, interrupt) => {
    const pidFile = join(root, `grandchild-${String(counter + 1)}.pid`);
    const signals = new EventEmitter();
    let sent = false;
    const result = await wrap([mode, pidFile], { signals, onText: (text) => {
      if (interrupt && !sent && text.includes('{"text":"ł"}')) {
        sent = true;
        signals.emit('SIGINT', 'SIGINT');
      }
    } });
    expect(result.exitCode).toBe(interrupt ? 130 : 0);
    expect(result.elapsedMs).toBeLessThan(5000);
    expect(summary(result.entries).at(-1)?.[0]).toBe('SessionEnd');
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(await eventually(() => !alive(pid))).toBe(true);
  });

  it('returns after the drain grace when a terminal-attached command leaves a grandchild holding stdout', async () => {
    const pidFile = join(root, `grandchild-${String(counter + 1)}.pid`);
    const result = await wrap(['grandchild', pidFile], { stdinIsTTY: true });
    const pid = Number(readFileSync(pidFile, 'utf8'));
    try {
      expect(result.exitCode).toBe(0);
      expect(result.elapsedMs).toBeLessThan(5000);
      expect(summary(result.entries).map(([event]) => event)).toEqual(['SessionStart', 'Stop', 'SessionEnd']);
    } finally {
      if (alive(pid)) process.kill(pid, 'SIGKILL');
    }
  });

  it('records nothing for a command without a thread and still mirrors it', async () => {
    const result = await wrap(['plain']);
    expect(result.exitCode).toBe(4);
    expect(result.stdout.text()).toBe('plain output\n');
    expect(result.entries).toEqual([]);
  });

  it('passes an oversized line through without parsing it', async () => {
    const result = await wrap(['huge']);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.bytes().length).toBeGreaterThan(1_100_000);
    expect(summary(result.entries).map(([event]) => event)).toEqual(['SessionStart', 'Stop', 'SessionEnd']);
  });

  it('exits 127 when the command cannot start', async () => {
    const result = await wrap([], { command: join(root, 'no-such-codex') });
    expect(result.exitCode).toBe(127);
    expect(result.stderr.text()).toContain('taskoid wrap: cannot start');
    expect(result.entries).toEqual([]);
  });
});
