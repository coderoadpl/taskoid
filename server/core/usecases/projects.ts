import {
  allowsProject, validationDetails, appError, decodePublicId, defaultStatuses, err, forbidden, ok, projectSchema, validateProjectTree, validation, type Project,
} from '@taskoid/domain';
import { emptyProjectInputSchema, projectCreateInputSchema, projectUpdateInputSchema, projectIdInputSchema, projectListItemToWire, projectToWire, encodeCursor, pageQuerySchema, projectsListQuerySchema } from '@taskoid/contract';
import { authorizeTenant, listedTokenDenial, reachesProject } from '../authorize.js';
import type { Ctx } from '../context.js';
import { checkCatalogCondition, applyCatalog, isCatalogRetry, planCatalog, type CatalogDeps, type CatalogRow, type catalogWire } from '../project-catalog.js';
import type { StoredResponse, WriteRequest } from '../write.js';

export const listProjects = async (ctx: Ctx, input: unknown, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, 'project:read');
  if (!scope.ok) return scope;
  const query = projectsListQuerySchema.safeParse(input);
  const page = pageQuerySchema.safeParse(input);
  if (!query.success || !page.success) return err(validation('Invalid project query'));
  const includeOpenTaskCount = query.data.includeOpenTaskCount === 'true';
  if (includeOpenTaskCount) {
    const taskScope = authorizeTenant(ctx, 'task:read');
    if (!taskScope.ok) return taskScope;
  }
  const rows = await deps.catalog.listProjects(scope.value, {
    ...page.data, includeArchived: query.data.includeArchived === 'true', includeOpenTaskCount,
  });
  const items = rows.slice(0, page.data.limit);
  const last = items.at(-1);
  return ok({ items: items.filter((row) => allowsProject(ctx.identity.projectAccess, row.id)).map(projectListItemToWire), nextCursor: rows.length > items.length && last ? encodeCursor(last) : null });
};
export const getProject = async (ctx: Ctx, id: string, deps: CatalogDeps) => {
  const scope = authorizeTenant(ctx, 'project:read');
  if (!scope.ok) return scope;
  const parsed = projectIdInputSchema.safeParse(id);
  if (!parsed.success) return err(validation('Invalid project id'));
  const value = await deps.catalog.findProject(scope.value, parsed.data);
  return value && allowsProject(ctx.identity.projectAccess, value.id) ? ok(projectToWire(value)) : err(appError('not_found', 'Project not found'));
};

const subprojects = (projects: readonly Project[], rootId: string): string[] => {
  const found: string[] = [];
  for (let frontier = [rootId]; frontier.length > 0;) {
    frontier = projects.filter((p) => p.deletedAt === null && p.parentId !== null && frontier.includes(p.parentId) && !found.includes(p.id)).map((p) => p.id);
    found.push(...frontier);
  }
  return found;
};

type ProjectProposalAction = 'create' | 'archive' | { fromArchivedAt: string | null; toArchivedAt: string | null };

export const projectProposalError = (ctx: Ctx, action: ProjectProposalAction) => {
  const needsProposal = typeof action === 'string' || (action.fromArchivedAt === null && action.toArchivedAt !== null);
  return needsProposal && ctx.identity.actor?.kind === 'agent'
    ? appError('proposal_required', 'This action requires a human-approved proposal', { hint: 'Ask the workspace owner to create or archive the project; Plans arrive in M4.' })
    : null;
};

