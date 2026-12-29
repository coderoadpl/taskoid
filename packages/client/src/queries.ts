import type {
  DefaultError,
  FetchQueryOptions,
  MutationFunction,
  MutationKey,
  MutationOptions,
  QueryFunction,
  QueryFunctionContext,
  QueryKey,
} from '@tanstack/query-core';

import type {
  ApiTokenCreateInput,
  ApiTokenRotateInput,
  CommentCreateInput,
  CommentEditInput,
  DomainAddInput,
  DomainCheckInput,
  DomainRemoveInput,
  OAuthGrantWire,
  MemberEnsureInput,
  StaffGrantInput,
  StaffRevokeInput,
  TenantCreateInput,
  QuickAddInput,
  TaskCreateInput,
  TaskRelationCreateInput,
  TaskUpdateInput,
  EpicCloseInput,
  EpicCreateInput,
  EpicUpdateInput,
  PortfolioQuery,
  ProjectCreateInput,
  ProjectUpdateInput,
  WorkLogsQuery,
} from '@taskoid/contract';
import { err, ok } from '@taskoid/domain';
import type { BoardId, CardMove, NewCard, NewTodo } from '@taskoid/domain';
import { encodeAuditCursor, PAGE_LIMIT_MAX, type auditEventWireSchema } from '@taskoid/contract';
import type { z } from 'zod';

import type {
  AuthClientPort,
  AuthSessionResult,
  ChangePasswordInput,
  MagicLinkRequest,
  PasswordResetCompletion,
  PasswordResetRequest,
  SocialSignInInput,
  UpstreamSignInInput,
  VerificationEmailRequest,
} from './auth-port.js';
import { collectPages } from './pages.js';
import { unwrap, type ApiClient, type ReadResult, type WriteResult } from './http.js';

/**
 * Identity helpers that type descriptors against `@tanstack/query-core` option
 * types (never `@tanstack/react-query`, which `core/client` may not import).
 * They bind the `queryFn` result type to the key so `useQuery`/`useMutation`
 * infer `data`/`variables` at the call site without explicit generics.
 *
 * CQRS partition is enforced here: `defineQuery` accepts only a read-tagged
 * `call` (a GET contract route), `defineMutation` only a write-tagged one.
 * Each helper owns the `unwrap` so the tag never leaks into `data`/`variables`.
 */
export type QueryDescriptor<TQueryFnData, TQueryKey extends QueryKey> = FetchQueryOptions<
  TQueryFnData,
  DefaultError,
  TQueryFnData,
  TQueryKey
> & { queryFn: QueryFunction<TQueryFnData, TQueryKey> };

type ReadCall<TQueryFnData, TQueryKey extends QueryKey> = (
  context: QueryFunctionContext<TQueryKey>,
) => Promise<ReadResult<TQueryFnData>>;

type DefineQueryInput<TQueryFnData, TQueryKey extends QueryKey> = Omit<
  QueryDescriptor<TQueryFnData, TQueryKey>,
  'queryFn'
> & { call: ReadCall<TQueryFnData, TQueryKey> };

/** @public */
export const defineQuery = <TQueryFnData, TQueryKey extends QueryKey>(
  input: DefineQueryInput<TQueryFnData, TQueryKey>,
): QueryDescriptor<TQueryFnData, TQueryKey> => {
  const { call, ...rest } = input;
  return { ...rest, queryFn: async (context) => unwrap(await call(context)) };
};

export type MutationDescriptor<TData, TVariables> = MutationOptions<
  TData,
  DefaultError,
  TVariables
> & { mutationKey: MutationKey; mutationFn: MutationFunction<TData, TVariables> };

type WriteCall<TData, TVariables> = (variables: TVariables) => Promise<WriteResult<TData>>;

type DefineMutationInput<TData, TVariables> = Omit<
  MutationDescriptor<TData, TVariables>,
  'mutationFn'
> & { call: WriteCall<TData, TVariables> };

/** @public */
export const defineMutation = <TData, TVariables>(
  input: DefineMutationInput<TData, TVariables>,
): MutationDescriptor<TData, TVariables> => {
  const { call, ...rest } = input;
  return { ...rest, mutationFn: async (variables) => unwrap(await call(variables)) };
};

/**
 * Query keys are the public API of each resource: general → specific, matched
 * by prefix for invalidation and per-prefix defaults. Never hand-copy a key.
 */
