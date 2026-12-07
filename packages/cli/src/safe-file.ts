import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { z } from 'zod';

export class UnsafeFileError extends Error {}

const osError = (error: unknown) => z.object({ code: z.string() }).safeParse(error).data?.code;

export const readRegularFile = (path: string): string => {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (osError(error) === 'ELOOP') throw new UnsafeFileError(`${path} is a symbolic link`);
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
    if (osError(error) === 'ENOENT') return;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) throw new UnsafeFileError(`${path} is not a real directory`);
};
