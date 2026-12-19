import { PassThrough, Writable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import {
  forwardStdin, HOOK_DEFAULT_BUDGET_MS, HOOK_HARD_LIMIT_MS, HOOK_INNER_ENV, hookHardBudgetMs, parseHookInvocation, trySuperviseHook, type HookInvocation,
} from './hook-supervisor.js';

const parse = (...args: string[]): HookInvocation | null => parseHookInvocation(['node', 'taskoid', ...args]);

const invocation = (overrides: Partial<HookInvocation> = {}): HookInvocation => ({
  harness: 'claude-code', event: 'SessionStart', json: false, outboxDir: undefined, budgetMs: HOOK_DEFAULT_BUDGET_MS,
  origin: undefined, apiUrl: undefined, workspace: undefined, tenant: undefined, ...overrides,
});

describe('parseHookInvocation', () => {
  it('reads a bare hook invocation with the default budget', () => {
    expect(parse('hook', 'claude-code', 'SessionStart')).toEqual(invocation());
  });

  it('reads the global flags before the hook command', () => {
    expect(parse(
      '--json', '--origin', 'http://a.test', '--api-url', 'http://b.test', '--workspace', 'acme', '--tenant', 'beta',
      '--idempotency-key', 'k-1', '--actor', 'agent', '--session', 's-1', '--quiet', 'hook', 'claude-code', 'SessionStart',
    )).toEqual(invocation({ json: true, origin: 'http://a.test', apiUrl: 'http://b.test', workspace: 'acme', tenant: 'beta' }));
  });

  it('reads the global and hook flags after the hook command', () => {
    expect(parse(
      'hook', '--outbox-dir', '/tmp/outbox', 'codex', '--json', 'Stop', '--budget-ms', '600', '--workspace', 'acme', '--quiet',
      '--origin', 'http://a.test', '--actor', 'agent', '--session', 's-1', '--idempotency-key', 'k-1',
    )).toEqual(invocation({ harness: 'codex', event: 'Stop', json: true, outboxDir: '/tmp/outbox', budgetMs: 600, workspace: 'acme', origin: 'http://a.test' }));
  });

  it('reads the --flag=value syntax and keeps the last repeated value', () => {
    expect(parse(
      '--origin=http://a.test', '--api-url=http://b.test', '--workspace=acme', '--tenant=beta', '--idempotency-key=k', '--actor=agent', '--session=s',
      'hook', 'antigravity', 'Stop', '--outbox-dir=/tmp/one', '--outbox-dir=/tmp/two', '--budget-ms=0', '--workspace=zeta',
    )).toEqual(invocation({
      harness: 'antigravity', event: 'Stop', outboxDir: '/tmp/two', budgetMs: 0, origin: 'http://a.test', apiUrl: 'http://b.test', workspace: 'zeta', tenant: 'beta',
    }));
  });

  it('takes the operands after -- as positionals', () => {
    expect(parse('--json', 'hook', '--', 'claude-code', '--weird-event')).toEqual(invocation({ json: true, event: '--weird-event' }));
    expect(parse('hook', 'claude-code', '-', '--budget-ms', '600')).toEqual(invocation({ event: '-', budgetMs: 600 }));
  });

  it('takes a global value that looks like a flag verbatim, as Commander does', () => {
    expect(parse('--workspace', '--json', 'hook', 'codex', 'Stop')).toEqual(invocation({ harness: 'codex', event: 'Stop', workspace: '--json' }));
  });

  it.each([['-h'], ['--help'], ['-V'], ['--version']])('takes %s as the value of a global flag, not as help or version', (value) => {
    expect(parse('--workspace', value, 'hook', 'claude-code', 'Stop')).toEqual(invocation({ event: 'Stop', workspace: value }));
    expect(parse('hook', 'claude-code', 'Stop', '--origin', value)).toEqual(invocation({ event: 'Stop', origin: value }));
    expect(parse(`--tenant=${value}`, 'hook', 'claude-code', 'Stop')).toEqual(invocation({ event: 'Stop', tenant: value }));
  });

  it.each([
    ['0', 0], ['600', 600], ['1000', 1000], [' 600 ', 600], ['', 0],
    ['abc', HOOK_DEFAULT_BUDGET_MS], ['-1', HOOK_DEFAULT_BUDGET_MS], ['2000', HOOK_DEFAULT_BUDGET_MS], ['1.5', HOOK_DEFAULT_BUDGET_MS], ['Infinity', HOOK_DEFAULT_BUDGET_MS],
  ])('reads --budget-ms %j as %d', (raw, budgetMs) => {
    expect(parse('hook', 'claude-code', 'SessionStart', '--budget-ms', raw)?.budgetMs).toBe(budgetMs);
    expect(parse('hook', 'claude-code', 'SessionStart', `--budget-ms=${raw}`)?.budgetMs).toBe(budgetMs);
  });

  it('drops both hook options when one of them is invalid, as the option schema does', () => {
    expect(parse('hook', 'codex', 'Stop', '--outbox-dir', '/tmp/o', '--budget-ms', '2000')).toEqual(invocation({ harness: 'codex', event: 'Stop' }));
    expect(parse('hook', 'codex', 'Stop', '--outbox-dir=', '--budget-ms', '600')).toEqual(invocation({ harness: 'codex', event: 'Stop' }));
  });

  it.each([
    [['--help', 'hook', 'codex', 'Stop']], [['hook', 'codex', 'Stop', '-h']], [['hook', 'codex', 'Stop', '--help']],
    [['-V', 'hook', 'codex', 'Stop']], [['hook', 'codex', 'Stop', '--version']],
  ])('leaves help and version to Commander: %j', (args) => {
    expect(parse(...args)).toBeNull();
  });

  it.each([
    [[]], [['task', 'list']], [['--json', 'task', 'get', 'INB-1']], [['help', 'hook']], [['worklog', 'hook', 'codex', 'Stop']],
  ])('leaves every other command to Commander: %j', (args) => {
    expect(parse(...args)).toBeNull();
  });

  it.each([
    [['hook']], [['hook', 'codex']], [['hook', 'codex', 'Stop', 'extra']], [['hook', 'codex', 'Stop', '--', 'extra']],
  ])('leaves missing or extra positionals to Commander: %j', (args) => {
    expect(parse(...args)).toBeNull();
  });

  it.each([
    [['hook', 'codex', 'Stop', '--unknown']], [['hook', 'codex', 'Stop', '-x']], [['hook', 'codex', 'Stop', '--json=true']],
    [['--outbox-dir', '/tmp/o', 'hook', 'codex', 'Stop']], [['--budget-ms=600', 'hook', 'codex', 'Stop']],
    [['hook', 'codex', 'Stop', '--dry-run']], [['--dry-run', 'hook', 'codex', 'Stop']],
  ])('leaves unknown, misplaced and refused flags to Commander: %j', (args) => {
    expect(parse(...args)).toBeNull();
  });

  it.each([
    [['hook', 'codex', 'Stop', '--outbox-dir']], [['hook', 'codex', 'Stop', '--budget-ms']], [['hook', 'codex', 'Stop', '--origin']],
    [['hook', 'codex', 'Stop', '--workspace']], [['hook', 'codex', 'Stop', '--session']],
    [['hook', 'codex', 'Stop', '--outbox-dir', '--json']], [['hook', 'codex', 'Stop', '--budget-ms', '--workspace=acme']],
  ])('leaves a missing flag value to Commander: %j', (args) => {
    expect(parse(...args)).toBeNull();
  });
});

describe('hookHardBudgetMs', () => {
  it.each([
    [1000, 0, 1000], [1000, 250, 1000], [1000, 250.2, 999], [1000, 900, 350], [600, 100, 600], [600, 650, 600], [600, 650.5, 599],
    [1000, 1249, 1], [1000, 1249.5, 0], [1000, 1250, 0], [1000, 5000, 0], [0, 0, 0],
  ])('arms a %d ms budget in a %d ms old process for %d ms', (budgetMs, processAgeMs, hardBudgetMs) => {
    expect(hookHardBudgetMs(budgetMs, processAgeMs)).toBe(hardBudgetMs);
  });

  it('never lets the deadline pass the hard limit, whatever the budget and the process age', () => {
    for (const budgetMs of [0, 1, 600, HOOK_DEFAULT_BUDGET_MS]) {
      for (let processAgeMs = 0; processAgeMs <= 2 * HOOK_HARD_LIMIT_MS; processAgeMs += 12.5) {
        const hardBudgetMs = hookHardBudgetMs(budgetMs, processAgeMs);
        expect(hardBudgetMs).toBeGreaterThanOrEqual(0);
        expect(hardBudgetMs).toBeLessThanOrEqual(budgetMs);
        if (hardBudgetMs > 0) expect(processAgeMs + hardBudgetMs).toBeLessThanOrEqual(HOOK_HARD_LIMIT_MS);
      }
    }
  });
});

describe('trySuperviseHook', () => {
  it('declines a non-hook command and any call inside the hook worker', () => {
    expect(trySuperviseHook(['node', 'taskoid', 'task', 'list'])).toBe(false);
    vi.stubEnv(HOOK_INNER_ENV, '1');
    try {
      expect(trySuperviseHook(['node', 'taskoid', 'hook', 'codex', 'Stop'])).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

const slowSink = (highWaterMark: number) => {
  const received: Buffer[] = [];
  const sink = new Writable({
    highWaterMark,
    write(chunk: Buffer, _encoding, callback) {
      received.push(chunk);
      setImmediate(callback);
    },
  });
  const finished = new Promise<void>((resolve) => { sink.once('finish', () => { resolve(); }); });
  return { sink, finished, bytes: () => Buffer.concat(received).length };
};

const counted = (source: PassThrough) => {
  const counts = { pause: 0, resume: 0 };
  source.on('pause', () => { counts.pause += 1; });
  source.on('resume', () => { counts.resume += 1; });
  return counts;
};

describe('forwardStdin', () => {
  it('forwards a small payload whole and ends the target', async () => {
    const source = new PassThrough();
    const { sink, finished, bytes } = slowSink(1024);
    forwardStdin(source, sink, 10_000);
    source.end(Buffer.alloc(300, 1));
    await finished;
    expect(bytes()).toBe(300);
  });

  it('pauses the source while the target is full and resumes it on drain', async () => {
    const source = new PassThrough();
    const counts = counted(source);
    const { sink, finished, bytes } = slowSink(256);
    forwardStdin(source, sink, 1_000_000);
    let peak = 0;
    source.on('data', () => { peak = Math.max(peak, sink.writableLength); });
    for (let index = 0; index < 64; index += 1) source.write(Buffer.alloc(128, index));
    source.end();
    await finished;
    expect(bytes()).toBe(64 * 128);
    expect(counts.pause).toBeGreaterThan(1);
    expect(counts.resume).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(256 + 128);
  });

  it('stops reading and ends the target one byte past the cap', async () => {
    const source = new PassThrough();
    const { sink, finished, bytes } = slowSink(1 << 20);
    forwardStdin(source, sink, 1001);
    for (let index = 0; index < 10; index += 1) source.write(Buffer.alloc(300, index));
    await finished;
    expect(bytes()).toBe(1001);
    expect(source.isPaused()).toBe(true);
    expect(source.listenerCount('data')).toBe(0);
  });

  it('ends the target when the source fails', async () => {
    const source = new PassThrough();
    const { sink, finished, bytes } = slowSink(1024);
    forwardStdin(source, sink, 10_000);
    source.write(Buffer.alloc(10, 1));
    source.destroy(new Error('stdin broke'));
    await finished;
    expect(bytes()).toBe(10);
  });
});
