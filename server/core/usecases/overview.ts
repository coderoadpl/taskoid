import { decodePublicId, deriveWorkLogState, epicProgress, err, forbidden, ok, validation, validationDetails } from '@taskoid/domain';
import { OVERVIEW_UNROUTED_LIMIT, overviewQuerySchema, type Overview } from '@taskoid/contract';
import { authorize, authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { OverviewRepository } from '../overview-port.js';
import type { Clock } from '../ports.js';
import { workLogVisibility } from '../work-log-visibility.js';

const emptyOverview = (readable: NonNullable<Overview['readable']>): Overview => ({
  projects: [], epics: [], blocked: [], needsDecision: [], activeWorkLogs: [], unroutedWorkLogs: [], readable,
});

export const readOverview = async (ctx: Ctx, input: unknown, deps: { overview: OverviewRepository; clock: Clock }) => {
  const tenant = authorizeTenant(ctx, 'project:read');
  if (!tenant.ok) return tenant;
  const { scopes } = ctx.identity;
  const allows = (scope: string) => scopes?.includes(scope) !== false;
  if (!allows('projects:read')) return err(forbidden('The token cannot read projects'));
  const parsed = overviewQuerySchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid overview query', validationDetails(parsed.error)));
  const filterProjectId = parsed.data.projectId === undefined ? null : decodePublicId('prj', parsed.data.projectId);
  if (parsed.data.projectId !== undefined && filterProjectId === null) return err(validation('Invalid project id'));
  const withTasks = allows('tasks:read') && authorize(ctx, 'task:read') === null;
  const withComments = withTasks && allows('comments:read') && authorize(ctx, 'comment:read') === null;
  const withEpics = allows('epics:read') && authorize(ctx, 'epic:read') === null;
  const withWorkLogs = allows('worklogs:read');
  const readable = { tasks: withTasks, comments: withComments, epics: withEpics, workLogs: withWorkLogs };
  const visibility = workLogVisibility(ctx.identity);
  if (filterProjectId !== null && visibility.projectIds !== null && !visibility.projectIds.includes(filterProjectId)) {
    return ok(emptyOverview(readable));
  }
  const snapshot = await deps.overview.read(tenant.value, {
    ...visibility, filterProjectId, withTasks, withComments, withEpics, withWorkLogs,
    unroutedLimit: OVERVIEW_UNROUTED_LIMIT,
  });
  const nowMs = Date.parse(deps.clock.nowIso());
  return ok({
    ...snapshot,
    epics: snapshot.epics.map(({ buckets, ...epic }) => ({ ...epic, progress: epicProgress(buckets) })),
    unroutedWorkLogs: snapshot.unroutedWorkLogs.map((log) => ({ ...log, displayState: deriveWorkLogState(log, nowMs) })),
    readable,
  } satisfies Overview);
};
