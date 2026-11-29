import { z } from 'zod';
import { allowsProject, appError, decodePublicId, err, forbidden, isOneOffBlocker, notFound, ok, parseQuickAdd, quickAddMetadata, resolveQuickAdd, validation, validationDetails } from '@taskoid/domain';
import { quickAddInputSchema, quickAddPreviewToWire, type QuickAddOutput, type QuickAddPreview } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { WorkspaceRepository } from '../ports.js';
import type { AppliedWrite, StoredResponse, WriteRequest } from '../write.js';
import { addTask, type TaskDeps } from './tasks.js';

interface QuickAddDeps extends TaskDeps { workspaces: Pick<WorkspaceRepository, 'find'> }
type Created = Extract<QuickAddOutput, { mode: 'create' }>;
const replayedTaskSchema = z.object({ ok: z.literal(true), data: z.object({ task: z.object({ projectId: z.string() }) }) });
const replayedProjectId = (body: string) => {
  let json: unknown;
  try { json = JSON.parse(body); } catch { return null; }
  const parsed = replayedTaskSchema.safeParse(json);
  return parsed.success ? decodePublicId('prj', parsed.data.data.task.projectId) : null;
};
const reachableReplay = (ctx: Ctx, replay: AppliedWrite) => {
  const projectId = replayedProjectId(replay.response.body);
  if (projectId !== null && !allowsProject(ctx.identity.projectAccess, projectId)) return err(forbidden('The replayed task is in a project this token can no longer reach'));
  return ok(replay);
};

export const quickAddTask = async (ctx: Ctx, input: unknown, deps: QuickAddDeps, request: WriteRequest, serialize: (data: Created) => StoredResponse) => {
  const scope = authorizeTenant(ctx, 'task:write');
  if (!scope.ok) return scope;
  if (ctx.identity.scopes?.includes('tasks:create') === false) return err(appError('forbidden', 'The token cannot create tasks'));
  const actor = ctx.identity.actor;
  if (!actor || actor.disabledAt !== null || actor.tenantId !== scope.value) return err(appError('forbidden', 'A live workspace actor is required'));
  const parsed = quickAddInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid quick add', validationDetails(parsed.error)));
  const body = parsed.data;
  if (body.mode === 'create') {
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return reachableReplay(ctx, replay.value);
  }
  const workspace = await deps.workspaces.find(scope.value);
  const parse = parseQuickAdd(body.text, {
    referenceInstant: body.referenceInstant ?? deps.clock.nowIso(), timezone: body.timezone ?? workspace?.timezone ?? 'UTC',
    locale: body.locale ?? workspace?.locale ?? 'en', weekStart: workspace?.weekStart ?? 1,
  });
  const directory = await deps.tasks.quickAddDirectory(scope.value);
  const access = ctx.identity.projectAccess;
  const reachable = { ...directory, projects: directory.projects.filter((project) => allowsProject(access, project.id)),
    sections: directory.sections.filter((section) => allowsProject(access, section.projectId)) };
  const defaults = { projectId: body.projectId === undefined ? null : decodePublicId('prj', body.projectId), sectionId: body.sectionId === undefined ? null : decodePublicId('sec', body.sectionId) };
  if (defaults.projectId !== null && !reachable.projects.some((project) => project.id === defaults.projectId)) return err(notFound('Project not found'));
  const home = defaults.projectId ?? reachable.projects.find((project) => project.isInbox)?.id ?? null;
  if (defaults.sectionId !== null && !reachable.sections.some((section) => section.id === defaults.sectionId && section.projectId === home)) return err(notFound('Section not found in that project'));
  const resolved = resolveQuickAdd(parse, reachable, actor.id, defaults);
  const preview: QuickAddPreview = quickAddPreviewToWire(parse, resolved);
  if (body.mode === 'preview') return ok({ preview: { mode: 'preview' as const, preview } });
  const open = resolved.blockers.filter((blocker) => !(body.acceptOneOff && isOneOffBlocker(blocker.code)));
  if (open.length > 0) return err(validation('Quick add has unresolved tokens; resolve them or confirm the one-off first', { reason: 'quick_add_unresolved', blockers: open }));
  const { task } = preview;
  const created = await addTask(ctx, {
    title: task.title, ...(task.projectId === null ? {} : { projectId: task.projectId }), sectionId: task.sectionId, labelIds: task.labelIds, priority: task.priority,
    due: task.due, deadline: task.deadline, start: task.start, durationMinutes: task.durationMinutes, assigneeActorId: task.assigneeActorId,
    ...(body.epicId === undefined ? {} : { epicId: body.epicId }),
  }, deps, request, (data) => serialize({ mode: 'create', task: data.task, preview }), quickAddMetadata(parse));
  if (!created.ok) return created;
  if (!('dryRun' in created.value)) return created.value.replayed ? reachableReplay(ctx, created.value) : created;
  return ok({ ...created.value, result: { mode: 'create' as const, task: created.value.result.task, preview } });
};