export const meScopes = {
  all: () => ['me'] as const,
};

export const tenantsScopes = {
  all: () => ['tenants'] as const,
};

/** Invalidation filters (constructed here, never inline in apps/web). */
export const tenantsInvalidates = () => ({ queryKey: tenantsScopes.all() });
export const meInvalidates = () => ({ queryKey: meScopes.all() });

export interface TasksPageFilter {
  projectId?: string | undefined;
  epicId?: string | undefined;
}

export interface TaskDayFilter {
  dueFrom?: string | undefined;
  dueTo?: string | undefined;
  deadlineFrom?: string | undefined;
  deadlineTo?: string | undefined;
  open?: 'true' | 'false' | undefined;
}

export const tasksScopes = {
  all: () => ['tasks'] as const,
  lists: () => ['tasks', 'list'] as const,
  days: (filter: TaskDayFilter) => ['tasks', 'list', 'days', filter.dueFrom ?? null, filter.dueTo ?? null, filter.deadlineFrom ?? null, filter.deadlineTo ?? null, filter.open ?? null] as const,
  page: (cursor?: string, filter: TasksPageFilter = {}) => ['tasks', 'list', cursor ?? null, ...(filter.projectId === undefined ? [] : [filter.projectId]), ...(filter.epicId === undefined ? [] : [filter.epicId])] as const,
  relations: () => ['tasks', 'relations'] as const,
  relationList: (id: string) => ['tasks', 'relations', id] as const,
  epic: (epicId: string) => ['tasks', 'list', 'epic', epicId] as const,
  board: (projectId: string | undefined) => ['tasks', 'list', 'board', projectId ?? null] as const,
  detail: (idOrRef: string) => ['tasks', 'detail', idOrRef] as const,
};

export const auditScopes = {
  all: () => ['audit'] as const,
  taskFeed: () => ['audit', 'tasks'] as const,
  task: (taskId: string) => ['audit', 'task', taskId] as const,
};

export const statusesScopes = {
  all: () => ['statuses'] as const,
  project: (projectId: string) => ['statuses', projectId] as const,
};

export const sectionsScopes = {
  all: () => ['sections'] as const,
  project: (projectId: string) => ['sections', projectId] as const,
};

export const epicsScopes = {
  all: () => ['epics'] as const,
  lists: () => ['epics', 'list'] as const,
  detail: (idOrRef: string) => ['epics', 'detail', idOrRef] as const,
};

export const overviewScopes = {
  all: () => ['overview'] as const,
};

export const portfolioScopes = {
  all: () => ['portfolio'] as const,
  window: (query: PortfolioQuery) => ['portfolio', query.from, query.to, query.includeClosed ?? null] as const,
};

export const workLogsScopes = {
  all: () => ['worklogs'] as const,
  lists: () => ['worklogs', 'list'] as const,
  task: (taskId: string) => ['worklogs', 'list', 'task', taskId] as const,
  list: (query: WorkLogsQuery) => ['worklogs', 'list', query.projectId ?? null, query.epicId ?? null, query.taskId ?? null, query.agentKind ?? null, query.state ?? null, query.unrouted ?? null, query.cursor ?? null, query.limit ?? null] as const,
};

const rollupInvalidates = (): { queryKey: QueryKey }[] => [{ queryKey: overviewScopes.all() }, { queryKey: portfolioScopes.all() }];

export const todosScopes = {
  all: () => ['todos'] as const,
  lists: () => ['todos', 'list'] as const,
};

export const cardsScopes = {
  all: () => ['cards'] as const,
  lists: () => ['cards', 'list'] as const,
  /** One board's list — a distinct cache entry so personal and team never mix. */
  list: (board: BoardId) => ['cards', 'list', board] as const,
};

export const membersScopes = {
  all: () => ['members'] as const,
  lists: () => ['members', 'list'] as const,
};

/** @public */
export const staffScopes = {
  all: () => ['staff'] as const,
  lists: () => ['staff', 'list'] as const,
};

/** @public */
export const domainsScopes = {
  all: () => ['domains'] as const,
  lists: () => ['domains', 'list'] as const,
};

/** @public */
export const oauthGrantsScopes = {
  all: () => ['oauth-grants'] as const,
  lists: () => ['oauth-grants', 'list'] as const,
};

/** @public */
export const authScopes = {
  all: () => ['auth'] as const,
};

