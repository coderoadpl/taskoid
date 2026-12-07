import { z } from 'zod';
import { colorTokenSchema, epicStateSchema, workLogOpenSchema } from '@taskoid/domain';
import { epicProgressSchema } from './epic.js';
import { epicIdSchema } from './epic-id.js';
import { projectIdSchema } from './project.js';
import { taskIdSchema } from './task.js';

const count = z.number().int().nonnegative();
const instant = z.iso.datetime({ offset: true });
const taskSummary = z.object({ id: taskIdSchema, ref: z.string(), title: z.string(), projectId: projectIdSchema });

export const overviewSchema = z.object({
  projects: z.array(z.object({
    id: projectIdSchema, key: z.string(), name: z.string(), color: colorTokenSchema,
    openCount: count, startedCount: count, nextDueOn: z.iso.date().nullable(), lastActivityAt: instant,
  })),
  epics: z.array(z.object({
    id: epicIdSchema, ref: z.string(), name: z.string(), state: epicStateSchema, progress: epicProgressSchema,
  })),
  blocked: z.array(taskSummary.extend({ blocked: z.boolean(), openBlockerCount: count })),
  needsDecision: z.array(taskSummary.extend({ reasons: z.array(z.enum(['agentQuestion', 'agentReview'])).min(1) })),
  activeWorkLogs: z.array(z.object({
    id: z.string().regex(/^wl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
    agentKind: z.enum(['claude-code', 'codex', 't3-code', 'antigravity', 'other']),
    projectId: projectIdSchema.nullable(), taskIds: z.array(taskIdSchema),
    host: z.string(), lastActivityAt: instant, open: workLogOpenSchema,
  })),
});

export type Overview = z.output<typeof overviewSchema>;
