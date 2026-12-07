import { z } from 'zod';
import { auditEventIdSchema } from './audit-id.js';
import { taskIdSchema } from './task.js';
import { dryRunSchema } from './write.js';

const importedAuditEventSchema = z.strictObject({
  sourceId: z.string().min(1).max(200), at: z.iso.datetime({ offset: true }), text: z.string().max(20_000),
  metadata: z.record(z.string().max(100), z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).default({}),
});
export const importedAuditInputSchema = z.strictObject({ events: z.array(importedAuditEventSchema).min(1).max(200) }).superRefine(({ events }, ctx) => {
  const seen = new Set<string>();
  for (const [i, event] of events.entries()) {
    if (seen.has(event.sourceId)) ctx.addIssue({ code: 'custom', path: ['events', i, 'sourceId'], message: 'Duplicate source id' });
    seen.add(event.sourceId);
  }
});
export const importedAuditResultSchema = z.object({
  taskId: taskIdSchema,
  recorded: z.array(z.object({ sourceId: z.string(), auditId: auditEventIdSchema })),
  skipped: z.array(z.string()),
});
export const importedAuditOutputSchema = z.union([importedAuditResultSchema, dryRunSchema(importedAuditResultSchema)]);
export type ImportedAuditInput = z.input<typeof importedAuditInputSchema>;
export type ImportedAuditResult = z.output<typeof importedAuditResultSchema>;