/** @public */
export const passkeysScopes = {
  all: () => ['passkeys'] as const,
};

/** Register/remove change the roster, so both invalidate the passkey list scope. */
export const passkeysInvalidates = () => ({ queryKey: passkeysScopes.all() });

/** @public */
export const configScopes = {
  all: () => ['config'] as const,
};

export const configQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: configScopes.all(),
    call: ({ signal }) => api.config(signal),
  });

/** @public */
export const healthScopes = {
  all: () => ['health'] as const,
};

export const healthQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: healthScopes.all(),
    call: ({ signal }) => api.health(signal),
  });

export const meQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: meScopes.all(),
    call: ({ signal }) => api.me(signal),
  });

export const tenantsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tenantsScopes.all(),
    call: ({ signal }) => api.listTenants(signal),
  });

export const createTenantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tenantsScopes.all(), 'create'],
    call: (input: TenantCreateInput) => api.createTenant(input),
  });

export const todosQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: todosScopes.lists(),
    call: ({ signal }) => api.listTodos(signal),
  });

export const addTodoMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...todosScopes.all(), 'create'],
    call: (input: NewTodo) => api.addTodo(input),
  });

/** The invalidation filter `addTodoMutation` applies after it settles. */
export const addTodoInvalidates = () => ({ queryKey: todosScopes.lists() });

export const currentMeQuery = (api: ApiClient) =>
  defineQuery({ queryKey: [...meScopes.all(), 'current'], call: ({ signal }) => api.currentMe(signal) });

const workspaceKey = ['workspace'] as const;
export const workspaceQuery = (api: ApiClient) =>
  defineQuery({ queryKey: workspaceKey, call: ({ signal }) => api.workspace(signal) });

const projectListKey = ['projects', 'all'] as const;

export const projectsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: projectListKey,
    call: ({ signal }) => collectPages((cursor) => api.projects({ cursor, limit: PAGE_LIMIT_MAX, includeOpenTaskCount: 'true' }, signal)),
  });

const versionTag = (version: number) => `"${version}"`;

export const projectCountsInvalidates = () => ({ queryKey: projectListKey });

export const projectsInvalidates = () => ({ queryKey: [projectListKey[0]] });

export const projectWriteInvalidates = (): { queryKey: QueryKey }[] => [projectsInvalidates(), ...rollupInvalidates()];

export const createProjectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [projectListKey[0], 'create'],
    call: (input: ProjectCreateInput) => api.projectCreate(input),
  });

export const updateProjectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [projectListKey[0], 'update'],
    call: ({ id, version, input }: { id: string; version: number; input: ProjectUpdateInput }) => api.projectUpdate(id, input, versionTag(version)),
  });

export const archiveProjectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [projectListKey[0], 'archive'],
    call: ({ id }: { id: string }) => api.projectArchive(id),
  });

export const unarchiveProjectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [projectListKey[0], 'unarchive'],
    call: ({ id }: { id: string }) => api.projectUnarchive(id),
  });

export const deleteProjectMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [projectListKey[0], 'delete'],
    call: ({ id }: { id: string }) => api.projectDelete(id),
  });

export const overviewQuery = (api: ApiClient) =>
  defineQuery({ queryKey: overviewScopes.all(), call: ({ signal }) => api.overview({}, signal) });

export const overviewInvalidates = () => ({ queryKey: overviewScopes.all() });

export const portfolioQuery = (api: ApiClient, query: PortfolioQuery) =>
  defineQuery({ queryKey: portfolioScopes.window(query), call: ({ signal }) => api.portfolio(query, signal) });

export const portfolioInvalidates = () => ({ queryKey: portfolioScopes.all() });

export const taskWorkLogsQuery = (api: ApiClient, taskId: string) =>
  defineQuery({
    queryKey: workLogsScopes.task(taskId),
    call: ({ signal }) => collectPages((cursor) => api.listWorkLogs({ taskId, cursor, limit: PAGE_LIMIT_MAX }, signal)),
  });

export const workLogsQuery = (api: ApiClient, query: WorkLogsQuery) =>
  defineQuery({ queryKey: workLogsScopes.list(query), call: ({ signal }) => api.listWorkLogs(query, signal) });

export const workLogsInvalidates = () => ({ queryKey: workLogsScopes.all() });

