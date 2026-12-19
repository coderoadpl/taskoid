import { context, trace } from '@opentelemetry/api';

import { createBetterAuthClientAdapter } from '@taskoid/auth-client';
import { PAGE_LIMIT_MAX, changesPageSchema, type LiveEvent, type PortfolioQuery, type WorkLogsQuery } from '@taskoid/contract';
import {
  addDomainMutation,
  addTodoInvalidates,
  addTodoMutation,
  cardsInvalidates,
  cardsQuery,
  checkDomainMutation,
  changePasswordMutation,
  configQuery,
  createApiClient,
  createOwnWrites,
  createTenantMutation,
  createTokenMutation,
  disableTwoFactorMutation,
  domainsInvalidates,
  domainsQuery,
  enableTwoFactorMutation,
  ensureMemberInvalidates,
  ensureMemberMutation,
  grantStaffMutation,
  healthQuery,
  meInvalidates,
  membersQuery,
  meQuery,
  oauthGrantsInvalidates,
  oauthGrantsQuery,
  passkeysInvalidates,
  passkeysQuery,
  registerPasskeyMutation,
  removeDomainMutation,
  removePasskeyMutation,
  revokeOAuthGrantMutation,
  requestMagicLinkMutation,
  requestPasswordResetMutation,
  resetPasswordMutation,
  sendVerificationEmailMutation,
  signInPasskeyMutation,
  tenantsInvalidates,
  revokeStaffMutation,
  revokeTokenMutation,
  rotateTokenMutation,
  tokensInvalidates,
  tokensQuery,
  signInMutation,
  signInSocialMutation,
  signInUpstreamMutation,
  signOutMutation,
  signUpMutation,
  staffInvalidates,
  staffQuery,
  tenantsQuery,
  todosQuery,
  tasksQuery,
  tasksByDayQuery,
  boardTasksQuery,
  projectStatusesQuery,
  projectsStatusesQueries,
  labelsQuery,
  sectionsQuery,
  quickAddPreviewMutation,
  quickAddCreateMutation,
  taskCommentsQuery,
  addCommentMutation,
  auditInvalidates,
  deleteCommentMutation,
  editCommentMutation,
  taskAuditQuery,
  taskCommentsInvalidates,
  taskQuery,
  tasksQueries,
  updateTaskMutation,
  taskRelationsQuery,
  addTaskRelationMutation,
  deleteTaskRelationMutation,
  taskRelationWriteInvalidates,
  projectsQuery,
  workspaceQuery,
  addTaskMutation,
  addTaskInvalidates,
  completeTaskMutation,
  createEpicMutation,
  currentMeQuery,
  deleteEpicMutation,
  epicQuery,
  epicsQuery,
  epicTasksQuery,
  epicWriteInvalidates,
  epicsInvalidates,
  reopenTaskMutation,
  deleteTaskMutation,
  restoreTaskMutation,
  revertAuditMutation,
  setTaskEpicMutation,
  taskWriteInvalidates,
  transitionEpicMutation,
  updateEpicMutation,
  ApiError,
  unwrap,
  openLiveStream,
  type TaskDayFilter,
  type TasksPageFilter,
  verifyBackupCodeMutation,
  verifyTotpMutation,
  archiveProjectMutation,
  createProjectMutation,
  deleteProjectMutation,
  overviewInvalidates,
  overviewQuery,
  portfolioInvalidates,
  portfolioQuery,
  projectWriteInvalidates,
  projectsInvalidates,
  taskWorkLogsQuery,
  unarchiveProjectMutation,
  updateProjectMutation,
  workLogsInvalidates,
  workLogsQuery,
} from '@taskoid/client';

/**
 * W3C `traceparent` for the active span, formatted from the OTel facade so FE→BE
 * trace unification is a one-place binding here. Absent (clean no-op) whenever
 * no tracing context is active — the SDK-free default on both deploy targets.
 */
const traceparent = (): string | undefined => {
  const spanContext = trace.getSpanContext(context.active());
  if (!spanContext) return undefined;
  const flags = spanContext.traceFlags.toString(16).padStart(2, '0');
  return `00-${spanContext.traceId}-${spanContext.spanId}-${flags}`;
};

/** Same-origin: the SPA is always served from the tenant's own domain. */
export const ownWrites = createOwnWrites(() => Date.now());
const apiClient = createApiClient({ baseUrl: '', fetchImpl: ownWrites.fetch, traceparent, headers: () => ({ 'Taskoid-Source': 'web' }) });
const authClient = createBetterAuthClientAdapter('');

/**
 * The one binding site. Core/client action factories are bound to their
 * transport (ApiClient, AuthClientPort) exactly once here; features import
 * these ready actions and never see a client, a port or an adapter.
 */
