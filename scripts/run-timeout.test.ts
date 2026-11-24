import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { run } from './smoke-cli.js';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'run-timeout-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('run with a timeout', { timeout: 20_000 }, () => {
  it('stops a descendant that holds the output pipes, not only the shell', async () => {
    const started = Date.now();
    const result = await run('sh', ['-c', 'sleep 60 & echo "$!"; wait'], {}, dir, 300, 2_000);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.code).toBe(124);
    expect(result.stderr).toContain('did not exit within 300 ms');
    const descendant = Number(result.stdout.trim());
    expect(descendant).toBeGreaterThan(0);
    await vi.waitFor(() => {
      expect(alive(descendant)).toBe(false);
    }, { timeout: 3_000, interval: 50 });
  });

  it('lets the shell run its EXIT trap, so a decrypted temp file does not outlive the timeout', async () => {
    const plaintext = join(dir, 'restore.dump');
    const script = 'trap \'rm -f -- "$1"\' EXIT; trap \'exit 1\' TERM; : >"$1"; sleep 60';
    const result = await run('sh', ['-c', script, 'sh', plaintext], {}, dir, 500, 3_000);
    expect(result.code).toBe(124);
    expect(existsSync(plaintext)).toBe(false);
  });

  it('kills a group that ignores SIGTERM after the grace period and still resolves', async () => {
    const started = Date.now();
    const result = await run('sh', ['-c', 'trap "" TERM; sleep 60 & echo "$!"; wait; wait'], {}, dir, 200, 500);
    expect(result.code).toBe(124);
    expect(Date.now() - started).toBeLessThan(5_000);
    const descendant = Number(result.stdout.trim());
    await vi.waitFor(() => {
      expect(alive(descendant)).toBe(false);
    }, { timeout: 3_000, interval: 50 });
  });

  it('returns the exit code of a command that finishes in time', async () => {
    const result = await run('sh', ['-c', 'echo done; exit 3'], {}, dir, 5_000);
    expect(result).toEqual({ code: 3, stdout: 'done\n', stderr: '' });
  });
});

describe('run when the supervisor is interrupted', { timeout: 20_000 }, () => {
  type RunFn = typeof run;
  let fresh: RunFn;
  let selfSignals: NodeJS.Signals[];
  let baselineListeners: number;

  beforeEach(async () => {
    vi.resetModules();
    fresh = (await import('./smoke-cli.js')).run;
    selfSignals = [];
    baselineListeners = process.listenerCount('SIGINT');
    const realKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === process.pid && typeof signal === 'string') {
        selfSignals.push(signal);
        return true;
      }
      return realKill(pid, signal);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const startedStep = async (script: string, plaintext: string, killGraceMs: number): Promise<{ result: Promise<Awaited<ReturnType<RunFn>>>; elapsed: () => number }> => {
    const started = Date.now();
    const result = fresh('sh', ['-c', script, 'sh', plaintext], {}, dir, 60_000, killGraceMs);
    await vi.waitFor(() => {
      expect(existsSync(plaintext)).toBe(true);
    }, { timeout: 3_000, interval: 20 });
    return { result, elapsed: () => Date.now() - started };
  };

  it('forwards Ctrl-C to a detached step that resists SIGTERM, so its INT trap still removes the plaintext', async () => {
    const plaintext = join(dir, 'restore.dump');
    const script = 'trap \'rm -f -- "$1"; exit 130\' INT; trap "" TERM; : >"$1"; sleep 60 & wait';
    const step = await startedStep(script, plaintext, 1_000);
    process.emit('SIGINT', 'SIGINT');
    const result = await step.result;
    expect(result.code).toBe(130);
    expect(result.stderr).toContain('was interrupted by SIGINT');
    expect(existsSync(plaintext)).toBe(false);
    expect(selfSignals).toEqual([]);
    expect(process.listenerCount('SIGINT')).toBe(baselineListeners);
  });

  it('keeps the kill deadline for a step that ignores the forwarded signal, and starts no further bounded step', async () => {
    const plaintext = join(dir, 'restore.dump');
    const script = 'trap "" INT TERM; : >"$1"; sleep 60 & echo "$!"; wait; wait';
    const step = await startedStep(script, plaintext, 500);
    process.emit('SIGINT', 'SIGINT');
    const result = await step.result;
    expect(result.code).toBe(130);
    expect(step.elapsed()).toBeLessThan(5_000);
    const descendant = Number(result.stdout.trim());
    await vi.waitFor(() => {
      expect(alive(descendant)).toBe(false);
    }, { timeout: 3_000, interval: 50 });
    const next = await fresh('sh', ['-c', ': >"$1"', 'sh', join(dir, 'next')], {}, dir, 5_000);
    expect(next.code).toBe(130);
    expect(next.stderr).toContain('was not started');
    expect(existsSync(join(dir, 'next'))).toBe(false);
  });

  it('kills every bounded group at once and re-raises on a second signal', async () => {
    const plaintext = join(dir, 'restore.dump');
    const script = 'trap "" INT TERM; : >"$1"; sleep 60 & echo "$!"; wait; wait';
    const step = await startedStep(script, plaintext, 60_000);
    process.emit('SIGINT', 'SIGINT');
    process.emit('SIGINT', 'SIGINT');
    const result = await step.result;
    expect(step.elapsed()).toBeLessThan(5_000);
    expect(selfSignals).toEqual(['SIGINT']);
    const descendant = Number(result.stdout.trim());
    await vi.waitFor(() => {
      expect(alive(descendant)).toBe(false);
    }, { timeout: 3_000, interval: 50 });
  });
});