export const tasksQuery = (api: ApiClient, cursor?: string, filter: TasksPageFilter = {}) =>
  defineQuery({
    queryKey: tasksScopes.page(cursor, filter),
    call: ({ signal }) => api.listTasks({
      ...(cursor === undefined ? {} : { cursor }),
      ...(filter.projectId === undefined ? {} : { projectId: filter.projectId }),
      ...(filter.epicId === undefined ? {} : { epicId: filter.epicId }),
    }, signal),
  });

export const tasksByDayQuery = (api: ApiClient, filter: TaskDayFilter) =>
  defineQuery({
    queryKey: tasksScopes.days(filter),
    call: ({ signal }) => collectPages((cursor) => api.listTasks({
      limit: PAGE_LIMIT_MAX,
      ...(cursor === undefined ? {} : { cursor }),
      ...Object.fromEntries(Object.entries(filter).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    }, signal)),
  });

/** Every task a board shows, all pages: the board groups, ranks and counts them client-side. */
export const boardTasksQuery = (api: ApiClient, projectId: string | undefined) =>
  defineQuery({
    queryKey: tasksScopes.board(projectId),
    call: ({ signal }) => collectPages((cursor) => api.listTasks({ limit: PAGE_LIMIT_MAX, ...(cursor === undefined ? {} : { cursor }), ...(projectId === undefined ? {} : { projectId }) }, signal)),
  });

export const labelsScopes = {
  all: () => ['labels'] as const,
};

export const labelsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: labelsScopes.all(),
    call: ({ signal }) => collectPages((cursor) => api.listLabels({ limit: PAGE_LIMIT_MAX, ...(cursor === undefined ? {} : { cursor }) }, signal)),
  });

/** Archived statuses too: a task can still sit in one, and the board shows that column read-only. */
export const projectStatusesQuery = (api: ApiClient, projectId: string) =>
  defineQuery({
    queryKey: statusesScopes.project(projectId),
    call: ({ signal }) => collectPages((cursor) => api.statuses({ projectId, includeArchived: 'true', limit: PAGE_LIMIT_MAX, ...(cursor === undefined ? {} : { cursor }) }, signal)),
  });

export const projectsStatusesQueries = (api: ApiClient, projectIds: readonly string[]) => ({
  queries: projectIds.map((projectId) => projectStatusesQuery(api, projectId)),
});

export const sectionsQuery = (api: ApiClient, projectId: string) =>
  defineQuery({
    queryKey: sectionsScopes.project(projectId),
    call: ({ signal }) => collectPages((cursor) => api.sections({ projectId, limit: PAGE_LIMIT_MAX, ...(cursor === undefined ? {} : { cursor }) }, signal)),
  });

type QuickAddRequest = Omit<QuickAddInput, 'mode'>;

/** A preview never writes, but `POST /tasks/quick` is a write route, so it is a mutation the editor fires as the text settles. */
export const quickAddPreviewMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'quick', 'preview'],
    call: (input: QuickAddRequest) => api.quickAddTask({ ...input, mode: 'preview' }),
  });

export const quickAddCreateMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'quick', 'create'],
    call: (input: QuickAddRequest) => api.quickAddTask({ ...input, mode: 'create' }),
  });

/** Every linked task of one epic, all pages: the epic page groups and counts them client-side. */
export const epicTasksQuery = (api: ApiClient, epicId: string) =>
  defineQuery({
    queryKey: tasksScopes.epic(epicId),
    call: ({ signal }) => collectPages((cursor) => api.listTasks({ epicId, cursor, limit: PAGE_LIMIT_MAX }, signal)),
  });

const taskCommentsKey = (taskId: string) => [...tasksScopes.all(), 'comments', taskId] as const;
export const taskCommentsQuery = (api: ApiClient, taskId: string, cursor?: string) =>
  defineQuery({ queryKey: [...taskCommentsKey(taskId), cursor ?? null], call: ({ signal }) => api.listComments(taskId, { cursor }, signal) });

export const addCommentMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: [...tasksScopes.all(), 'comments', 'create'], call: ({ taskId, input, idempotencyKey }: { taskId: string; input: CommentCreateInput; idempotencyKey?: string }) => api.addComment(taskId, input, false, undefined, idempotencyKey) });

export const editCommentMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: [...tasksScopes.all(), 'comments', 'edit'], call: ({ id, version, input }: { id: string; version: number; input: CommentEditInput }) => api.editComment(id, input, versionTag(version)) });