export const actions = {
  config: configQuery(apiClient),
  health: healthQuery(apiClient),
  me: meQuery(apiClient),
  meInvalidates,
  tenants: tenantsQuery(apiClient),
  tenantsInvalidates,
  createTenant: createTenantMutation(apiClient),
  todos: todosQuery(apiClient),
  tasks: (cursor?: string, filter?: TasksPageFilter) => tasksQuery(apiClient, cursor, filter),
  tasksByDay: (filter: TaskDayFilter) => tasksByDayQuery(apiClient, filter),
  boardTasks: (projectId: string | undefined) => boardTasksQuery(apiClient, projectId),
  projectStatuses: (projectId: string) => projectStatusesQuery(apiClient, projectId),
  statusesOfProjects: (projectIds: readonly string[]) => projectsStatusesQueries(apiClient, projectIds),
  labels: labelsQuery(apiClient),
  sections: (projectId: string) => sectionsQuery(apiClient, projectId),
  quickAddPreview: quickAddPreviewMutation(apiClient),
  quickAddCreate: quickAddCreateMutation(apiClient),
  comments: (taskId: string, cursor?: string) => taskCommentsQuery(apiClient, taskId, cursor),
  addComment: addCommentMutation(apiClient),
  editComment: editCommentMutation(apiClient),
  deleteComment: deleteCommentMutation(apiClient),
  taskCommentsInvalidates,
  task: (idOrRef: string) => taskQuery(apiClient, idOrRef),
  readTaskForCommand: async (idOrRef: string) => unwrap(await apiClient.getTask(idOrRef)).task,
  tasksByRef: (idsOrRefs: readonly string[]) => tasksQueries(apiClient, idsOrRefs),
  taskAudit: (taskId: string) => taskAuditQuery(apiClient, taskId),
  auditInvalidates,
  updateTask: updateTaskMutation(apiClient),
  taskRelations: (id: string) => taskRelationsQuery(apiClient, id),
  addTaskRelation: addTaskRelationMutation(apiClient),
  deleteTaskRelation: deleteTaskRelationMutation(apiClient),
  taskRelationWriteInvalidates,
  completeTask: completeTaskMutation(apiClient),
  reopenTask: reopenTaskMutation(apiClient),
  deleteTask: deleteTaskMutation(apiClient),
  restoreTask: restoreTaskMutation(apiClient),
  revertAudit: revertAuditMutation(apiClient),
  setTaskEpic: setTaskEpicMutation(apiClient),
  taskWriteInvalidates,
  currentMe: currentMeQuery(apiClient),
  epics: epicsQuery(apiClient),
  epic: (idOrRef: string) => epicQuery(apiClient, idOrRef),
  epicTasks: (epicId: string) => epicTasksQuery(apiClient, epicId),
  createEpic: createEpicMutation(apiClient),
  updateEpic: updateEpicMutation(apiClient),
  transitionEpic: transitionEpicMutation(apiClient),
  deleteEpic: deleteEpicMutation(apiClient),
  epicWriteInvalidates,
  epicsInvalidates,
  projects: projectsQuery(apiClient),
  projectsInvalidates,
  createProject: createProjectMutation(apiClient),
  updateProject: updateProjectMutation(apiClient),
  archiveProject: archiveProjectMutation(apiClient),
  unarchiveProject: unarchiveProjectMutation(apiClient),
  deleteProject: deleteProjectMutation(apiClient),
  projectWriteInvalidates,
  overview: overviewQuery(apiClient),
  overviewInvalidates,
  portfolio: (query: PortfolioQuery) => portfolioQuery(apiClient, query),
  portfolioInvalidates,
  taskWorkLogs: (taskId: string) => taskWorkLogsQuery(apiClient, taskId),
  workLogs: (query: WorkLogsQuery) => workLogsQuery(apiClient, query),
  workLogsInvalidates,
  workspace: workspaceQuery(apiClient),
  addTask: addTaskMutation(apiClient),
  addTaskInvalidates,
  addTodo: addTodoMutation(apiClient),
  addTodoInvalidates,
  members: membersQuery(apiClient),
  ensureMember: ensureMemberMutation(apiClient),
  ensureMemberInvalidates,
  staff: staffQuery(apiClient),
  grantStaff: grantStaffMutation(apiClient),
  revokeStaff: revokeStaffMutation(apiClient),
  staffInvalidates,
  domains: domainsQuery(apiClient),
  addDomain: addDomainMutation(apiClient),
  checkDomain: checkDomainMutation(apiClient),
  removeDomain: removeDomainMutation(apiClient),
  domainsInvalidates,
  oauthGrants: oauthGrantsQuery(apiClient),
  revokeOAuthGrant: revokeOAuthGrantMutation(apiClient),
  oauthGrantsInvalidates,
  tokens: tokensQuery(apiClient),
  createToken: createTokenMutation(apiClient),
  rotateToken: rotateTokenMutation(apiClient),
  revokeToken: revokeTokenMutation(apiClient),
  tokensInvalidates,
  board: cardsQuery(apiClient),
  teamBoard: cardsQuery(apiClient, 'team'),
  boardInvalidates: cardsInvalidates,
  signUp: signUpMutation(authClient),
  signIn: signInMutation(authClient),
  signOut: signOutMutation(authClient),
  changePassword: changePasswordMutation(authClient),
  requestMagicLink: requestMagicLinkMutation(authClient),
  requestPasswordReset: requestPasswordResetMutation(authClient),
  resetPassword: resetPasswordMutation(authClient),
  sendVerificationEmail: sendVerificationEmailMutation(authClient),
  signInSocial: signInSocialMutation(authClient),
  signInUpstream: signInUpstreamMutation(authClient),
  enableTwoFactor: enableTwoFactorMutation(authClient),
  verifyTotp: verifyTotpMutation(authClient),
  verifyBackupCode: verifyBackupCodeMutation(authClient),
  disableTwoFactor: disableTwoFactorMutation(authClient),
  passkeys: passkeysQuery(authClient),
  passkeysInvalidates,
  registerPasskey: registerPasskeyMutation(authClient),
  removePasskey: removePasskeyMutation(authClient),
  signInPasskey: signInPasskeyMutation(authClient),
};

