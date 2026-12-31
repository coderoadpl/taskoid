import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { appError, err, type AppError, type Result } from '@taskoid/domain';
import type { z } from 'zod';
import { assertRealDirectory, osCode, readRegularFile, UnsafeFileError } from './safe-file.js';

export const importDigest = (value: string): string => createHash('sha256').update(value).digest('hex');

export interface ImportReceipts<T> {
  read: () => T;
  save: (data: T) => void;
  exclusive: <R>(run: () => Promise<Result<R, AppError>>) => Promise<Result<R, AppError>>;
}

export const importReceiptFile = (namespace: string, origin: string, tenant: string | null, home = homedir()): string =>
  join(home, '.config', 'taskoid', namespace, `${importDigest(JSON.stringify([origin, tenant]))}.json`);

export const fileImportReceipts = <T>(
  path: string,
  schema: z.ZodType<T>,
  empty: () => T,
  label: string,
): ImportReceipts<T> => ({
  read: () => {
    try {
      assertRealDirectory(dirname(path));
      return schema.parse(JSON.parse(readRegularFile(path)));
    } catch (error) {
      if (osCode(error) === 'ENOENT') return empty();
      if (error instanceof UnsafeFileError) throw error;
      throw new Error(`Cannot read the ${label}; no receipt data was replaced`);
    }
  },
  save: (data) => {
    assertRealDirectory(dirname(path));
    const temp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(schema.parse(data)), { flag: 'wx', mode: 0o600, flush: true });
    try { renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
  },
  exclusive: async (run) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    assertRealDirectory(dirname(path));
    const lock = `${path}.lock`;
    let fd: number;
    try { fd = openSync(lock, 'wx', 0o600); } catch (error) {
      if (osCode(error) === 'EEXIST') {
        return err(appError('idempotency_in_progress', `Import receipts are locked at ${lock}. Remove a stale lock only after confirming that no importer is running.`));
      }
      throw error;
    }
    try {
      return await run();
    } finally {
      closeSync(fd);
      rmSync(lock, { force: true });
    }
  },
});
