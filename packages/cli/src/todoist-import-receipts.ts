import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { workspaceWireSchema } from '@taskoid/contract';
import { appError, err, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';
import { assertRealDirectory, readRegularFile, UnsafeFileError } from './safe-file.js';

export const importDigest = (value: string) => createHash('sha256').update(value).digest('hex');

const importKey = z.string().startsWith('todoist:v1:');
const pendingBatch = z.strictObject({ proposals: z.array(importKey), supersedes: z.array(importKey).optional() });
type PendingBatch = z.output<typeof pendingBatch>;
const receiptSchema = z.strictObject({
  workspaceId: workspaceWireSchema.shape.id.nullable(),
  markers: z.record(importKey, z.string().min(1)),
  pending: z.record(importKey, z.iso.datetime()).default({}),
  pendingBatches: z.record(importKey, z.union([
    z.array(importKey).transform((proposals): PendingBatch => ({ proposals })),
    pendingBatch,
  ])).default({}),
  fields: z.record(importKey, z.record(z.string(), z.string())).default({}),
  updates: z.record(importKey, z.strictObject({
    revision: z.number().int().positive(), digest: z.string().min(1), pending: z.boolean(), fields: z.array(z.string()).optional(), reopenStatusId: z.string().min(1).optional(),
  })).default({}),
  completed: z.record(importKey, z.iso.datetime()).default({}),
  commentTasks: z.record(importKey, importKey).default({}),
});
export type TodoistReceiptData = z.output<typeof receiptSchema>;
export const emptyTodoistReceipts = (): TodoistReceiptData => ({ workspaceId: null, markers: {}, pending: {}, pendingBatches: {}, fields: {}, updates: {}, completed: {}, commentTasks: {} });

export interface TodoistImportReceipts {
  read: () => TodoistReceiptData;
  save: (data: TodoistReceiptData) => void;
  exclusive: <T>(run: () => Promise<Result<T, AppError>>) => Promise<Result<T, AppError>>;
}

const osError = (error: unknown) => z.object({ code: z.string() }).safeParse(error).data?.code;

export const todoistReceiptFile = (origin: string, tenant: string | null, home = homedir()) =>
  join(home, '.config', 'taskoid', 'todoist-import', `${importDigest(JSON.stringify([origin, tenant]))}.json`);

export const fileTodoistImportReceipts = (path: string): TodoistImportReceipts => ({
  read: () => {
    try {
      assertRealDirectory(dirname(path));
      return receiptSchema.parse(JSON.parse(readRegularFile(path)));
    } catch (error) {
      if (osError(error) === 'ENOENT') return emptyTodoistReceipts();
      if (error instanceof UnsafeFileError) throw error;
      throw new Error('Cannot read the Todoist import receipts; no receipt data was replaced');
    }
  },
  save: (data) => {
    assertRealDirectory(dirname(path));
    const temp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(receiptSchema.parse(data)), { flag: 'wx', mode: 0o600, flush: true });
    try { renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
  },
  exclusive: async (run) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    assertRealDirectory(dirname(path));
    const lock = `${path}.lock`;
    let fd: number;
    try { fd = openSync(lock, 'wx', 0o600); } catch (error) {
      if (osError(error) === 'EEXIST') return err(appError('idempotency_in_progress', `Import receipts are locked at ${lock}. Remove a stale lock only after confirming that no importer is running.`));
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