/**
 * The board island's optimistic store persists each edit through this gateway.
 * It maps the typed API client's `Result` to the store's ok/error verdict; the
 * store never sees HTTP, a `Result` or an `AppError`. The shape is validated
 * structurally where `core/board` consumes it (api.ts must not import a feature).
 */
const toGatewayResult = (
  result: Awaited<ReturnType<typeof apiClient.addCard>>,
): { ok: true } | { ok: false; error: string } =>
  result.ok ? { ok: true } : { ok: false, error: result.error.detail };

export const boardGateway = {
  addCard: (input: { title: string; column: string }) =>
    apiClient.addCard(input).then(toGatewayResult),
  moveCard: (input: { cardId: string; toColumn: string; toIndex: number }) =>
    apiClient.moveCard(input).then(toGatewayResult),
};

/**
 * The team island's gateway — identical plumbing to `boardGateway`, but every
 * write is scoped to the team board (`board: 'team'`) so the server enforces the
 * team column set and its transition table. The island's optimistic store gates
 * moves through the domain oracle first; this gateway only persists the survivors.
 */
export const teamBoardGateway = {
  addCard: (input: { title: string; column: string }) =>
    apiClient.addCard({ ...input, board: 'team' }).then(toGatewayResult),
  moveCard: (input: { cardId: string; toColumn: string; toIndex: number }) =>
    apiClient.moveCard({ ...input, board: 'team' }).then(toGatewayResult),
};

export const epicsGateway = {
  restoreEpic: (input: { id: string }) =>
    apiClient.restoreEpic(input.id).then((result) => (result.ok ? { ok: true as const } : { ok: false as const, error: new ApiError(result.error) })),
};

export const inspectorGateway = {
  addComment: (input: { taskId: string; body: string; idempotencyKey: string }) =>
    apiClient.addComment(input.taskId, { body: input.body }, false, undefined, input.idempotencyKey)
      .then((result) => (result.ok ? { ok: true as const } : { ok: false as const, error: new ApiError(result.error) })),
};

const STALE_VERSION_CODES: ReadonlySet<string> = new Set(['precondition_failed', 'conflict']);

export const taskBoardGateway = {
  moveTask: async (input: { taskId: string; statusId: string; position: { after?: string; before?: string }; version: number }) => {
    const result = await apiClient.updateTask(input.taskId, { statusId: input.statusId, position: input.position }, `"${input.version}"`);
    if (!result.ok) return { ok: false as const, error: new ApiError(result.error), retryable: !STALE_VERSION_CODES.has(result.error.code) };
    if ('dryRun' in result.value) return { ok: false as const, error: null };
    return { ok: true as const, version: result.value.task.version, wipExceeded: (result.value.warnings ?? []).some((warning) => warning.code === 'wip_exceeded') };
  },
};

const ACCESS_LOST_CODES: ReadonlySet<string> = new Set(['unauthorized', 'forbidden', 'workspace_not_found']);
const expiredCursorSchema = changesPageSchema.pick({ nextSeq: true });

export const liveGateway = {
  open: (since: string | null, handlers: { onEvent(event: LiveEvent): void; onError(state: 'retrying' | 'closed'): void }) =>
    openLiveStream({ baseUrl: '', since: since ?? undefined }, handlers),
  poll: async (since: string | null) => {
    const result = await apiClient.listChanges(since === null ? {} : { since, limit: PAGE_LIMIT_MAX });
    if (result.ok) return { kind: 'ok' as const, ...result.value };
    if (ACCESS_LOST_CODES.has(result.error.code)) return { kind: 'denied' as const };
    const expired = result.error.code === 'cursor_expired' ? expiredCursorSchema.safeParse(result.error.details) : null;
    return expired?.success === true ? { kind: 'expired' as const, seq: expired.data.nextSeq } : { kind: 'failed' as const };
  },
};
