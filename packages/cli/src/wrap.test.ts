import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';

import { workLogEventToWire, workLogToWire } from '@taskoid/contract';
import { decodePublicId, type WorkLog } from '@taskoid/domain';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { CliConfig } from './config.js';
import { hookDestination, openHookOutbox } from './hook-outbox.js';
import { invokesResume, runWrap, type WrapDeps } from './wrap.js';

const ORIGIN = 'http://taskoid.test';
const THREAD = '019a0000-0000-7000-8000-000000000001';
const PARENT = '019a0000-0000-7000-8000-000000000000';
const config: CliConfig = { version: 2, currentOrigin: ORIGIN, profiles: { [ORIGIN]: { token: 'tok', tenant: 'acme' } } };
const downFetch: typeof fetch = () => Promise.reject(new TypeError('fetch failed'));
const hangingFetch: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
  init?.signal?.addEventListener('abort', () => { reject(new Error('aborted')); });
});

const GRANDCHILD = [
  "process.on('SIGINT', () => {}); process.on('SIGTERM', () => {});",
  "const fs = require('node:fs'); fs.writeFileSync(process.argv[1] + '.tmp', String(process.pid)); fs.renameSync(process.argv[1] + '.tmp', process.argv[1]);",
  'setInterval(() => {}, 1000);',
].join(' ');

const MOCK_CODEX = `
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
const mode = process.argv[2] ?? 'ok';
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const finish = (code) => { process.exitCode = code; };
const trappedGrandchild = async (holdStdout) => {
  const pidFile = process.argv[3];
  spawn(process.execPath, ['-e', ${JSON.stringify(GRANDCHILD)}, pidFile], { stdio: ['ignore', holdStdout ? 'inherit' : 'ignore', 'ignore'] }).unref();
  while (!existsSync(pidFile)) await new Promise((resolve) => setTimeout(resolve, 10));
};
if (mode === 'plain') {
  process.stdout.write('plain output\\n');
  finish(4);
} else {
  out({ type: 'thread.started', thread_id: ${JSON.stringify(THREAD)}, ...(mode === 'fork' ? { forked_from_id: ${JSON.stringify(PARENT)} } : {}) });
  if (mode.startsWith('grandchild')) await trappedGrandchild(!mode.startsWith('grandchild-quiet'));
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
  } else if (mode === 'failed-then-started') {
    out({ type: 'turn.failed', error: { message: 'boom' } });
    out({ type: 'turn.started' });
    finish(3);
  } else if (mode === 'failed-then-completed') {
    out({ type: 'turn.failed', error: { message: 'boom' } });
    out({ type: 'turn.started' });
    out({ type: 'turn.completed', usage: { input_tokens: 1 } });
    finish(0);
  } else if (mode === 'linger') {
    out({ type: 'turn.completed', usage: { input_tokens: 1 } });
    setTimeout(() => finish(0), 300);
  } else if (mode === 'hang' || mode === 'grandchild-hang' || mode === 'grandchild-quiet-hang') {
    setInterval(() => {}, 1000);
  } else if (mode === 'gate') {
    out({ type: 'turn.completed', usage: { input_tokens: 1 } });
    while (!existsSync(process.argv[3])) await new Promise((resolve) => setTimeout(resolve, 10));
    finish(0);
  } else if (mode === 'grandchild' || mode === 'grandchild-quiet') {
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

const sampleLog = (id: string, nativeSessionId: string): WorkLog => ({
  id, tenantId: 'acme', projectId: null, actorId: null, tokenId: null, installationId: null, agentKind: 'codex', provider: null,
  nativeSessionId, nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId: null, agentType: null, parentWorkLogId: null,
  t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'test-host', cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null,
  commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
  state: 'active', evidenceLevel: 'client-reported', startedAt: '2026-12-07T10:00:00.000Z', lastActivityAt: '2026-12-07T10:00:00.000Z',
  endedAt: null, localSequence: 0, version: 1,
});

const bodySchema = z.record(z.string(), z.unknown());
const answer = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });

const firstCallHangs = () => {
  const events: string[] = [];
  let calls = 0;
  let firstAborted = false;
  const logId = randomUUID();
  const fetchImpl: typeof fetch = async (input, init) => {
    calls += 1;
    if (calls === 1) {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          firstAborted = true;
          reject(new Error('aborted'));
        });
      });
    }
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const body = bodySchema.parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
    if (url.pathname === '/api/me') return answer({ ok: true, data: {
      userId: 'owner', email: 'owner@example.test', name: 'Owner', emailVerified: true,
      tenant: { id: 'acme', slug: 'acme', name: 'Acme', memberId: null, staffRole: null },
    } });
    if (url.pathname.endsWith('/events')) {
      const eventName = z.string().parse(body['eventName']);
      events.push(eventName);
      return answer({ ok: true, data: {
        workLog: workLogToWire(sampleLog(logId, THREAD)),
        event: workLogEventToWire({
          id: randomUUID(), workLogId: logId, eventName, sourceEventId: z.string().parse(body['sourceEventId']),
          occurredAt: z.string().parse(body['occurredAt']), receivedAt: '2026-12-07T10:00:00.000Z', data: bodySchema.parse(body['data'] ?? {}),
        }),
        duplicate: false,
      } });
    }
    return answer({ ok: true, data: { workLog: workLogToWire({ ...sampleLog(logId, THREAD),
      installationId: decodePublicId('ins', z.string().parse(body['installationId'])), nativeThreadId: z.string().parse(body['nativeThreadId']),
    }) } });
  };
  return { fetchImpl, events, aborted: () => firstAborted };
};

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
  finalFlushMs?: number | undefined;
  bare?: boolean;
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
  const exitCode = await runWrap({
    command: options.command ?? process.execPath, args: options.bare === true ? args : [mock, ...args], outboxDir, budgetMs: 2000,
    ...(options.finalFlushMs === undefined ? {} : { finalFlushMs: options.finalFlushMs }),
  }, deps);
  const entries = openHookOutbox(outboxDir).list().map(({ entry }) => entry).sort((left, right) => left.sequence - right.sequence);
  return { exitCode, stdout, stderr, entries, outboxDir };
};

const shim = (name: string, threadStarted: Record<string, unknown>): string => {
  const path = join(root, name);
  writeFileSync(path, [
    `#!${process.execPath}`,
    'const out = (value) => process.stdout.write(JSON.stringify(value) + "\\n");',
    `out(${JSON.stringify({ type: 'thread.started', ...threadStarted })});`,
    "out({ type: 'turn.started' });",
    "out({ type: 'turn.completed' });",
  ].join('\n'));
  chmodSync(path, 0o755);
  return path;
};

