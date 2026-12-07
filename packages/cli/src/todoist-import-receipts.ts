import { createHash, randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { workspaceWireSchema } from '@taskoid/contract';
import { appError, err, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

export const importDigest = (value: string) => createHash('sha256').update(value).digest('hex');

const receiptSchema = z.strictObject({
  workspaceId: workspaceWireSchema.shape.id.nullable(),
  markers: z.record(z.string().startsWith('todoist:v1:'), z.string().min(1)),
});
type ReceiptData = z.output<typeof receiptSchema>;

export interface TodoistImportReceipts {
  read: () => ReceiptData;
  save: (data: ReceiptData) => void;
  exclusive: <T>(run: () => Promise<Result<T, AppError>>) => Promise<Result<T, AppError>>;
}

const osError = (error: unknown) => z.object({ code: z.string() }).safeParse(error).data?.code;

export const todoistReceiptFile = (origin: string, tenant: string | null, home = homedir()) =>
  join(home, '.config', 'taskoid', 'todoist-import', `${importDigest(JSON.stringify([origin, tenant]))}.json`);

export const fileTodoistImportReceipts = (path: string): TodoistImportReceipts => ({
  read: () => {
    try {
      return receiptSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch (error) {
      if (osError(error) === 'ENOENT') return { workspaceId: null, markers: {} };
      throw new Error('Cannot read the Todoist import receipts; no receipt data was replaced');
    }
  },
  save: (data) => {
    const temp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(receiptSchema.parse(data)), { flag: 'wx', mode: 0o600, flush: true });
    try { renameSync(temp, path); } finally { rmSync(temp, { force: true }); }
  },
  exclusive: async (run) => {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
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
