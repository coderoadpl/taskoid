import type { Task } from '@taskoid/domain';
import type { Ctx } from './context.js';
import type { ProjectCatalog } from './project-catalog.js';

const REDACTED = '[sensitive]';

export const readsSensitive = (ctx: Ctx): boolean => ctx.identity.scopes?.includes('sensitive:read') !== false;

const redactTask = (task: Task): Task =>
  ({ ...task, description: REDACTED, externalRefs: [], blockedReason: task.blockedReason === null ? null : REDACTED });

const taskView = (ctx: Ctx, isSensitive: (projectId: string) => boolean) => (task: Task): Task =>
  readsSensitive(ctx) || !isSensitive(task.projectId) ? task : redactTask(task);

export const catalogTaskView = (ctx: Ctx, projects: readonly { id: string; sensitivity: 'normal' | 'sensitive' }[]) =>
  taskView(ctx, (projectId) => projects.find((project) => project.id === projectId)?.sensitivity !== 'normal');

export const projectTaskView = async (ctx: Ctx, tenantId: string, projectIds: readonly string[], catalog: Pick<ProjectCatalog, 'findProject'>) => {
  if (readsSensitive(ctx)) return (task: Task) => task;
  const projects = await Promise.all([...new Set(projectIds)].map((projectId) => catalog.findProject(tenantId, projectId)));
  return catalogTaskView(ctx, projects.flatMap((project) => project === null ? [] : [project]));
};

export const hidesSensitiveProject = async (ctx: Ctx, tenantId: string, projectId: string, catalog: Pick<ProjectCatalog, 'findProject'>) =>
  !readsSensitive(ctx) && (await catalog.findProject(tenantId, projectId))?.sensitivity !== 'normal';
