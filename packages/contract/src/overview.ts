import { z } from 'zod';
import { colorTokenSchema, epicStateSchema, workLogDisplayStateSchema, workLogOpenSchema, workLogStateSchema } from '@taskoid/domain';
import { epicProgressSchema } from './epic.js';
import { epicIdSchema } from './epic-id.js';
import { projectIdSchema } from './project.js';
import { taskIdSchema } from './task.js';

const count = z.number().int().nonnegative();
const instant = z.iso.datetime({ offset: true });
const taskSummary = z.object({ id: taskIdSchema, ref: z.string(), title: z.string(), projectId: projectIdSchema });
const workLogId = z.string().regex(/^wl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
const agentKind = z.enum(['claude-code', 'codex', 't3-code', 'antigravity', 'other']);
export const OVERVIEW_UNROUTED_LIMIT = 50;

export const overviewQuerySchema = z.object({
  projectId: projectIdSchema.optional().meta({ description: 'Narrow the overview to one exact project (excludes subprojects, limits activeWorkLogs to sessions routed to this project, and omits unroutedWorkLogs).' }),
}).strict();

export type OverviewQuery = z.input<typeof overviewQuerySchema>;

export const overviewReadableSchema = z.object({
  tasks: z.boolean(),
  comments: z.boolean(),
  epics: z.boolean(),
  workLogs: z.boolean(),
});

export const overviewSchema = z.object({
  projects: z.array(z.object({
    id: projectIdSchema, key: z.string(), name: z.string(), color: colorTokenSchema,
    openCount: count, startedCount: count, nextDueOn: z.iso.date().nullable(), lastActivityAt: instant,
  })),
  epics: z.array(z.object({
    id: epicIdSchema, ref: z.string(), name: z.string(), state: epicStateSchema, progress: epicProgressSchema,
  })),
  blocked: z.array(taskSummary.extend({ blocked: z.boolean(), openBlockerCount: count })),
  needsDecision: z.array(taskSummary.extend({
    reasons: z.array(z.enum(['agentQuestion', 'agentReview'])).min(1),
    waitingSince: instant.optional(),
  })),
  activeWorkLogs: z.array(z.object({
    id: workLogId, agentKind,
    projectId: projectIdSchema.nullable(), taskIds: z.array(taskIdSchema),
    host: z.string(), lastActivityAt: instant, open: workLogOpenSchema,
  })),
  unroutedWorkLogs: z.array(z.object({
    id: workLogId, agentKind, state: workLogStateSchema, displayState: workLogDisplayStateSchema, host: z.string(),
    title: z.string().nullable(), repoRoot: z.string().nullable(), cwd: z.string().nullable(), repositoryUrl: z.string().nullable(),
    lastActivityAt: instant, open: workLogOpenSchema,
  })).max(OVERVIEW_UNROUTED_LIMIT),
  readable: overviewReadableSchema.optional(),
});

export type Overview = z.output<typeof overviewSchema>;