const signalCode = (pid: number): string | undefined => {
  try {
    process.kill(pid, 0);
    return undefined;
  } catch (error) {
    return z.object({ code: z.string() }).safeParse(error).data?.code;
  }
};

const readPid = (pidFile: string): number => {
  const text = readFileSync(pidFile, 'utf8');
  const pid = /^[1-9][0-9]*$/u.test(text) ? Number(text) : Number.NaN;
  if (!Number.isSafeInteger(pid) || pid < 2) throw new Error(`${pidFile} holds no usable pid: ${JSON.stringify(text)}`);
  return pid;
};

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const summary = (entries: Awaited<ReturnType<typeof wrap>>['entries']) =>
  entries.map((entry) => [entry.event, entry.workLogEvent?.eventName ?? null, entry.upsert['state'] ?? null]);

describe('invokesResume', () => {
  it.each([
    [['exec', '--json', 'resume'], false],
    [['exec', 'resume', THREAD, '--json'], true],
    [['e', 'resume', '--last'], true],
    [['resume', THREAD], true],
    [['resume'], false],
    [['-m', 'resume', 'exec', 'say hi'], false],
    [['--model=gpt', 'exec', '-c', 'x=1', 'resume', '--last'], true],
    [['exec', '--', 'resume', THREAD], false],
    [['exec', 'resume', '--', 'th-1'], true],
    [['resume', '--', 'th-1'], true],
    [['exec', 'resume', '--'], false],
    [['exec', '--json', '--', 'resume', 'th-1'], false],
    [['exec', 'fix the resume bug'], false],
  ])('reads %j as a resume: %s', (args, resumes) => {
    expect(invokesResume(args)).toBe(resumes);
  });
});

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
      ['StopFailure', 'stop.failed', 'failed'],
      ['SessionEnd', 'session.ended', 'failed'],
    ]);
    expect(result.entries.at(-1)?.upsert['endedAt']).toEqual(expect.any(String));
  });

  it('records a failure of the exit when a turn started after a failed turn and the agent exits non-zero', async () => {
    const result = await wrap(['failed-then-started']);
    expect(result.exitCode).toBe(3);
    expect(summary(result.entries)).toEqual([
      ['SessionStart', 'session.started', 'active'],
      ['StopFailure', 'stop.failed', 'failed'],
      ['StopFailure', 'stop.failed', 'failed'],
      ['SessionEnd', 'session.ended', 'failed'],
    ]);
    expect(result.entries.at(-2)?.workLogEvent?.data).toMatchObject({ error: { category: 'unknown' } });
    expect(result.entries.at(-1)?.upsert['endedAt']).toEqual(expect.any(String));
  });

  it('ends a session as ended when a failed turn is followed by a started and completed one', async () => {
    const result = await wrap(['failed-then-completed']);
    expect(result.exitCode).toBe(0);
    expect(summary(result.entries)).toEqual([
      ['SessionStart', 'session.started', 'active'],
      ['StopFailure', 'stop.failed', 'failed'],
      ['Stop', null, 'active'],
      ['SessionEnd', 'session.ended', 'ended'],
    ]);
  });

  it('turns a trailing error event into the failure of the exit', async () => {
    const result = await wrap(['error']);
    expect(result.exitCode).toBe(5);
    expect(summary(result.entries).slice(-2)).toEqual([['StopFailure', 'stop.failed', 'failed'], ['SessionEnd', 'session.ended', 'failed']]);
  });

  it('ends a session whose failed turn was followed by a completed one as ended', async () => {
    const result = await wrap(['recovered']);
    expect(result.exitCode).toBe(0);
    expect(summary(result.entries).map(([event]) => event)).toEqual(['SessionStart', 'StopFailure', 'Stop', 'SessionEnd']);
    expect(result.entries.at(-2)?.upsert['state']).toBe('active');
    expect(result.entries.at(-1)?.upsert['state']).toBe('ended');
  });

  it('marks a resumed or forked thread as such', async () => {
    const codex = shim('codex', { thread_id: THREAD });
    const started = await wrap(['exec', 'fix the resume bug'], { command: codex, bare: true });
    expect(started.entries[0]?.workLogEvent?.data['source']).toBe('startup');
    const resumed = await wrap(['exec', 'resume', THREAD], { command: codex, bare: true });
    expect(resumed.entries[0]?.workLogEvent?.data['source']).toBe('resume');
    expect(resumed.entries[0]?.upsert['startedAt']).toBeUndefined();
    const forked = await wrap(['fork']);
    expect(forked.entries[0]?.workLogEvent?.data).toMatchObject({ source: 'fork' });
    expect(forked.entries[0]?.upsert).toMatchObject({ nativeThreadId: THREAD, forkedFromThreadId: PARENT, rootSessionId: PARENT });
  });

  it('keeps a session id distinct from the thread id', async () => {
    const result = await wrap(['exec', 'hi'], { command: shim('codex-session', { thread_id: THREAD, session_id: PARENT }), bare: true });
    expect(result.entries.map((entry) => [entry.nativeSessionId, entry.threadId])).toEqual([[PARENT, THREAD], [PARENT, THREAD], [PARENT, THREAD]]);
    expect(result.entries[0]?.upsert).toMatchObject({ nativeThreadId: THREAD, rootSessionId: PARENT, resume: { executable: 'codex', args: ['exec', 'resume', THREAD] } });
    const nested = await wrap([], { command: shim('codex-nested', { thread_id: THREAD, thread: { sessionId: PARENT } }), bare: true });
    expect(nested.entries[0]?.nativeSessionId).toBe(PARENT);
    const blank = await wrap([], { command: shim('codex-blank-session', { type: 'thread.started', thread_id: 'th-1', session_id: '   ' }), bare: true });
    expect(blank.entries.map((entry) => [entry.nativeSessionId, entry.threadId])).toEqual([['th-1', 'th-1'], ['th-1', 'th-1'], ['th-1', 'th-1']]);
    const unsafe = await wrap([], { command: shim('codex-unsafe-session', { thread_id: THREAD, session_id: 'a\u0007b', thread: { sessionId: ` ${PARENT} ` } }), bare: true });
    expect(unsafe.entries[0]?.nativeSessionId).toBe(PARENT);
  });

  it('falls back to the thread id when the session id is a lone surrogate and still records the WorkLog', async () => {
    const result = await wrap([], { command: shim('codex-surrogate-session', { thread_id: THREAD, session_id: '\uD800' }), bare: true });
    expect(result.exitCode).toBe(0);
    expect(result.entries.map((entry) => [entry.nativeSessionId, entry.threadId])).toEqual([[THREAD, THREAD], [THREAD, THREAD], [THREAD, THREAD]]);
    expect(summary(result.entries).map(([event]) => event)).toEqual(['SessionStart', 'Stop', 'SessionEnd']);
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
      ['Interrupt', 'session.interrupted', 'interrupted'],
      ['SessionEnd', 'session.ended', 'interrupted'],
    ]);
    expect(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM')).toBe(0);
  });

  it.each([
    ['5000 ms when no bound is given', undefined, 5000],
    ['the requested bound', 300, 300],
  ])('fails open when the API hangs: aborts the final flush at exactly %s and keeps every event queued', async (_label, finalFlushMs, boundMs) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
    const fetched: AbortSignal[] = [];
    const recording: typeof fetch = (input, init) => {
      if (init?.signal instanceof AbortSignal) fetched.push(init.signal);
      return hangingFetch(input, init);
    };
    const gate = join(root, `gate-${String(counter + 1)}`);
    const until = async (condition: () => boolean, failure: string): Promise<void> => {
      for (let attempt = 0; attempt < 1000; attempt += 1) {
        if (condition()) return;
        await sleep(5);
      }
      throw new Error(failure);
    };
    try {
      let settled = false;
      const running = wrap(['gate', gate], { fetchImpl: recording, stdinIsTTY: true, finalFlushMs }).finally(() => {
        settled = true;
      });
      await until(() => fetched.length > 0, 'the background flush never started');
      writeFileSync(gate, '');
      const open = () => fetched.slice(1).find((candidate) => !candidate.aborted);
      await until(() => fetched[0]?.aborted === true && open() !== undefined && vi.getTimerCount() === 1, 'the final flush never started');
      const signal = open();
      if (signal === undefined) throw new Error('the final flush lost its signal');
      vi.advanceTimersByTime(boundMs - 1);
      expect(signal.aborted).toBe(false);
      await sleep(20);
      expect(settled).toBe(false);
      vi.advanceTimersByTime(1);
      expect(signal.aborted).toBe(true);
      const result = await running;
      expect(result.exitCode).toBe(0);
      expect(result.stdout.text()).toContain('"turn.completed"');
      expect(summary(result.entries).map(([event]) => event)).toEqual(['SessionStart', 'Stop', 'SessionEnd']);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('keeps every entry when an exit aborts a hanging background flush and delivers them in the final flush', async () => {
    const server = firstCallHangs();
    const result = await wrap(['linger'], { fetchImpl: server.fetchImpl, finalFlushMs: 3000 });
    expect(result.exitCode).toBe(0);
    expect(server.aborted()).toBe(true);
    expect(result.entries).toEqual([]);
    expect(server.events).toEqual(['session.started', 'session.ended']);
    expect(openHookOutbox(result.outboxDir).readDestination(hookDestination(ORIGIN, 'acme'))).not.toHaveProperty('retryAt');
  });

  it.each([
    ['SIGINT after the grandchild closed stdout', 'grandchild-quiet-hang', true],
    ['a normal exit after the grandchild closed stdout', 'grandchild-quiet', false],
    ['a normal exit while the grandchild holds stdout', 'grandchild', false],
    ['SIGINT while the grandchild holds stdout', 'grandchild-hang', true],
  ])('kills a grandchild that traps SIGINT and SIGTERM on %s before returning', async (_label, mode, interrupt) => {
    const pidFile = join(root, `grandchild-${String(counter + 1)}.pid`);
    const signals = new EventEmitter();
    let sent = false;
    const result = await wrap([mode, pidFile], { signals, onText: (text) => {
      if (interrupt && !sent && text.includes('{"text":"ł"}')) {
        sent = true;
        signals.emit('SIGINT', 'SIGINT');
      }
    } });
    const pid = readPid(pidFile);
    const code = signalCode(pid);
    if (code === undefined) process.kill(pid, 'SIGKILL');
    expect(code).toBe('ESRCH');
    expect(result.exitCode).toBe(interrupt ? 130 : 0);
    expect(summary(result.entries).at(-1)?.[0]).toBe('SessionEnd');
  });

  it('returns after the drain grace when a terminal-attached command leaves a grandchild holding stdout', async () => {
    const pidFile = join(root, `grandchild-${String(counter + 1)}.pid`);
    const result = await wrap(['grandchild', pidFile], { stdinIsTTY: true });
    const pid = readPid(pidFile);
    try {
      expect(result.exitCode).toBe(0);
      expect(alive(pid)).toBe(true);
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