export const deleteCommentMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: [...tasksScopes.all(), 'comments', 'delete'], call: ({ id, version }: { id: string; version: number }) => api.deleteComment(id, versionTag(version)) });

export const taskQuery = (api: ApiClient, idOrRef: string) =>
  defineQuery({ queryKey: tasksScopes.detail(idOrRef), call: ({ signal }) => api.getTask(idOrRef, signal) });

export const tasksQueries = (api: ApiClient, idsOrRefs: readonly string[]) => ({
  queries: idsOrRefs.map((idOrRef) => taskQuery(api, idOrRef)),
});

type AuditWireEvent = z.infer<typeof auditEventWireSchema>;

interface TaskAuditFeed {
  events: AuditWireEvent[];
  lastSeq: string | null;
  hasMore: boolean;
  olderDropped: boolean;
}

export interface TaskAuditHistory {
  items: AuditWireEvent[];
  hasMore: boolean;
  olderDropped: boolean;
}

const AUDIT_PAGES_PER_READ = 10;
const AUDIT_TASK_EVENTS_HELD = 5000;

/**
 * The audit API has no entity filter (a server follow-up in PRD §16.3), so task history comes
 * from one shared feed of task events per session: each read scans at most a page budget of the log
 * and every later read continues after the last `seq` it holds, keeping only the newest task events.
 */
const taskAuditFeedQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: auditScopes.taskFeed(),
    gcTime: Number.POSITIVE_INFINITY,
    call: async ({ client, queryKey, signal }) => {
      const held = client.getQueryData<TaskAuditFeed>(queryKey) ?? { events: [], lastSeq: null, hasMore: false, olderDropped: false };
      const after = held.lastSeq === null ? undefined : encodeAuditCursor(held.lastSeq);
      const pages = await collectPages((cursor) => api.listAudit({ cursor: cursor ?? after, limit: PAGE_LIMIT_MAX }, signal), AUDIT_PAGES_PER_READ);
      if (!pages.ok) return pages;
      const fresh = pages.value.items;
      const events = [...held.events, ...fresh.filter((event) => event.entityType === 'task')];
      const dropped = Math.max(0, events.length - AUDIT_TASK_EVENTS_HELD);
      return ok({
        events: events.slice(dropped),
        lastSeq: fresh.at(-1)?.seq ?? held.lastSeq,
        hasMore: pages.value.nextCursor !== null,
        olderDropped: held.olderDropped || dropped > 0,
      });
    },
  });

/** A task's history is a view of the shared feed, dropped as soon as nothing shows it, so the feed's cap bounds every event held. */
export const taskAuditQuery = (api: ApiClient, taskId: string) =>
  defineQuery({
    queryKey: auditScopes.task(taskId),
    gcTime: 0,
    call: async ({ client }) => {
      const feed = await client.fetchQuery(taskAuditFeedQuery(api));
      return ok<TaskAuditHistory>({ items: feed.events.filter((event) => event.entityId === taskId), hasMore: feed.hasMore, olderDropped: feed.olderDropped });
    },
  });

export const auditInvalidates = () => ({ queryKey: auditScopes.all() });

export const updateTaskMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'update'],
    call: ({ id, version, input }: { id: string; version: number; input: TaskUpdateInput }) => api.updateTask(id, input, versionTag(version)),
  });

export const taskCommentsInvalidates = (taskId: string) => ({ queryKey: taskCommentsKey(taskId) });

export const taskRelationsQuery = (api: ApiClient, id: string) =>
  defineQuery({ queryKey: tasksScopes.relationList(id), call: ({ signal }) => api.listTaskRelations(id, signal) });

export const addTaskRelationMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: [...tasksScopes.relations(), 'add'], call: async ({ id, ref, kind }: { id: string; ref: string; kind: TaskRelationCreateInput['kind'] }) => {
    const task = await api.getTask(ref);
    return task.ok ? api.addTaskRelation(id, { kind, taskId: task.value.task.id }) : err(task.error);
  } });

export const deleteTaskRelationMutation = (api: ApiClient) =>
  defineMutation({ mutationKey: [...tasksScopes.relations(), 'delete'], call: ({ id, relationId }: { id: string; relationId: string }) => api.deleteTaskRelation(id, relationId) });

