import { appError, encodePublicId, err, ok, type AppError, type Result, type Task } from '@taskoid/domain';
import type { Ctx } from './context.js';
import type { CatalogRow, ProjectCatalog } from './project-catalog.js';
import { REDACTED } from './task-redaction.js';

export const readsSensitive = (ctx: Ctx): boolean => ctx.identity.scopes?.includes('sensitive:read') !== false;

const redactTask = (task: Task): Task =>
  ({ ...task, description: REDACTED, externalRefs: [], blockedReason: task.blockedReason === null ? null : REDACTED });

const taskView = (ctx: Ctx, isSensitive: (projectId: string) => boolean) => (task: Task): Task =>
  readsSensitive(ctx) || !isSensitive(task.projectId) ? task : redactTask(task);

type ProjectSensitivity = readonly { id: string; sensitivity: 'normal' | 'sensitive' }[];

const isSensitiveIn = (projects: ProjectSensitivity) => (projectId: string) =>
  projects.find((project) => project.id === projectId)?.sensitivity !== 'normal';

export const catalogTaskView = (ctx: Ctx, projects: ProjectSensitivity) => taskView(ctx, isSensitiveIn(projects));

export const catalogHidesSensitive = (ctx: Ctx, projects: ProjectSensitivity, projectId: string) =>
  !readsSensitive(ctx) && isSensitiveIn(projects)(projectId);

export const guardDeclassifyingMove = (ctx: Ctx, projects: ProjectSensitivity, fromProjectId: string, toProjectId: string): Result<true, AppError> =>
  readsSensitive(ctx) || fromProjectId === toProjectId || !isSensitiveIn(projects)(fromProjectId) || isSensitiveIn(projects)(toProjectId)
    ? ok(true)
    : err(appError('insufficient_scope', 'Moving a task out of a sensitive project requires the sensitive:read scope', { required: 'sensitive:read' }));

export const redactedTaskChanges = (ctx: Ctx, projects: ProjectSensitivity, rows: readonly CatalogRow[]): string[] =>
  readsSensitive(ctx) ? [] : [...new Set(rows.flatMap((row) =>
    row.kind === 'task' && isSensitiveIn(projects)(row.value.projectId) ? [encodePublicId('tsk', row.value.id) ?? ''] : []))];

export const changedTaskView = (ctx: Ctx, projects: ProjectSensitivity, redactedChanges: readonly string[]) => {
  const view = catalogTaskView(ctx, projects);
  return (task: Task): Task => redactedChanges.includes(encodePublicId('tsk', task.id) ?? '') ? redactTask(task) : view(task);
};

export const projectTaskView = async (ctx: Ctx, tenantId: string, projectIds: readonly string[], catalog: Pick<ProjectCatalog, 'findProject'>) => {
  if (readsSensitive(ctx)) return (task: Task) => task;
  const projects = await Promise.all([...new Set(projectIds)].map((projectId) => catalog.findProject(tenantId, projectId)));
  return catalogTaskView(ctx, projects.flatMap((project) => project === null ? [] : [project]));
};

export const hidesSensitiveProject = async (ctx: Ctx, tenantId: string, projectId: string, catalog: Pick<ProjectCatalog, 'findProject'>) =>
  !readsSensitive(ctx) && (await catalog.findProject(tenantId, projectId))?.sensitivity !== 'normal';
