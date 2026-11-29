import { z } from 'zod';
import { encodePublicId, epicFieldsSchema, epicSchema, epicStateSchema, refineEpicDates, type Epic, type EpicProgress } from '@taskoid/domain';
import { actorIdSchema, epicIdSchema } from './epic-id.js';
import { pageQueryInputSchema, pageSchema } from './pagination.js';
import { taskListItemSchema } from './task.js';
import { dryRunSchema } from './write.js';

const count = z.number().int().nonnegative();
export const epicProgressSchema = z.object({
  total: count, notStarted: count, started: count, completed: count, cancelled: count,
  percent: z.number().int().min(0).max(100).nullable(),
  points: z.object({ total: z.number().nonnegative(), completed: z.number().nonnegative(), unestimated: count }).nullable(),
});
export const epicRecordWireSchema = epicSchema.omit({ tenantId: true, deletedAt: true, deletionId: true }).extend({
  id: epicIdSchema, workspaceId: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
  ownerActorId: actorIdSchema.nullable(), createdByActorId: actorIdSchema, updatedByActorId: actorIdSchema,
});
export const epicWireSchema = epicRecordWireSchema.extend({ progress: epicProgressSchema });
export type EpicWire = z.infer<typeof epicWireSchema>;
export const epicRecordToWire = (epic: Epic) => epicRecordWireSchema.parse({ ...epic,
  id: encodePublicId('epc', epic.id), workspaceId: encodePublicId('wsp', epic.workspaceId),
  ownerActorId: epic.ownerActorId === null ? null : encodePublicId('act', epic.ownerActorId),
  createdByActorId: encodePublicId('act', epic.createdByActorId), updatedByActorId: encodePublicId('act', epic.updatedByActorId),
});
export const epicToWire = (epic: Epic, progress: EpicProgress) => epicWireSchema.parse({ ...epicRecordToWire(epic), progress });

export const epicCreateInputSchema = epicFieldsSchema.extend({
  description: epicFieldsSchema.shape.description.default(''), ownerActorId: actorIdSchema.nullable().default(null),
  startOn: epicFieldsSchema.shape.startOn.default(null), targetOn: epicFieldsSchema.shape.targetOn.default(null), color: epicFieldsSchema.shape.color.default('gray'),
}).strict().superRefine(refineEpicDates);
export const epicPositionSchema = z.object({ before: epicIdSchema.optional(), after: epicIdSchema.optional() }).strict();
export const epicUpdateInputSchema = epicFieldsSchema.extend({ ownerActorId: actorIdSchema.nullable() }).partial()
  .extend({ position: epicPositionSchema.optional() }).strict()
  .refine((value) => Object.values(value).some((field) => field !== undefined), 'Supply a field').superRefine(refineEpicDates);
export const EPIC_OPEN_TASKS = ['keep', 'detach'] as const;
export const epicCloseInputSchema = z.object({ openTasks: z.enum(EPIC_OPEN_TASKS).optional() }).strict();
export const epicListQuerySchema = pageQueryInputSchema.extend({ state: epicStateSchema.optional() }).strict();
export type EpicCreateInput = z.input<typeof epicCreateInputSchema>;
export type EpicUpdateInput = z.input<typeof epicUpdateInputSchema>;
export type EpicCloseInput = z.input<typeof epicCloseInputSchema>;
export type EpicListQuery = z.input<typeof epicListQuerySchema>;

export const epicWriteResultSchema = z.object({ epic: epicWireSchema, tasks: z.array(taskListItemSchema) });
export type EpicWriteResult = z.infer<typeof epicWriteResultSchema>;
export const epicWriteOutputSchema = z.union([epicWriteResultSchema, dryRunSchema(epicWriteResultSchema)]);
export const epicsListOutputSchema = pageSchema(epicWireSchema);