export const taskRelationWriteInvalidates = (): { queryKey: QueryKey }[] => [{ queryKey: tasksScopes.all() }, ...rollupInvalidates()];

export const setTaskEpicMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'epic'],
    call: ({ taskId, epicId }: { taskId: string; epicId: string | null }) => api.updateTask(taskId, { epicId }),
  });

export const completeTaskMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'complete'],
    call: ({ taskId, version }: { taskId: string; version?: number }) => api.completeTask(taskId, {}, version === undefined ? undefined : versionTag(version)),
  });

export const reopenTaskMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'reopen'],
    call: ({ taskId, version }: { taskId: string; version?: number }) => api.reopenTask(taskId, {}, version === undefined ? undefined : versionTag(version)),
  });

export const deleteTaskMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'delete'],
    call: ({ taskId, version }: { taskId: string; version?: number }) => api.deleteTask(taskId, version === undefined ? undefined : versionTag(version)),
  });

export const restoreTaskMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'restore'],
    call: ({ taskId, version }: { taskId: string; version?: number }) => api.restoreTask(taskId, version === undefined ? undefined : versionTag(version)),
  });

export const revertAuditMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...auditScopes.all(), 'revert'],
    call: ({ eventId }: { eventId: string }) => api.revertAudit(eventId),
  });

/** A task write can move an epic's progress and a project's open count, so it refreshes task lists, every epic read and the project counts. */
export const taskWriteInvalidates = (): { queryKey: QueryKey }[] => [{ queryKey: tasksScopes.all() }, { queryKey: epicsScopes.all() }, projectCountsInvalidates(), ...rollupInvalidates()];

const CHANGE_SCOPES: ReadonlyMap<string, readonly QueryKey[]> = new Map<string, readonly QueryKey[]>([
  ['task', [tasksScopes.all(), epicsScopes.all(), projectListKey, overviewScopes.all(), portfolioScopes.all()]],
  ['comment', [tasksScopes.all()]],
  ['task_relation', [tasksScopes.all(), overviewScopes.all(), portfolioScopes.all()]],
  ['epic', [epicsScopes.all(), tasksScopes.all(), overviewScopes.all(), portfolioScopes.all()]],
  ['label', [labelsScopes.all(), tasksScopes.all()]],
  ['project', [projectListKey, statusesScopes.all(), sectionsScopes.all(), tasksScopes.all(), epicsScopes.all(), overviewScopes.all(), portfolioScopes.all()]],
  ['status', [statusesScopes.all(), tasksScopes.all(), projectListKey, epicsScopes.all(), overviewScopes.all(), portfolioScopes.all()]],
  ['section', [sectionsScopes.all(), tasksScopes.all()]],
  ['work_log', [workLogsScopes.all(), overviewScopes.all(), portfolioScopes.all()]],
  ['actor', [workspaceKey, meScopes.all(), tasksScopes.all()]],
  ['workspace', [workspaceKey, meScopes.all(), tenantsScopes.all()]],
]);

export const liveResetInvalidates = (): { queryKey: QueryKey }[] => [{ queryKey: [] }];

export const changeInvalidates = (entityType: string): { queryKey: QueryKey }[] => {
  const scopes = CHANGE_SCOPES.get(entityType);
  return scopes === undefined ? liveResetInvalidates() : [...scopes, auditScopes.all()].map((queryKey) => ({ queryKey }));
};

export const liveInvalidates = (entityTypes: readonly string[] | 'all'): { queryKey: QueryKey }[] => {
  const filters = entityTypes === 'all' ? [] : entityTypes.flatMap(changeInvalidates);
  if (entityTypes === 'all' || filters.some((filter) => filter.queryKey.length === 0)) return liveResetInvalidates();
  return [...new Map(filters.map((filter) => [JSON.stringify(filter.queryKey), filter])).values()];
};

export const epicsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: epicsScopes.lists(),
    call: ({ signal }) => collectPages((cursor) => api.listEpics({ cursor, limit: PAGE_LIMIT_MAX }, signal)),
  });

export const epicQuery = (api: ApiClient, idOrRef: string) =>
  defineQuery({
    queryKey: epicsScopes.detail(idOrRef),
    call: ({ signal }) => api.getEpic(idOrRef, signal),
  });

export const createEpicMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...epicsScopes.all(), 'create'],
    call: (input: EpicCreateInput) => api.createEpic(input),
  });

