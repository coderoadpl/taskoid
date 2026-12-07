import { z } from 'zod';
import { catalogLengthSchema, catalogTextSchema } from './catalog-validation.js';
import { statusCategorySchema } from './status.js';
import { rankSchema } from './rank.js';
import { timezoneSchema } from './workspace.js';

const notYearZero = (value: string) => !value.startsWith('0000');
const YEAR_RANGE = 'Year must be between 0001 and 9999';
const dateFields = { kind: z.literal('date'), date: z.iso.date() };
const instantFields = { kind: z.literal('instant'), at: z.iso.datetime(), tz: timezoneSchema };
export const dateSpecSchema = z.discriminatedUnion('kind', [
  z.object({ ...dateFields, date: dateFields.date.refine(notYearZero, YEAR_RANGE) }).strict(), z.object({ ...instantFields, at: instantFields.at.refine(notYearZero, YEAR_RANGE) }).strict(),
]);
const dateSpecOutputSchema = z.discriminatedUnion('kind', [z.object(dateFields), z.object(instantFields)]);
const externalRefSchema = z.object({ source: catalogTextSchema.min(1).max(100), id: catalogTextSchema.min(1).max(500), url: catalogTextSchema.pipe(z.url()).optional() }).strict();
export const TASK_TITLE_MAX = 500;
export const TASK_ESTIMATE_MAX = 1_000_000;
export const newTaskSchema = z.object({
  title: catalogTextSchema.trim().min(1).max(TASK_TITLE_MAX),
  description: catalogTextSchema.refine((s) => new TextEncoder().encode(s).length <= 32768, 'Description exceeds 32 KiB').default(''),
  parentId: z.uuid().nullable().default(null), epicId: z.uuid().nullable().default(null),
  projectId: z.uuid().optional(), statusId: z.uuid().optional(), sectionId: z.uuid().nullable().default(null),
  priority: z.number().int().min(1).max(4).default(4), labelIds: z.array(z.uuid()).max(100).refine((ids) => new Set(ids).size === ids.length, 'Duplicate labels').default([]),
  due: dateSpecSchema.nullable().default(null), deadline: dateSpecSchema.nullable().default(null), start: dateSpecSchema.nullable().default(null),
  durationMinutes: z.number().int().min(1).max(100000).nullable().default(null), estimate: z.number().nonnegative().max(TASK_ESTIMATE_MAX).nullable().default(null),
  blocked: z.boolean().default(false), blockedReason: catalogLengthSchema(280).nullable().default(null), assigneeActorId: z.uuid().nullable().default(null),
  externalRefs: z.array(externalRefSchema).max(100).refine((refs) => new Set(refs.map((r) => JSON.stringify([r.source, r.id]))).size === refs.length, 'Duplicate external refs').default([]),
  allowTerminal: z.boolean().default(false),
  completedAt: z.iso.datetime({ offset: true }).refine(notYearZero, YEAR_RANGE).optional(),
}).strict();
export const taskSchema = newTaskSchema.omit({ allowTerminal: true }).extend({
  due: dateSpecOutputSchema.nullable().default(null), deadline: dateSpecOutputSchema.nullable().default(null), start: dateSpecOutputSchema.nullable().default(null),
  externalRefs: z.array(externalRefSchema.strip()).max(100).refine((refs) => new Set(refs.map((r) => JSON.stringify([r.source, r.id]))).size === refs.length, 'Duplicate external refs').default([]),
  id: z.uuid(), tenantId: z.string(), workspaceId: z.uuid(), ref: z.string().regex(/^[A-Z]{2,6}-[1-9][0-9]*$/),
  projectId: z.uuid(), statusId: z.uuid(), statusCategory: statusCategorySchema, rank: rankSchema,
  createdBy: z.string(), createdByActorId: z.uuid(), updatedByActorId: z.uuid(),
  createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(), deletedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(), cancelledAt: z.iso.datetime().nullable(), version: z.number().int().positive(),
  deletionId: z.uuid().nullable().default(null), epicLinkSeq: z.string().regex(/^[1-9][0-9]*$/).nullable().default(null),
}).strip();
export type Task = z.infer<typeof taskSchema>;
export type NewTask = z.input<typeof newTaskSchema>;
