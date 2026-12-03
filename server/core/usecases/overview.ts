import { epicProgress, err, forbidden, ok } from '@taskoid/domain';
import type { Overview } from '@taskoid/contract';
import { authorize, authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { OverviewRepository } from '../overview-port.js';

export const readOverview = async (ctx: Ctx, deps: { overview: OverviewRepository }) => {
  const tenant = authorizeTenant(ctx, 'project:read');
  if (!tenant.ok) return tenant;
  const { projectAccess, scopes } = ctx.identity;
  const allows = (scope: string) => scopes?.includes(scope) !== false;
  if (!allows('projects:read')) return err(forbidden('The token cannot read projects'));
  const withTasks = allows('tasks:read') && authorize(ctx, 'task:read') === null;
  const snapshot = await deps.overview.read(tenant.value, {
    projectIds: projectAccess?.mode === 'listed' ? projectAccess.projectIds : null,
    includeSensitive: allows('sensitive:read'), withTasks,
    withComments: withTasks && allows('comments:read') && authorize(ctx, 'comment:read') === null,
    withEpics: allows('epics:read') && authorize(ctx, 'epic:read') === null,
    withWorkLogs: allows('worklogs:read'),
  });
  return ok({ ...snapshot, epics: snapshot.epics.map(({ buckets, ...epic }) => ({ ...epic, progress: epicProgress(buckets) })) } satisfies Overview);
};