export const updateEpicMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...epicsScopes.all(), 'update'],
    call: ({ id, version, input }: { id: string; version: number; input: EpicUpdateInput }) => api.updateEpic(id, input, versionTag(version)),
  });

export type EpicIntent = 'start' | 'complete' | 'cancel' | 'reopen';

export const transitionEpicMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...epicsScopes.all(), 'transition'],
    call: ({ id, version, intent, openTasks }: { id: string; version: number; intent: EpicIntent; openTasks?: EpicCloseInput['openTasks'] }) => {
      const ifMatch = versionTag(version);
      const close: EpicCloseInput = openTasks === undefined ? {} : { openTasks };
      switch (intent) {
        case 'start': return api.startEpic(id, ifMatch);
        case 'complete': return api.completeEpic(id, close, ifMatch);
        case 'cancel': return api.cancelEpic(id, close, ifMatch);
        case 'reopen': return api.reopenEpic(id, ifMatch);
      }
    },
  });

export const deleteEpicMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...epicsScopes.all(), 'delete'],
    call: ({ id, version }: { id: string; version: number }) => api.deleteEpic(id, versionTag(version)),
  });

export const restoreEpicMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...epicsScopes.all(), 'restore'],
    call: ({ id }: { id: string }) => api.restoreEpic(id),
  });

export const epicsInvalidates = (): { queryKey: QueryKey }[] => [{ queryKey: epicsScopes.all() }, ...rollupInvalidates()];

/** An epic write can link or unlink tasks, so it refreshes every epic read and every task list. */
export const epicWriteInvalidates = (): { queryKey: QueryKey }[] => [{ queryKey: epicsScopes.all() }, { queryKey: tasksScopes.lists() }, ...rollupInvalidates()];

export const addTaskMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'create'],
    call: (input: TaskCreateInput) => api.addTask(input),
  });

export const addTaskInvalidates = (): { queryKey: QueryKey }[] => [{ queryKey: tasksScopes.lists() }, ...rollupInvalidates()];

export const cardsQuery = (api: ApiClient, board: BoardId = 'personal') =>
  defineQuery({
    queryKey: cardsScopes.list(board),
    call: ({ signal }) => api.listCards(board, signal),
  });

export const addCardMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...cardsScopes.all(), 'create'],
    call: (input: NewCard) => api.addCard(input),
  });

export const moveCardMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...cardsScopes.all(), 'move'],
    call: (input: CardMove) => api.moveCard(input),
  });

/** Both card writes reorder the board, so both invalidate the list scope. */
export const cardsInvalidates = () => ({ queryKey: cardsScopes.lists() });

export const membersQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: membersScopes.lists(),
    call: ({ signal }) => api.listMembers(signal),
  });

export const ensureMemberMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...membersScopes.all(), 'ensure'],
    call: (input: MemberEnsureInput) => api.ensureMember(input),
  });

/** The invalidation filter `ensureMemberMutation` applies after it settles. */
export const ensureMemberInvalidates = () => ({ queryKey: membersScopes.lists() });

export const staffQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: staffScopes.lists(),
    call: ({ signal }) => api.listStaff(signal),
  });

export const grantStaffMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...staffScopes.all(), 'grant'],
    call: (input: StaffGrantInput) => api.grantStaff(input),
  });

export const revokeStaffMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...staffScopes.all(), 'revoke'],
    call: (input: StaffRevokeInput) => api.revokeStaff(input),
  });

/** Both staff writes change the roster, so both invalidate the staff list scope. */
export const staffInvalidates = () => ({ queryKey: staffScopes.lists() });

export const domainsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: domainsScopes.lists(),
    call: ({ signal }) => api.listDomains(signal),
  });

export const addDomainMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...domainsScopes.all(), 'add'],
    call: (input: DomainAddInput) => api.addDomain(input),
  });

export const checkDomainMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...domainsScopes.all(), 'check'],
    call: (input: DomainCheckInput) => api.checkDomain(input),
  });

export const removeDomainMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...domainsScopes.all(), 'remove'],
    call: (input: DomainRemoveInput) => api.removeDomain(input),
  });

/** Every domain write changes the roster, so all invalidate the domain list scope. */
export const domainsInvalidates = () => ({ queryKey: domainsScopes.lists() });