export const writeProject = async (ctx: Ctx, command: 'create' | 'update' | 'delete' | 'restore' | 'archive' | 'unarchive', id: string | null, input: unknown,
  deps: CatalogDeps, request: WriteRequest, serialize: (data: ReturnType<typeof catalogWire>) => StoredResponse) => {
  const scope = authorizeTenant(ctx, command === 'create' ? 'project:create' : command === 'delete' || command === 'restore' ? 'project:delete' : command === 'update' ? 'project:update' : 'project:archive');
  if (!scope.ok) return scope;
  const proposal = command === 'create' || command === 'archive' ? projectProposalError(ctx, command) : null;
  if (proposal) return err(proposal);
  const listed = command === 'create' ? listedTokenDenial(ctx, 'create a project outside its project list') : null;
  if (listed) return err(listed);
  const parsed = command === 'create' ? projectCreateInputSchema.safeParse(input) : command === 'update' ? projectUpdateInputSchema.safeParse(input) : emptyProjectInputSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid project', validationDetails(parsed.error)));
  const patch = parsed.data;
  if ((command === 'delete' || command === 'restore' || 'sensitivity' in patch) && (ctx.identity.actor?.kind !== 'human' || ctx.identity.actor.disabledAt !== null || !request.sessionId)) return err(appError('forbidden', 'Deletion and sensitivity changes require an active human session'));
  const uuid = id === null ? deps.ids.nextId() : decodePublicId('prj', id);
  if (!uuid) return err(validation('Invalid project id'));
  for (let attempt = 0; attempt < 4; attempt++) {
    const snapshot = await deps.catalog.snapshot(scope.value, { reservedTaskKeys: true, ...(command === 'update' && 'key' in patch ? { taskProjectId: uuid } : {}), ...(command === 'restore' ? { trashedProjectId: uuid } : {}) });
    const replay = await deps.catalog.replay(scope.value, request);
    if (!replay.ok) return replay;
    if (replay.value) return ok(replay.value);
    const before = snapshot.projects.find((p) => p.id === uuid && (command === 'restore' ? p.deletedAt !== null : p.deletedAt === null));
    if (command !== 'create' && (!before || !reachesProject(ctx, before.id))) return err(appError('not_found', command === 'restore' ? 'Project not found in the trash' : 'Project not found'));
    if (command === 'restore' && before) {
      if (snapshot.projects.some((p) => p.deletedAt === null && p.key === before.key)) return err(appError('conflict', 'Project key is used by a live project', { reason: 'key_taken' }));
      if (before.parentId !== null && !snapshot.projects.some((p) => p.id === before.parentId && p.deletedAt === null)) return err(appError('conflict', 'The parent project is still in the trash; restore it first', { reason: 'parent_trashed' }));
    }
    if (before) {
      const condition = checkCatalogCondition({ kind: 'project', value: before }, request);
      if (!condition.ok) return condition;
    }
    if (before?.isInbox && (['archive', 'delete'].includes(command) || ('parentId' in patch && patch.parentId !== null))) return err(appError('conflict', 'Inbox cannot be archived, deleted or re-parented'));
    if (before?.isInbox && 'key' in patch && patch.key !== before.key) return err(appError('conflict', 'Inbox key is reserved'));
    const at = deps.clock.nowIso();
    const value = projectSchema.parse({ ...before, ...patch, id: uuid, tenantId: scope.value,
      ...('parentId' in patch ? { parentId: patch.parentId === null ? null : decodePublicId('prj', patch.parentId) } : {}),
      isInbox: before?.isInbox ?? false, createdAt: before?.createdAt ?? at, updatedAt: at, version: (before?.version ?? 0) + 1,
      archivedAt: command === 'archive' ? at : command === 'unarchive' ? null : before?.archivedAt ?? null, deletedAt: command === 'delete' ? at : null,
    });
    if (value.parentId !== null && value.parentId !== before?.parentId && !reachesProject(ctx, value.parentId)) return err(appError('not_found', 'Project not found'));
    if ((value.parentId !== before?.parentId || value.archivedAt !== before.archivedAt) && subprojects(snapshot.projects, uuid).some((id) => !reachesProject(ctx, id))) {
      return err(forbidden('A project-scoped token cannot move or archive a project with subprojects outside its project list'));
    }
    const tree = validateProjectTree([...snapshot.projects.filter((p) => p.id !== uuid), value]);
    if (!tree.ok) return tree;
    if (value.key !== before?.key && snapshot.reservedTaskKeys.includes(value.key)) return err(appError('conflict', 'Project key is still used by live task refs'));
    const rows: CatalogRow[] = [{ kind: 'project', value }];
    const previous: CatalogRow[] = before ? [{ kind: 'project', value: before }] : [];
    if (before && value.key !== before.key) for (const task of snapshot.cascadeTasks.filter((t) => t.projectId === uuid && t.deletedAt === null)) {
      if (!ctx.identity.actor || ctx.identity.actor.disabledAt !== null) return err(appError('forbidden', 'A live workspace actor is required'));
      previous.push({ kind: 'task-cascade', value: task });
      rows.push({ kind: 'task-cascade', value: { ...task, ref: value.key + task.ref.slice(task.ref.indexOf('-')), updatedAt: at, updatedByActorId: ctx.identity.actor.id, version: task.version + 1 } });
    }
    if (command === 'create') rows.push(...defaultStatuses(uuid, scope.value, at, () => deps.ids.nextId()).map((status) => ({ kind: 'status' as const, value: status })));
    const plan = planCatalog(scope.value, rows, previous, command, deps);
    const result = await applyCatalog(plan, snapshot, deps, request, serialize);
    if (!isCatalogRetry(result)) return result;
  }
  return err(appError('conflict', 'Project catalog is changing; retry the request'));
};
