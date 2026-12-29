import { homedir } from 'node:os';
import { workspaceWireSchema } from '@taskoid/contract';
import { z } from 'zod';
import { fileImportReceipts, importDigest, importReceiptFile, type ImportReceipts } from './import-receipts.js';

export { importDigest };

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

export type TodoistImportReceipts = ImportReceipts<TodoistReceiptData>;

export const todoistReceiptFile = (origin: string, tenant: string | null, home = homedir()): string =>
  importReceiptFile('todoist-import', origin, tenant, home);

export const fileTodoistImportReceipts = (path: string): TodoistImportReceipts =>
  fileImportReceipts(path, receiptSchema, emptyTodoistReceipts, 'Todoist import receipts');
