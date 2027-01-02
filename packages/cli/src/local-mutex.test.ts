import { chmodSync, linkSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { tryLocalMutex, withFileLock } from './local-mutex.js';

let root: string;
let file: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'taskoid-mutex #?%-'));
  file = join(root, 'state.sqlite');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('local mutex', () => {
  it('names the required Node version on an unsupported runtime', () => {
    const saved = process.versions.node;
    Object.defineProperty(process.versions, 'node', { value: '24.14.0' });
    try {
      expect(() => tryLocalMutex(file)).toThrow('Node 24.15');
    } finally { Object.defineProperty(process.versions, 'node', { value: saved }); }
  });

  it('uses the intended private inode even with URI metacharacters, and release is idempotent', () => {
    const first = tryLocalMutex(file);
    expect(first).not.toBeNull();
    const { ino, mode } = statSync(file);
    expect(mode & 0o777).toBe(0o600);
    expect(tryLocalMutex(file)).toBeNull();
    first?.();
    const second = tryLocalMutex(file);
    expect(second).not.toBeNull();
    first?.();
    expect(tryLocalMutex(file)).toBeNull();
    second?.();
    expect(statSync(file).ino).toBe(ino);
  });

  it.each(['symlink', 'hardlink', 'read-only', 'shared', 'corrupt'])('refuses a %s sidecar rather than falling back', (kind) => {
    const target = join(root, 'target');
    writeFileSync(target, '', { mode: 0o600 });
    if (kind === 'symlink') symlinkSync(target, file);
    else if (kind === 'hardlink') linkSync(target, file);
    else {
      writeFileSync(file, kind === 'corrupt' ? 'not a database' : '', { mode: 0o600 });
      if (kind === 'read-only') chmodSync(file, 0o400);
      if (kind === 'shared') chmodSync(root, 0o755);
    }
    expect(() => tryLocalMutex(file)).toThrow('private local SQLite lock');
  });

  it('never enters after cancellation or an invalid wait', async () => {
    const run = vi.fn(() => Promise.resolve());
    await expect(withFileLock(file, run, { signal: AbortSignal.abort() })).rejects.toThrow();
    await expect(withFileLock(file, run, { pollMs: 0 })).rejects.toThrow(RangeError);
    await expect(withFileLock(file, run, { timeoutMs: Infinity })).rejects.toThrow(RangeError);
    expect(run).not.toHaveBeenCalled();
  });
});
