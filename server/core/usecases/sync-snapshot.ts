import {
  commentToWire, epicToWire, labelToWire, projectToWire, sectionToWire, statusToWire, syncSnapshotSchema,
  taskRelationToWire, taskToWire, workspaceToWire,
} from '@taskoid/contract';
import { appError, epicProgress, err, forbidden, ok, type Capability, type EpicProgressBucket } from '@taskoid/domain';
import { authorize, authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { SyncSnapshotReader } from '../ports.js';

export const readSyncSnapshot = async (ctx: Ctx, deps: { syncSnapshots: SyncSnapshotReader }) => {
  const scope = authorizeTenant(ctx, 'change:read');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('changes:read') === false) return err(forbidden('The token cannot read the change feed'));

  const hasScope = (tokenScope: string) => ctx.identity.scopes?.includes(tokenScope) !== false;
  const canRead = (capability: Capability, tokenScope: string) => hasScope(tokenScope) && authorize(ctx, capability) === null;
  const taskRead = canRead('task:read', 'tasks:read');
  const access = ctx.identity.projectAccess;
  const data = await deps.syncSnapshots.read(scope.value, {
    projectIds: access?.mode === 'listed' ? access.projectIds : null,
    workspace: canRead('workspace:read', 'workspace:read'), projects: canRead('project:read', 'projects:read'),
    statuses: canRead('status:read', 'projects:read'), sections: canRead('section:read', 'projects:read'),
    labels: canRead('label:read', 'labels:read'), epics: canRead('epic:read', 'epics:read'),
    tasks: taskRead, comments: taskRead && canRead('comment:read', 'comments:read'), sensitive: hasScope('sensitive:read'),
  });
  if ('overBudget' in data) {
    return err(appError('payload_too_large', 'The readable workspace is larger than one sync snapshot may carry on this server', data.overBudget));
  }
  const progress = new Map<string, EpicProgressBucket[]>();
  for (const bucket of data.epicBuckets) {
    const group = progress.get(bucket.epicId);
    if (group === undefined) progress.set(bucket.epicId, [bucket]);
    else group.push(bucket);
  }
  return ok(syncSnapshotSchema.parse({ seq: data.seq, snapshot: {
    workspace: data.workspace === null ? null : workspaceToWire(data.workspace),
    projects: data.projects.map(projectToWire),
    statuses: data.statuses.map(statusToWire),
    sections: data.sections.map(sectionToWire),
    labels: data.labels.map(labelToWire),
    tasks: data.tasks.map(taskToWire),
    epics: data.epics.map((epic) => epicToWire(epic, epicProgress(progress.get(epic.id) ?? []))),
    comments: data.comments.map(commentToWire),
    taskRelations: data.taskRelations.map(taskRelationToWire),
  } }));
};
