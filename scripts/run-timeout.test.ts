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
