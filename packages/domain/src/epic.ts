import { z } from 'zod';
import { catalogNameSchema, catalogTextSchema } from './catalog-validation.js';
import { appError, validation, type AppError } from './errors.js';
import { colorTokenSchema } from './project.js';
import { rankSchema } from './rank.js';
import { err, ok, type Result } from './result.js';
import type { Status } from './status.js';

export const EPIC_STATES = ['planned', 'active', 'completed', 'cancelled'] as const;
export const epicStateSchema = z.enum(EPIC_STATES);
export type EpicState = z.infer<typeof epicStateSchema>;
export type EpicAction = 'start' | 'complete' | 'cancel' | 'reopen';

export const epicDateSchema = z.iso.date().refine((date) => !date.startsWith('0000'), 'Year 0000 is not a calendar year');
export const epicFieldsSchema = z.object({
  name: catalogNameSchema(120),
  description: catalogTextSchema.refine((s) => new TextEncoder().encode(s).length <= 32768, 'Description exceeds 32 KiB'),
  ownerActorId: z.uuid().nullable(), startOn: epicDateSchema.nullable(), targetOn: epicDateSchema.nullable(), color: colorTokenSchema,
});
export const validateEpicDates = (dates: { startOn?: string | null | undefined; targetOn?: string | null | undefined }): Result<true, AppError> =>
  dates.startOn && dates.targetOn && dates.targetOn < dates.startOn
    ? err(validation('targetOn must not be before startOn', { formErrors: [], fieldErrors: { targetOn: ['targetOn must not be before startOn'] }, unknownFields: [] }))
    : ok(true);
export const refineEpicDates = (value: { startOn?: string | null | undefined; targetOn?: string | null | undefined }, ctx: z.RefinementCtx) => {
  if (!validateEpicDates(value).ok) ctx.addIssue({ code: 'custom', path: ['targetOn'], message: 'targetOn must not be before startOn' });
};
export const newEpicSchema = epicFieldsSchema.extend({
  description: epicFieldsSchema.shape.description.default(''), ownerActorId: epicFieldsSchema.shape.ownerActorId.default(null),
  startOn: epicFieldsSchema.shape.startOn.default(null), targetOn: epicFieldsSchema.shape.targetOn.default(null), color: colorTokenSchema.default('gray'),
}).strict().superRefine(refineEpicDates);
export const epicSchema = epicFieldsSchema.extend({
  id: z.uuid(), tenantId: z.string(), workspaceId: z.uuid(), ref: z.string().regex(/^E-[1-9][0-9]*$/), state: epicStateSchema, rank: rankSchema,
  startedAt: z.iso.datetime().nullable(), completedAt: z.iso.datetime().nullable(), cancelledAt: z.iso.datetime().nullable(),
  createdByActorId: z.uuid(), updatedByActorId: z.uuid(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  deletedAt: z.iso.datetime().nullable(), deletionId: z.uuid().nullable().default(null), version: z.number().int().positive(),
}).strip();
export type Epic = z.infer<typeof epicSchema>;
export type NewEpic = z.input<typeof newEpicSchema>;

export const EPIC_TRANSITIONS = {
  planned: { start: 'active', complete: 'completed', cancel: 'cancelled', reopen: null },
  active: { start: null, complete: 'completed', cancel: 'cancelled', reopen: null },
  completed: { start: null, complete: null, cancel: null, reopen: 'active' },
  cancelled: { start: null, complete: null, cancel: null, reopen: 'active' },
} as const satisfies Record<EpicState, Record<EpicAction, EpicState | null>>;
export const isClosedEpicState = (state: EpicState) => state === 'completed' || state === 'cancelled';

type EpicClock = Pick<Epic, 'state' | 'startedAt' | 'completedAt' | 'cancelledAt'>;
export const epicTransition = (epic: EpicClock, action: EpicAction, at: string): Result<EpicClock, AppError> => {
  const target = EPIC_TRANSITIONS[epic.state][action];
  if (target === null) return err(appError('conflict', 'Invalid epic transition', { reason: 'invalid_transition', state: epic.state, action }));
  if (action === 'reopen') return ok({ state: epic.startedAt === null ? 'planned' : target, startedAt: epic.startedAt, completedAt: null, cancelledAt: null });
  return ok({ state: target, startedAt: action === 'start' ? at : epic.startedAt, completedAt: action === 'complete' ? at : null, cancelledAt: action === 'cancel' ? at : null });
};

export interface EpicProgressBucket {
  root: boolean;
  statusCategory: Status['category'];
  pointsScheme: boolean;
  count: number;
  estimate: number;
  unestimated: number;
}
export interface EpicProgress {
  total: number;
  notStarted: number;
  started: number;
  completed: number;
  cancelled: number;
  percent: number | null;
  points: { total: number; completed: number; unestimated: number } | null;
}
export const epicProgress = (buckets: readonly EpicProgressBucket[]): EpicProgress => {
  const roots = buckets.filter((bucket) => bucket.root);
  const count = (categories: readonly Status['category'][]) => roots.filter((b) => categories.includes(b.statusCategory)).reduce((sum, b) => sum + b.count, 0);
  const total = roots.reduce((sum, b) => sum + b.count, 0);
  const completed = count(['completed']);
  const cancelled = count(['cancelled']);
  const denominator = total - cancelled;
  const pointed = roots.filter((b) => b.pointsScheme && b.count > 0);
  const scoped = pointed.filter((b) => b.statusCategory !== 'cancelled');
  return {
    total, notStarted: count(['backlog', 'unstarted']), started: count(['started']), completed, cancelled,
    percent: denominator === 0 ? null : Math.floor((100 * completed) / denominator),
    points: pointed.length === 0 ? null : {
      total: scoped.reduce((sum, b) => sum + b.estimate, 0),
      completed: scoped.filter((b) => b.statusCategory === 'completed').reduce((sum, b) => sum + b.estimate, 0),
      unestimated: scoped.reduce((sum, b) => sum + b.unestimated, 0),
    },
  };
};
