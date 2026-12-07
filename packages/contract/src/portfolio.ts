import { z } from 'zod';
import { colorTokenSchema, epicDateSchema, epicStateSchema, workLogOpenSchema } from '@taskoid/domain';
import { epicProgressSchema } from './epic.js';
import { epicIdSchema } from './epic-id.js';
import { projectIdSchema } from './project.js';

const PORTFOLIO_MAX_WINDOW_DAYS = 3660;

export const portfolioQuerySchema = z.object({
  from: epicDateSchema.meta({ description: 'First date on the timeline, inclusive, in the workspace timezone; year 0000 is invalid.' }),
  to: epicDateSchema.meta({ description: `Last date on the timeline, inclusive, in the workspace timezone; year 0000 is invalid. The window may span at most ${PORTFOLIO_MAX_WINDOW_DAYS} days, including both endpoints.` }),
  includeClosed: z.enum(['true', 'false']).optional().meta({ description: 'Include epics closed in the last 90 days.' }),
}).strict()
  .refine(({ from, to }) => from <= to, { path: ['to'], message: 'to must be on or after from' })
  .refine(({ from, to }) => (Date.parse(to) - Date.parse(from)) / 86_400_000 < PORTFOLIO_MAX_WINDOW_DAYS, {
    path: ['to'], message: `window must not exceed ${PORTFOLIO_MAX_WINDOW_DAYS} days`,
  });

export type PortfolioQuery = z.input<typeof portfolioQuerySchema>;

const sessionKey = z.string().min(1).max(512);
const workLogTickSchema = z.object({
  workLogId: z.string().regex(/^wl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
  at: z.iso.datetime({ offset: true }),
  agentKind: z.enum(['claude-code', 'codex', 't3-code', 'antigravity', 'other']),
  state: z.enum(['active', 'idle', 'waiting', 'interrupted', 'failed', 'ended']),
  nativeSessionId: sessionKey,
  nativeThreadId: sessionKey.nullable(),
  t3EnvironmentId: sessionKey.nullable(),
  t3ThreadId: sessionKey.nullable(),
  host: sessionKey,
  open: workLogOpenSchema,
});

const barSchema = z.object({
  span: z.object({
    start: z.iso.date(), end: z.iso.date(),
    startSource: z.enum(['startOn', 'startedAt', 'firstActivity', 'createdAt', 'today']),
    endSource: z.enum(['targetOn', 'completedAt', 'cancelledAt', 'projected', 'clampedToStart']),
  }).refine(({ start, end }) => end >= start, { path: ['end'], message: 'end must be on or after start' }),
  blocked: z.boolean(),
  percent: epicProgressSchema.shape.percent,
  progress: epicProgressSchema,
  ticks: z.array(workLogTickSchema),
});

const epicBarSchema = barSchema.extend({
  id: epicIdSchema,
  ref: z.string().regex(/^E-[1-9][0-9]*$/),
  name: z.string(),
  color: colorTokenSchema,
  state: epicStateSchema,
  targetOn: epicDateSchema.nullable().meta({ description: 'Original epic target date, independent of the drawn span.' }),
  otherProjectIds: z.array(projectIdSchema),
});

export const portfolioSchema = z.object({
  today: z.iso.date(),
  timezone: z.string(),
  projects: z.array(z.object({
    id: projectIdSchema, key: z.string(), name: z.string(), color: colorTokenSchema,
    lastActivityAt: z.iso.datetime({ offset: true }),
    epics: z.array(epicBarSchema),
    unplanned: barSchema.nullable(),
  })),
  unassignedEpics: z.array(epicBarSchema),
});

export type Portfolio = z.output<typeof portfolioSchema>;