export const oauthGrantsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: oauthGrantsScopes.lists(),
    call: async ({ signal }): Promise<ReadResult<{ items: OAuthGrantWire[] } | null>> => {
      const result = await api.listOAuthGrants(signal);
      return !result.ok && result.error.code === 'not_found' ? ok(null) : result;
    },
  });

export const revokeOAuthGrantMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...oauthGrantsScopes.all(), 'revoke'],
    call: (id: string) => api.revokeOAuthGrant(id),
  });

export const oauthGrantsInvalidates = () => ({ queryKey: oauthGrantsScopes.lists() });

/** @public */
export const tokensScopes = {
  all: () => ['tokens'] as const,
  lists: () => ['tokens', 'list'] as const,
};

export const tokensQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tokensScopes.lists(),
    call: ({ signal }) => api.listTokens(signal),
  });

export const createTokenMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tokensScopes.all(), 'create'],
    call: (input: ApiTokenCreateInput) => api.createToken(input),
  });

export const rotateTokenMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tokensScopes.all(), 'rotate'],
    call: ({ id, input }: { id: string; input: ApiTokenRotateInput }) => api.rotateToken(id, input),
  });

export const revokeTokenMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tokensScopes.all(), 'revoke'],
    call: ({ id, reason }: { id: string; reason?: string }) => api.revokeToken(id, reason === undefined ? {} : { reason }),
  });

export const tokensInvalidates = () => ({ queryKey: tokensScopes.lists() });

/**
 * Auth side effects are mutation descriptors over `AuthClientPort` like any
 * other action — never hand-rolled pending/error state around a port call.
 */
export const signUpMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-up'],
    call: (input: { name: string; email: string; password: string }) => auth.signUp(input),
  });

export const signInMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-in'],
    call: (input: { email: string; password: string }) => auth.signIn(input),
  });

export const signOutMutation = (auth: AuthClientPort): MutationDescriptor<void, void> =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'sign-out'],
    call: () => auth.signOut(),
  });

export const changePasswordMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'change-password'],
    call: (input: ChangePasswordInput) => auth.changePassword(input),
  });

export const requestMagicLinkMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'magic-link'],
    call: (input: MagicLinkRequest) => auth.requestMagicLink(input),
  });

export const sendVerificationEmailMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'verification-email'],
    call: (input: VerificationEmailRequest) => auth.sendVerificationEmail(input),
  });

export const requestPasswordResetMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'password-reset', 'request'],
    call: (input: PasswordResetRequest) => auth.requestPasswordReset(input),
  });

export const resetPasswordMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'password-reset', 'complete'],
    call: (input: PasswordResetCompletion) => auth.resetPassword(input),
  });

export const signInSocialMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'social'],
    call: (input: SocialSignInInput) => auth.signInSocial(input),
  });

export const signInUpstreamMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'upstream'],
    call: (input: UpstreamSignInInput) => auth.signInUpstream(input),
  });

export const enableTwoFactorMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'two-factor', 'enable'],
    call: (input: { password: string }) => auth.enableTwoFactor(input),
  });

export const verifyTotpMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'two-factor', 'verify'],
    call: (input: { code: string }) => auth.verifyTotp(input),
  });

export const verifyBackupCodeMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'two-factor', 'verify-backup'],
    call: (input: { code: string }) => auth.verifyBackupCode(input),
  });

export const disableTwoFactorMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...authScopes.all(), 'two-factor', 'disable'],
    call: (input: { password: string }) => auth.disableTwoFactor(input),
  });

/** US-028a passkeys: the roster is a read; register/remove/sign-in are commands. */
export const passkeysQuery = (auth: AuthClientPort) =>
  defineQuery({
    queryKey: passkeysScopes.all(),
    call: () => auth.listPasskeys(),
  });

export const registerPasskeyMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...passkeysScopes.all(), 'register'],
    call: (input: { name: string; password: string }) => auth.registerPasskey(input),
  });

export const removePasskeyMutation = (auth: AuthClientPort) =>
  defineMutation({
    mutationKey: [...passkeysScopes.all(), 'remove'],
    call: (input: { id: string; password: string }) => auth.removePasskey(input),
  });

export const signInPasskeyMutation = (auth: AuthClientPort): MutationDescriptor<AuthSessionResult, void> =>
  defineMutation({
    mutationKey: [...passkeysScopes.all(), 'sign-in'],
    call: () => auth.signInPasskey(),
  });
