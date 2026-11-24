import { z } from 'zod';
import { catalogTextSchema } from './catalog-validation.js';
import { statusCategorySchema } from './status.js';
import { rankSchema } from './rank.js';

const timezoneSchema = z.string().refine((tz) => { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return !/^[+-]/.test(tz); } catch { return false; } }, 'Invalid IANA timezone');
export const dateSpecSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('date'), date: z.iso.date() }).strict(),
  z.object({ kind: z.literal('instant'), at: z.iso.datetime(), tz: timezoneSchema }).strict(),
]);
const externalRefSchema = z.object({ source: catalogTextSchema.min(1).max(100), id: catalogTextSchema.min(1).max(500), url: z.url().optional() }).strict();
export const newTaskSchema = z.object({
  title: catalogTextSchema.trim().min(1, 'Title must not be empty').max(500, 'Title too long'),
  description: catalogTextSchema.refine((s) => new TextEncoder().encode(s).length <= 32768, 'Description exceeds 32 KiB').default(''),
  projectId: z.uuid().optional(), statusId: z.uuid().optional(), sectionId: z.uuid().nullable().default(null),
  priority: z.number().int().min(1).max(4).default(4), labelIds: z.array(z.uuid()).max(100).refine((ids) => new Set(ids).size === ids.length, 'Duplicate labels').default([]),
  due: dateSpecSchema.nullable().default(null), deadline: dateSpecSchema.nullable().default(null), start: dateSpecSchema.nullable().default(null),
  durationMinutes: z.number().int().min(1).max(100000).nullable().default(null), estimate: z.number().nonnegative().nullable().default(null),
  blocked: z.boolean().default(false), blockedReason: catalogTextSchema.max(280).nullable().default(null), assigneeActorId: z.uuid().nullable().default(null),
  externalRefs: z.array(externalRefSchema).max(100).refine((refs) => new Set(refs.map((r) => JSON.stringify([r.source, r.id]))).size === refs.length, 'Duplicate external refs').default([]),
  allowTerminal: z.boolean().default(false),
}).strict();
export const taskSchema = newTaskSchema.omit({ allowTerminal: true }).extend({
  id: z.uuid(), tenantId: z.string(), workspaceId: z.uuid(), ref: z.string().regex(/^[A-Z]{2,6}-[1-9][0-9]*$/),
  projectId: z.uuid(), statusId: z.uuid(), statusCategory: statusCategorySchema, rank: rankSchema,
  createdBy: z.string(), createdByActorId: z.uuid(), updatedByActorId: z.uuid(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(), cancelledAt: z.iso.datetime().nullable(), version: z.number().int().positive(),
}).strip();
export type Task = z.infer<typeof taskSchema>;
export type NewTask = z.input<typeof newTaskSchema>;
