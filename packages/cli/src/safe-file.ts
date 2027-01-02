import { randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';

export class UnsafeFileError extends Error {}

export class FilePublicationError extends Error {
  constructor(readonly publication: 'unpublished' | 'visible-uncertain' | 'unknown') {
    super(publication === 'unpublished'
      ? 'The local file was not published'
      : 'Local file durability is unconfirmed; check stored state before repeating the operation');
  }
}

const writeAllSync = (fd: number, bytes: Buffer): void => {
  for (let offset = 0; offset < bytes.length;) {
    const count = writeSync(fd, bytes, offset, bytes.length - offset, null);
    if (!Number.isInteger(count) || count <= 0 || count > bytes.length - offset) throw new Error('Incomplete file write');
    offset += count;
  }
};

const syncDirectory = (directory: string): void => {
  const fd = openSync(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
};

export const syncDirectoryChain = (directory: string): void => {
  for (let path = realpathSync(resolve(directory));;) {
    syncDirectory(path);
    const parent = dirname(path);
    if (parent === path) return;
    path = parent;
  }
};

export const replacePrivateFile = (path: string, bytes: Buffer): void => {
  const directory = dirname(path);
  const temp = join(directory, `.${String(process.pid)}.${randomUUID()}.tmp`);
  let owned = false;
  let publication: FilePublicationError['publication'] = 'unpublished';
  try {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    assertRealDirectory(directory);
    const fd = openSync(temp, 'wx', 0o600);
    owned = true;
    try { writeAllSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
    publication = 'unknown';
    renameSync(temp, path);
    owned = false;
    publication = 'visible-uncertain';
    syncDirectoryChain(directory);
  } catch {
    throw new FilePublicationError(publication);
  } finally {
    if (owned) {
      try { rmSync(temp, { force: true }); } catch { /* Publication state remains authoritative when cleanup fails. */ }
    }
  }
};

export const osCode = (error: unknown): string | undefined => z.object({ code: z.string() }).safeParse(error).data?.code;

export const readRegularFile = (path: string): string => {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (osCode(error) === 'ELOOP') throw new UnsafeFileError(`${path} is a symbolic link`);
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new UnsafeFileError(`${path} is not a regular file`);
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
};

export const assertRealDirectory = (path: string): void => {
  let stats;
  try { stats = lstatSync(path); } catch (error) {
    if (osCode(error) === 'ENOENT') return;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new UnsafeFileError(`${path} is not a real directory`);
};
