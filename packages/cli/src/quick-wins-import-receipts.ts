import { homedir } from 'node:os';
import { labelIdSchema, projectIdSchema, taskIdSchema, workspaceWireSchema } from '@taskoid/contract';
import { QUICK_WINS_KEY_PREFIX } from '@taskoid/domain';
import { z } from 'zod';
import { fileImportReceipts, importReceiptFile, type ImportReceipts } from './import-receipts.js';

const quickWinsReceiptKey = z.string().startsWith(QUICK_WINS_KEY_PREFIX);
const quickWinsMarkerId = z.union([projectIdSchema, labelIdSchema, taskIdSchema]);

const quickWinsReceiptSchema = z.strictObject({
  workspaceId: workspaceWireSchema.shape.id.nullable(),
  markers: z.record(quickWinsReceiptKey, quickWinsMarkerId),
  attempts: z.record(quickWinsReceiptKey, z.int().positive()).optional(),
  pending: z.record(quickWinsReceiptKey, z.iso.datetime()).default({}),
});

export type QuickWinsReceiptData = z.output<typeof quickWinsReceiptSchema>;

export const emptyQuickWinsReceipts = (): QuickWinsReceiptData => ({
  workspaceId: null,
  markers: {},
  pending: {},
});

export type QuickWinsImportReceipts = ImportReceipts<QuickWinsReceiptData>;

export const quickWinsReceiptFile = (origin: string, tenant: string | null, home = homedir()): string =>
  importReceiptFile('quick-wins-import', origin, tenant, home);

export const fileQuickWinsImportReceipts = (path: string): QuickWinsImportReceipts =>
  fileImportReceipts(path, quickWinsReceiptSchema, emptyQuickWinsReceipts, 'quick wins import receipts');
