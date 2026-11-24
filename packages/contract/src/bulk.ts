import { z } from 'zod';
import { problemSchema } from './envelope.js';
import { emptyProjectInputSchema } from './project-input.js';
import { ifMatchSchema, taskCreateInputSchema, taskIntentInputSchema, taskUpdateInputSchema, taskWireSchema } from './task.js';
import { dryRunSchema } from './write.js';

export const TASK_BULK_MAX_OPS = 50;
export const TASK_BULK_OPS = ['create', 'update', 'complete', 'cancel', 'reopen', 'delete', 'restore'] as const;
export type TaskBulkOpName = (typeof TASK_BULK_OPS)[number];

const clientItemIdSchema = z.string().min(1).max(100);
const taskTargetSchema = z.string().min(1).max(64);
const targeted = <T extends z.ZodType, O extends TaskBulkOpName>(op: O, input: T) => z.object({
  clientItemId: clientItemIdSchema, op: z.literal(op), id: taskTargetSchema, ifMatch: ifMatchSchema.optional(), input,
}).strict();

export const taskBulkOpSchema = z.discriminatedUnion('op', [
  z.object({ clientItemId: clientItemIdSchema, op: z.literal('create'), input: taskCreateInputSchema }).strict(),
  targeted('update', taskUpdateInputSchema),
  targeted('complete', taskIntentInputSchema.default({})),
  targeted('cancel', taskIntentInputSchema.default({})),
  targeted('reopen', taskIntentInputSchema.default({})),
  targeted('delete', emptyProjectInputSchema.default({})),
  targeted('restore', emptyProjectInputSchema.default({})),
]);
export type TaskBulkOp = z.input<typeof taskBulkOpSchema>;

export const taskBulkModeSchema = z.enum(['atomic', 'partial']);
export const taskBulkInputSchema = z.object({
  mode: taskBulkModeSchema.default('atomic'),
  ops: z.array(taskBulkOpSchema).min(1).max(TASK_BULK_MAX_OPS),
}).strict();
export type TaskBulkInput = z.input<typeof taskBulkInputSchema>;

export const taskBulkEnvelopeSchema = z.object({
  mode: taskBulkModeSchema.default('atomic'),
  ops: z.array(z.object({ clientItemId: clientItemIdSchema, op: z.enum(TASK_BULK_OPS) }).loose()).min(1).max(TASK_BULK_MAX_OPS)
    .refine((ops) => new Set(ops.map((op) => op.clientItemId)).size === ops.length, 'clientItemId values must be unique'),
}).strict();
export type TaskBulkRequest = z.input<typeof taskBulkEnvelopeSchema>;

export const taskBulkResultSchema = z.discriminatedUnion('ok', [
  z.object({ clientItemId: clientItemIdSchema, op: z.enum(TASK_BULK_OPS), ok: z.literal(true), task: taskWireSchema }),
  z.object({ clientItemId: clientItemIdSchema, op: z.enum(TASK_BULK_OPS), ok: z.literal(false), problem: problemSchema }),
]);
export const taskBulkOutputSchema = z.object({ mode: taskBulkModeSchema, results: z.array(taskBulkResultSchema) });
export type TaskBulkOutput = z.infer<typeof taskBulkOutputSchema>;
export const taskBulkWriteOutputSchema = z.union([taskBulkOutputSchema, dryRunSchema(taskBulkOutputSchema)]);
