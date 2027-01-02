import { closeSync, lstatSync, mkdirSync, openSync, realpathSync, statfsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { z } from 'zod';

import { osCode } from './safe-file.js';

const active = new Map<string, DatabaseSync>();
const busy = z.object({ code: z.literal('ERR_SQLITE_ERROR'), errcode: z.number().int() });
const location = z.object({ name: z.literal('main'), file: z.string() });
const backendError = () => new Error('taskoid: cannot acquire a private local SQLite lock; check the state directory and use Node 24.15.0 or a newer 24.x runtime');

// A close of *any* raw descriptor to a POSIX-locked inode could drop this process's locks.
const prepare = (path: string): string => {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) throw backendError();
  if (process.platform !== 'linux' && process.platform !== 'darwin') throw backendError();
  const type = statfsSync(dir).type >>> 0;
  if ([0x6969, 0xff534d42, 0xfe534d42, 0x9fa0].includes(type)) throw backendError();
  const key = join(realpathSync(dir), basename(path));
  if (lstatSync(key, { throwIfNoEntry: false }) === undefined) {
    try {
      closeSync(openSync(key, 'wx', 0o600));
    } catch (error) {
      if (osCode(error) !== 'EEXIST') throw error;
    }
  }
  const file = lstatSync(key);
  if (!file.isFile() || file.nlink !== 1 || file.uid !== info.uid || (file.mode & 0o777) !== 0o600) throw backendError();
  return key;
};

export const tryLocalMutex = (path: string): (() => void) | null => {
  let db: DatabaseSync | undefined;
  let key: string;
  try {
    key = prepare(path);
    if (active.has(key)) return null;
    const [major, minor] = process.versions.node.split('.').map(Number);
    if (major !== 24 || (minor ?? 0) < 15) throw backendError();
    const sqlite = process.getBuiltinModule('node:sqlite');
    if (sqlite === undefined) throw backendError();
    const uri = pathToFileURL(key);
    uri.searchParams.set('mode', 'rw');
    uri.searchParams.set('vfs', 'unix-excl');
    db = new sqlite.DatabaseSync(uri.href, { timeout: 0 });
    if (location.parse(db.prepare('PRAGMA database_list').get()).file !== key) throw backendError();
    // The probe is never committed. Keep its pages off disk, not the database lock.
    db.exec('PRAGMA journal_mode=MEMORY; PRAGMA temp_store=MEMORY; PRAGMA cache_spill=OFF');
    // BEGIN alone may downgrade to a read transaction on read-only storage.
    db.exec('BEGIN IMMEDIATE; CREATE TABLE main.taskoid_mutex_probe (n INTEGER)');
    if (!db.isTransaction) throw backendError();
  } catch (error) {
    db?.close();
    const parsed = busy.safeParse(error);
    if (parsed.success && (parsed.data.errcode & 255) === 5) return null;
    throw backendError();
  }
  const holder = db;
  active.set(key, holder);
  return () => {
    if (active.get(key) !== holder) return;
    try {
      try {
        holder.exec('ROLLBACK');
      } finally {
        holder.close();
        active.delete(key);
      }
    } catch {
      process.stderr.write('taskoid: local lock release could not be confirmed; restart this process\n');
    }
  };
};

const tryConfigLock = (legacy: string): (() => void) | null => {
  try {
    if (lstatSync(legacy, { throwIfNoEntry: false }) !== undefined) return null;
    return tryLocalMutex(join(dirname(legacy), 'locks', `${basename(legacy)}.sqlite`));
  } catch {
    throw backendError();
  }
};

export const tryWithFileLockSync = (path: string, work: () => void): boolean => {
  const release = tryConfigLock(path);
  if (release === null) return false;
  try {
    work();
    return true;
  } finally {
    release();
  }
};

interface FileLockOptions {
  timeoutMs?: number;
  pollMs?: number;
  signal?: AbortSignal | undefined;
}

export class FileLockTimeoutError extends Error {
  constructor() {
    super('Timed out waiting for another taskoid process; the config file was not changed. Retry after other commands finish, and stop old CLI and MCP versions before upgrading.');
  }
}

export const withFileLock = async <T>(path: string, work: () => Promise<T>, options: FileLockOptions = {}): Promise<T> => {
  const { timeoutMs = 15_000, pollMs = 50, signal } = options;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(pollMs) || pollMs <= 0) throw new RangeError('Invalid lock wait');
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    signal?.throwIfAborted();
    const release = tryConfigLock(path);
    if (release !== null) {
      try {
        signal?.throwIfAborted();
        if (timeoutMs > 0 && performance.now() >= deadline) throw new FileLockTimeoutError();
        return await work();
      } finally {
        release();
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new FileLockTimeoutError();
    await sleep(Math.min(pollMs, remaining), undefined, { signal });
    if (performance.now() >= deadline) throw new FileLockTimeoutError();
  }
};
