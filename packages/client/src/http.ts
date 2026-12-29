import type { projectsListQuerySchema, projectChildrenQuerySchema, projectCreateInputSchema, projectUpdateInputSchema, statusCreateInputSchema, statusUpdateInputSchema, statusDeleteInputSchema, sectionCreateInputSchema, sectionUpdateInputSchema, emptyProjectInputSchema } from '@taskoid/contract';
import { type z } from 'zod';

import {
  API_ROUTES,
  type CommentCreateInput, type CommentEditInput,
  type EpicBatchInput, type ImportedAuditInput, type EpicCloseInput, type EpicCreateInput, type EpicListQuery, type EpicUpdateInput,
  type TasksFilter, type TrashQuery, type TaskBulkRequest, type QuickAddInput, type TaskCreateInput, type TaskUpdateInput, type TaskIntentInput, labelWriteOutputSchema, labelWireSchema, labelsListOutputSchema,
  currentMeSchema, workspaceWireSchema, workspaceWriteOutputSchema,
  auditPageSchema,
  tailscaleWriteAttributionSchema,
  openApiDocumentSchema,
  authConfigOutputSchema,
  cardCreateOutputSchema,
  cardMoveOutputSchema,
  cardsListOutputSchema,
  domainAddOutputSchema,
  domainCheckOutputSchema,
  domainListOutputSchema,
  domainRemoveOutputSchema,
  looseEnvelopeSchema,
  problemSchema,
  toProblem,
  type Problem,
  healthLiveOutputSchema,
  healthOutputSchema,
  healthReadyOutputSchema,
  memberEnsureOutputSchema,
  memberExportOutputSchema,
  memberListOutputSchema,
  memberRemoveOutputSchema,
  memberUpdateOutputSchema,
  meOutputSchema,
  PUBLIC_API_ROUTES,
  publicTenantDiscoveryOutputSchema,
  publicTenantDiscoveryPath,
  publicTenantProfileOutputSchema,
  publicTenantProfilePath,
  staffGrantOutputSchema,
  staffListOutputSchema,
  staffRevokeOutputSchema,
  tenantCreateOutputSchema,
  tenantListOutputSchema,
  todoCreateOutputSchema,
  todoListOutputSchema,
  tasksListOutputSchema,
  taskCreateOutputSchema, taskGetOutputSchema,
  pageQueryString,
  type DomainAddInput,
  type DomainCheckInput,
  type DomainRemoveInput,
  type HttpMethod,
  type MemberEnsureInput,
  type MemberRemoveInput,
  type MemberUpdateInput,
  type PageQuery,
  type ChangesQuery,
  type ReadMethod,
  type StaffGrantInput,
  type StaffRevokeInput,
  type TenantCreateInput,
  type TaskRelationCreateInput,
  type AgentFeedQuery, type OverviewQuery, type WorkLogEventInput, type WorkLogGetQuery, type WorkLogsQuery, type WorkLogUpdateInput, type WorkLogUpsertInput,
  type WriteMethod,
} from '@taskoid/contract';
import {
  appError,
  err,
  internal,
  validation,
  ok,
  type WorkspaceUpdate,
  type AppError,
  type ErrorCode,
  type BoardId,
  type CardMove,
  type NewCard,
  type NewTodo,
  type NewLabel,
  type Result,
} from '@taskoid/domain';

declare const HTTP_METHOD_BRAND: unique symbol;

/**
 * Phantom read/write tag on a call's result, driven by the contract's HTTP
 * method. Optional and never assigned at runtime (zero cost, no `as`): a plain
 * `Result` is assignable, yet a `'GET'`-tagged result is not assignable to a
 * `'POST'`-tagged one, so `defineQuery`/`defineMutation` can reject mismatches.
 */
type Branded<T, M extends HttpMethod> = T & { readonly [HTTP_METHOD_BRAND]?: M; readonly idempotentReplayed?: boolean };
export type ReadResult<T> = Branded<Result<T, AppError>, ReadMethod>;
export type WriteResult<T> = Branded<Result<T, AppError>, WriteMethod>;

export interface ApiClientOptions {
  /** '' for same-origin (web); absolute URL for CLI and other clients. */
  baseUrl: string;
  fetchImpl?: typeof fetch;
  /** Extra headers per request: Authorization bearer token, X-Tenant, ... */
  headers?: () => Record<string, string>;
  writeAttribution?: Partial<z.input<typeof tailscaleWriteAttributionSchema>>;
  /**
   * W3C `traceparent` for the currently active span, or `undefined` when no
   * trace is active. Injected header-provider (bound in the composition root)
   * rather than an in-core OTel dependency: keeps `core/client` framework- and
   * SDK-free and makes propagation trivially testable by passing a stub.
   */
  traceparent?: () => string | undefined;
}

const withAttribution = (headers: Record<string, string>, attribution?: z.output<typeof tailscaleWriteAttributionSchema>): HeadersInit => {
  if (attribution === undefined) return headers;
  const result = new Headers(headers);
  result.set('Taskoid-Actor', attribution.actor);
  result.set('Taskoid-Host', attribution.host);
  result.set('Taskoid-Session', attribution.session);
  return result;
};

const STATUS_ERROR_CODES: ReadonlyMap<number, ErrorCode> = new Map<number, ErrorCode>([
  [400, 'validation'], [401, 'unauthorized'], [402, 'quota_exceeded'], [403, 'forbidden'], [404, 'not_found'], [408, 'unavailable'], [409, 'conflict'],
  [410, 'cursor_expired'], [412, 'precondition_failed'], [413, 'payload_too_large'], [422, 'validation'], [429, 'rate_limited'], [500, 'internal'],
]);
const statusErrorCode = (status: number): ErrorCode => STATUS_ERROR_CODES.get(status) ?? (status >= 500 ? 'unavailable' : 'validation');

const request = async <S extends z.ZodTypeAny, M extends HttpMethod>(
  options: ApiClientOptions,
  method: M,
  path: string,
  outputSchema: S,
  body?: unknown,
  signal?: AbortSignal,
  responseShape: 'envelope' | 'raw' = 'envelope',
): Promise<Branded<Result<z.output<S>, ClientError>, M>> => {
  const localProblem = (error: AppError): ClientError => ({
    ...toProblem(error, { instance: path, requestId: `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}` }),
    message: error.message,
  });
  const localError = (message: string) => localProblem(internal(message));
  const httpError = (status: number, message: string): ClientError => ({
    ...localProblem(appError(statusErrorCode(status), message, { httpStatus: status })),
    status,
  });
  const failure = (answered: Response, message: string): ClientError =>
    (answered.ok
      ? localProblem(appError('internal', message, { httpStatus: answered.status }))
      : httpError(answered.status, message));
  const attribution = method === 'GET' || options.writeAttribution === undefined
    ? undefined : tailscaleWriteAttributionSchema.safeParse(options.writeAttribution);
  if (attribution && !attribution.success) {
    const invalid = attribution.error.issues.map(({ path: [field] }) => String(field)).join(', ');
    return err(localProblem(validation(`Tailscale writes require valid attribution (missing or invalid: ${invalid})`)));
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const traceparent = options.traceparent?.();
  let response: Response;
  try {
    const headers = {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(traceparent === undefined ? {} : { traceparent }),
      ...options.headers?.(),
    };
    response = await fetchImpl(`${options.baseUrl}${path}`, {
      method,
      headers: withAttribution(headers, attribution?.data),
      body: body === undefined ? null : JSON.stringify(body),
      credentials: 'include',
      signal: signal ?? null,
    });
  } catch (cause) {
    return err(localProblem(appError('internal', `Network error calling ${path}: ${String(cause)}`, { transport: 'network' })));
  }

  let rawText: string;
  try {
    rawText = await response.text();
  } catch (cause) {
    return err(localProblem(appError('internal', `Network error reading ${path}: ${String(cause)}`, { transport: 'network' })));
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return err(failure(response, `Non-JSON response from ${path} (HTTP ${String(response.status)})`));
  }

  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() === 'application/problem+json') {
    const problem = problemSchema.safeParse(payload);
    if (response.ok) return err(localError(`Invalid problem response from ${path}`));
    if (!problem.success || problem.data.status !== response.status) {
      return err(httpError(response.status, `Invalid problem response from ${path} (HTTP ${String(response.status)})`));
    }
    return err({ ...problem.data, message: problem.data.detail });
  }

  if (!response.ok) {
    return err(httpError(response.status, `Response from ${path} is not application/problem+json (HTTP ${String(response.status)})`));
  }

  if (responseShape === 'raw') {
    const data = outputSchema.safeParse(payload);
    if (!data.success) return err(localError(`Response data from ${path} does not match the contract`));
    return ok(data.data);
  }

  const envelope = looseEnvelopeSchema.safeParse(payload);
  if (!envelope.success) {
    return err(localError(`Response from ${path} does not match the contract envelope`));
  }
  if (!envelope.data.ok) {
    return err(localError(`Response from ${path} is not application/problem+json`));
  }

  const data = outputSchema.safeParse(envelope.data.data);
  if (!data.success) {
    return err(localError(`Response data from ${path} does not match the contract`));
  }
  return { ...ok(data.data), ...(response.headers.get('Idempotent-Replayed') === 'true' ? { idempotentReplayed: true } : {}) };
};

const withIfMatch = (options: ApiClientOptions, ifMatch: string | undefined): ApiClientOptions => ifMatch === undefined ? options
  : { ...options, headers: () => ({ ...options.headers?.(), 'If-Match': ifMatch }) };
const withIdempotencyKey = (options: ApiClientOptions, key: string | undefined): ApiClientOptions => key === undefined ? options
  : { ...options, headers: () => ({ ...options.headers?.(), 'Idempotency-Key': key }) };
const versionedPath = (path: string, id: string, dryRun: boolean) => path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : '');

interface WriteCall { ifMatch?: string | undefined; dryRun?: boolean | undefined; idempotencyKey?: string | undefined; signal?: AbortSignal | undefined }
const writeOptions = (options: ApiClientOptions, call: WriteCall) => withIdempotencyKey(withIfMatch(options, call.ifMatch), call.idempotencyKey);
const workLogPath = (path: string, params: Record<string, string>, dryRun = false) =>
  path.replace(/:([A-Za-z]+)/g, (_, key: string) => encodeURIComponent(params[key] ?? '')) + (dryRun ? '?dryRun=true' : '');

const catalogQueryString = (query: Record<string, unknown>): string => {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const encoded = params.toString();
  return encoded ? '?' + encoded : '';
};

/** The single typed gateway to the API. No client ever hand-writes HTTP. */
export const createApiClient = (options: ApiClientOptions) => ({
  projects: (query: z.input<typeof projectsListQuerySchema> = {}, signal?: AbortSignal) => request(options, API_ROUTES.projects.method, API_ROUTES.projects.path + catalogQueryString(query), API_ROUTES.projects.contract.output, undefined, signal),
  projectGet: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.projectGet.method, API_ROUTES.projectGet.path.replace(':id', encodeURIComponent(id)), API_ROUTES.projectGet.contract.output, undefined, signal),
  projectCreate: (input: z.input<typeof projectCreateInputSchema>, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.projectCreate.method, API_ROUTES.projectCreate.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.projectCreate.contract.output, input, signal),
  projectUpdate: (id: string, input: z.input<typeof projectUpdateInputSchema>, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.projectUpdate.method, versionedPath(API_ROUTES.projectUpdate.path, id, dryRun), API_ROUTES.projectUpdate.contract.output, input, signal),
  projectDelete: (id: string, input: z.input<typeof emptyProjectInputSchema> = {}, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.projectDelete.method, API_ROUTES.projectDelete.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.projectDelete.contract.output, input, signal),
  projectRestore: (id: string, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.projectRestore.method, API_ROUTES.projectRestore.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.projectRestore.contract.output, {}, signal),
  projectArchive: (id: string, input: z.input<typeof emptyProjectInputSchema> = {}, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.projectArchive.method, API_ROUTES.projectArchive.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.projectArchive.contract.output, input, signal),
  projectUnarchive: (id: string, input: z.input<typeof emptyProjectInputSchema> = {}, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.projectUnarchive.method, API_ROUTES.projectUnarchive.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.projectUnarchive.contract.output, input, signal),
  statuses: (query: z.input<typeof projectChildrenQuerySchema>, signal?: AbortSignal) => request(options, API_ROUTES.statuses.method, API_ROUTES.statuses.path + catalogQueryString(query), API_ROUTES.statuses.contract.output, undefined, signal),
  statusGet: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.statusGet.method, API_ROUTES.statusGet.path.replace(':id', encodeURIComponent(id)), API_ROUTES.statusGet.contract.output, undefined, signal),
  statusCreate: (input: z.input<typeof statusCreateInputSchema>, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.statusCreate.method, API_ROUTES.statusCreate.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.statusCreate.contract.output, input, signal),
  statusUpdate: (id: string, input: z.input<typeof statusUpdateInputSchema>, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.statusUpdate.method, API_ROUTES.statusUpdate.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.statusUpdate.contract.output, input, signal),
  statusDelete: (id: string, input: z.input<typeof statusDeleteInputSchema> = {}, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.statusDelete.method, API_ROUTES.statusDelete.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.statusDelete.contract.output, input, signal),
  sections: (query: z.input<typeof projectChildrenQuerySchema>, signal?: AbortSignal) => request(options, API_ROUTES.sections.method, API_ROUTES.sections.path + catalogQueryString(query), API_ROUTES.sections.contract.output, undefined, signal),
  sectionGet: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.sectionGet.method, API_ROUTES.sectionGet.path.replace(':id', encodeURIComponent(id)), API_ROUTES.sectionGet.contract.output, undefined, signal),
  sectionCreate: (input: z.input<typeof sectionCreateInputSchema>, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.sectionCreate.method, API_ROUTES.sectionCreate.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.sectionCreate.contract.output, input, signal),
  sectionUpdate: (id: string, input: z.input<typeof sectionUpdateInputSchema>, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.sectionUpdate.method, API_ROUTES.sectionUpdate.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.sectionUpdate.contract.output, input, signal),
  sectionDelete: (id: string, input: z.input<typeof emptyProjectInputSchema> = {}, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.sectionDelete.method, API_ROUTES.sectionDelete.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.sectionDelete.contract.output, input, signal),
  sectionArchive: (id: string, input: z.input<typeof emptyProjectInputSchema> = {}, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.sectionArchive.method, API_ROUTES.sectionArchive.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.sectionArchive.contract.output, input, signal),
  openapi: (signal?: AbortSignal) =>
    request(options, API_ROUTES.openapi.method, API_ROUTES.openapi.path, openApiDocumentSchema, undefined, signal, 'raw'),
  health: (signal?: AbortSignal) =>
    request(options, API_ROUTES.health.method, API_ROUTES.health.path, healthOutputSchema, undefined, signal),
  healthLive: (signal?: AbortSignal) =>
    request(options, API_ROUTES.healthLive.method, API_ROUTES.healthLive.path, healthLiveOutputSchema, undefined, signal),
  healthReady: (signal?: AbortSignal) =>
    request(options, API_ROUTES.healthReady.method, API_ROUTES.healthReady.path, healthReadyOutputSchema, undefined, signal),
  config: (signal?: AbortSignal) =>
    request(options, API_ROUTES.config.method, API_ROUTES.config.path, authConfigOutputSchema, undefined, signal),
  currentMe: (signal?: AbortSignal) => request(options, API_ROUTES.currentMe.method, API_ROUTES.currentMe.path, currentMeSchema, undefined, signal),
  workspace: (signal?: AbortSignal) => request(options, API_ROUTES.workspace.method, API_ROUTES.workspace.path, workspaceWireSchema, undefined, signal),
  updateWorkspace: (input: WorkspaceUpdate, signal?: AbortSignal, dryRun = false) => request(options, API_ROUTES.workspaceUpdate.method, API_ROUTES.workspaceUpdate.path + (dryRun ? '?dryRun=true' : ''), workspaceWriteOutputSchema, input, signal),
  me: (signal?: AbortSignal) =>
    request(options, API_ROUTES.me.method, API_ROUTES.me.path, meOutputSchema, undefined, signal),
  listTenants: (signal?: AbortSignal) =>
    request(options, API_ROUTES.tenants.method, API_ROUTES.tenants.path, tenantListOutputSchema, undefined, signal),
  createTenant: (input: TenantCreateInput, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tenantsCreate.method,
      API_ROUTES.tenantsCreate.path,
      tenantCreateOutputSchema,
      input,
      signal,
    ),
  listTodos: (signal?: AbortSignal) =>
    request(options, API_ROUTES.todos.method, API_ROUTES.todos.path, todoListOutputSchema, undefined, signal),
  addTodo: (input: NewTodo, signal?: AbortSignal) =>
    request(options, API_ROUTES.todosCreate.method, API_ROUTES.todosCreate.path, todoCreateOutputSchema, input, signal),
  overview: (query: OverviewQuery = {}, signal?: AbortSignal) =>
    request(options, API_ROUTES.overview.method, API_ROUTES.overview.path + catalogQueryString(query), API_ROUTES.overview.contract.output, undefined, signal),
  agentFeed: (query: AgentFeedQuery = {}, signal?: AbortSignal) =>
    request(options, API_ROUTES.agentFeed.method, API_ROUTES.agentFeed.path + catalogQueryString(query), API_ROUTES.agentFeed.contract.output, undefined, signal),
  portfolio: (query: z.input<typeof API_ROUTES.portfolio.contract.query>, signal?: AbortSignal) =>
    request(options, API_ROUTES.portfolio.method, API_ROUTES.portfolio.path + catalogQueryString(query), API_ROUTES.portfolio.contract.output, undefined, signal),
  getSyncSnapshot: (signal?: AbortSignal) =>
    request(options, API_ROUTES.syncSnapshot.method, API_ROUTES.syncSnapshot.path, API_ROUTES.syncSnapshot.contract.output, undefined, signal),
  listChanges: (query: ChangesQuery = {}, signal?: AbortSignal) =>
    request(options, API_ROUTES.changes.method, API_ROUTES.changes.path + catalogQueryString(query), API_ROUTES.changes.contract.output, undefined, signal),
  listAudit: (query: PageQuery = {}, signal?: AbortSignal) =>
    request(options, API_ROUTES.audit.method, API_ROUTES.audit.path + pageQueryString(query), auditPageSchema, undefined, signal),
  updateTask: (id: string, input: TaskUpdateInput, ifMatch?: string, signal?: AbortSignal, dryRun = false, idempotencyKey?: string) => request(withIdempotencyKey(withIfMatch(options, ifMatch), idempotencyKey), API_ROUTES.taskUpdate.method, versionedPath(API_ROUTES.taskUpdate.path, id, dryRun), API_ROUTES.taskUpdate.contract.output, input, signal),
  completeTask: (id: string, input: TaskIntentInput, ifMatch?: string, signal?: AbortSignal, dryRun = false) => request({ ...options, headers: () => ({ ...options.headers?.(), ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }) }) }, API_ROUTES.taskComplete.method, API_ROUTES.taskComplete.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.taskComplete.contract.output, input, signal),
  cancelTask: (id: string, input: TaskIntentInput, ifMatch?: string, signal?: AbortSignal, dryRun = false) => request({ ...options, headers: () => ({ ...options.headers?.(), ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }) }) }, API_ROUTES.taskCancel.method, API_ROUTES.taskCancel.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.taskCancel.contract.output, input, signal),
  reopenTask: (id: string, input: TaskIntentInput, ifMatch?: string, signal?: AbortSignal, dryRun = false) => request({ ...options, headers: () => ({ ...options.headers?.(), ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }) }) }, API_ROUTES.taskReopen.method, API_ROUTES.taskReopen.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.taskReopen.contract.output, input, signal),
  getTask: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.taskGet.method, API_ROUTES.taskGet.path.replace(':id', encodeURIComponent(id)), taskGetOutputSchema, undefined, signal),
  listComments: (taskId: string, query: PageQuery = {}, signal?: AbortSignal) => request(options, API_ROUTES.taskComments.method, versionedPath(API_ROUTES.taskComments.path, taskId, false) + pageQueryString(query), API_ROUTES.taskComments.contract.output, undefined, signal),
  addComment: (taskId: string, input: CommentCreateInput, dryRun = false, signal?: AbortSignal, idempotencyKey?: string) => request(withIdempotencyKey(options, idempotencyKey), API_ROUTES.commentCreate.method, versionedPath(API_ROUTES.commentCreate.path, taskId, dryRun), API_ROUTES.commentCreate.contract.output, input, signal),
  importAuditEvents: (taskId: string, input: ImportedAuditInput, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.taskImportedAuditEvents.method, versionedPath(API_ROUTES.taskImportedAuditEvents.path, taskId, call.dryRun ?? false), API_ROUTES.taskImportedAuditEvents.contract.output, input, call.signal),
  editComment: (id: string, input: CommentEditInput, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.commentUpdate.method, versionedPath(API_ROUTES.commentUpdate.path, id, dryRun), API_ROUTES.commentUpdate.contract.output, input, signal),
  deleteComment: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.commentDelete.method, versionedPath(API_ROUTES.commentDelete.path, id, dryRun), API_ROUTES.commentDelete.contract.output, {}, signal),
  restoreComment: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.commentRestore.method, versionedPath(API_ROUTES.commentRestore.path, id, dryRun), API_ROUTES.commentRestore.contract.output, {}, signal),
  listTaskRelations: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.taskRelations.method, API_ROUTES.taskRelations.path.replace(':id', encodeURIComponent(id)), API_ROUTES.taskRelations.contract.output, undefined, signal),
  addTaskRelation: (id: string, input: TaskRelationCreateInput, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.taskRelationCreate.method, API_ROUTES.taskRelationCreate.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.taskRelationCreate.contract.output, input, signal),
  deleteTaskRelation: (id: string, relationId: string, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.taskRelationDelete.method, API_ROUTES.taskRelationDelete.path.replace(':id', encodeURIComponent(id)).replace(':relationId', encodeURIComponent(relationId)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.taskRelationDelete.contract.output, undefined, signal),
  listLabels: (query: PageQuery = {}, signal?: AbortSignal) => request(options, API_ROUTES.labels.method, API_ROUTES.labels.path + pageQueryString(query), labelsListOutputSchema, undefined, signal),
  getLabel: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.labelGet.method, API_ROUTES.labelGet.path.replace(':id', encodeURIComponent(id)), labelWireSchema, undefined, signal),
  addLabel: (input: NewLabel, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.labelCreate.method, API_ROUTES.labelCreate.path + (dryRun ? '?dryRun=true' : ''), labelWriteOutputSchema, input, signal),
  updateLabel: (id: string, input: { name?: string | undefined; color?: string | undefined }, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.labelUpdate.method, API_ROUTES.labelUpdate.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), labelWriteOutputSchema, input, signal),
  restoreLabel: (id: string, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.labelRestore.method, API_ROUTES.labelRestore.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.labelRestore.contract.output, {}, signal),
  deleteTask: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request({ ...options, headers: () => ({ ...options.headers?.(), ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }) }) }, API_ROUTES.taskDelete.method, API_ROUTES.taskDelete.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.taskDelete.contract.output, {}, signal),
  restoreTask: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request({ ...options, headers: () => ({ ...options.headers?.(), ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }) }) }, API_ROUTES.taskRestore.method, API_ROUTES.taskRestore.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.taskRestore.contract.output, {}, signal),
  quickAddTask: (input: QuickAddInput, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.tasksQuick.method, API_ROUTES.tasksQuick.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.tasksQuick.contract.output, input, signal),
  bulkTasks: (input: TaskBulkRequest, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.tasksBulk.method, API_ROUTES.tasksBulk.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.tasksBulk.contract.output, input, signal),
  listEpics: (query: EpicListQuery = {}, signal?: AbortSignal) => request(options, API_ROUTES.epics.method, API_ROUTES.epics.path + catalogQueryString(query), API_ROUTES.epics.contract.output, undefined, signal),
  getEpic: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.epicGet.method, API_ROUTES.epicGet.path.replace(':id', encodeURIComponent(id)), API_ROUTES.epicGet.contract.output, undefined, signal),
  createEpic: (input: EpicCreateInput, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.epicCreate.method, API_ROUTES.epicCreate.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.epicCreate.contract.output, input, signal),
  commitEpicBatch: (input: EpicBatchInput, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.epicBatch.method, API_ROUTES.epicBatch.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.epicBatch.contract.output, input, signal),
  updateEpic: (id: string, input: EpicUpdateInput, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.epicUpdate.method, versionedPath(API_ROUTES.epicUpdate.path, id, dryRun), API_ROUTES.epicUpdate.contract.output, input, signal),
  deleteEpic: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.epicDelete.method, versionedPath(API_ROUTES.epicDelete.path, id, dryRun), API_ROUTES.epicDelete.contract.output, {}, signal),
  startEpic: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.epicStart.method, versionedPath(API_ROUTES.epicStart.path, id, dryRun), API_ROUTES.epicStart.contract.output, {}, signal),
  completeEpic: (id: string, input: EpicCloseInput = {}, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.epicComplete.method, versionedPath(API_ROUTES.epicComplete.path, id, dryRun), API_ROUTES.epicComplete.contract.output, input, signal),
  cancelEpic: (id: string, input: EpicCloseInput = {}, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.epicCancel.method, versionedPath(API_ROUTES.epicCancel.path, id, dryRun), API_ROUTES.epicCancel.contract.output, input, signal),
  reopenEpic: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.epicReopen.method, versionedPath(API_ROUTES.epicReopen.path, id, dryRun), API_ROUTES.epicReopen.contract.output, {}, signal),
  restoreEpic: (id: string, ifMatch?: string, dryRun = false, signal?: AbortSignal) => request(withIfMatch(options, ifMatch), API_ROUTES.epicRestore.method, versionedPath(API_ROUTES.epicRestore.path, id, dryRun), API_ROUTES.epicRestore.contract.output, {}, signal),
  listWorkLogs: (query: WorkLogsQuery = {}, signal?: AbortSignal) => request(options, API_ROUTES.workLogs.method, API_ROUTES.workLogs.path + catalogQueryString(query), API_ROUTES.workLogs.contract.output, undefined, signal),
  getWorkLog: (id: string, signal?: AbortSignal, query: WorkLogGetQuery = {}) => request(options, API_ROUTES.workLogGet.method, workLogPath(API_ROUTES.workLogGet.path, { id }) + catalogQueryString(query), API_ROUTES.workLogGet.contract.output, undefined, signal),
  upsertWorkLog: (agentKind: string, nativeSessionId: string, input: WorkLogUpsertInput, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.workLogUpsert.method, workLogPath(API_ROUTES.workLogUpsert.path, { agentKind, id: nativeSessionId }, call.dryRun), API_ROUTES.workLogUpsert.contract.output, input, call.signal),
  updateWorkLog: (id: string, input: WorkLogUpdateInput, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.workLogUpdate.method, workLogPath(API_ROUTES.workLogUpdate.path, { id }, call.dryRun), API_ROUTES.workLogUpdate.contract.output, input, call.signal),
  linkWorkLogTask: (id: string, taskId: string, input: { relation?: 'primary' | 'supporting' | 'review' } = {}, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.workLogLinkTask.method, workLogPath(API_ROUTES.workLogLinkTask.path, { id, taskId }, call.dryRun), API_ROUTES.workLogLinkTask.contract.output, input, call.signal),
  addWorkLogEvent: (id: string, input: WorkLogEventInput, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.workLogEvent.method, workLogPath(API_ROUTES.workLogEvent.path, { id }, call.dryRun), API_ROUTES.workLogEvent.contract.output, input, call.signal),
  routeWorkLog: (id: string, projectId: string | null, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.workLogRoute.method, workLogPath(API_ROUTES.workLogRoute.path, { id }, call.dryRun), API_ROUTES.workLogRoute.contract.output, { projectId }, call.signal),
  linkWorkLogThread: (id: string, url: string, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.workLogLinkThread.method, workLogPath(API_ROUTES.workLogLinkThread.path, { id }, call.dryRun), API_ROUTES.workLogLinkThread.contract.output, { url }, call.signal),
  listTokens: (signal?: AbortSignal) => request(options, API_ROUTES.tokens.method, API_ROUTES.tokens.path, API_ROUTES.tokens.contract.output, undefined, signal),
  createToken: (input: z.input<typeof API_ROUTES.tokenCreate.contract.input>, signal?: AbortSignal) => request(options, API_ROUTES.tokenCreate.method, API_ROUTES.tokenCreate.path, API_ROUTES.tokenCreate.contract.output, input, signal),
  selfIssueToken: (input: z.input<typeof API_ROUTES.tokenSelfIssue.contract.input>, signal?: AbortSignal) => request(options, API_ROUTES.tokenSelfIssue.method, API_ROUTES.tokenSelfIssue.path, API_ROUTES.tokenSelfIssue.contract.output, input, signal),
  rotateToken: (id: string, input: z.input<typeof API_ROUTES.tokenRotate.contract.input> = {}, signal?: AbortSignal) => request(options, API_ROUTES.tokenRotate.method, workLogPath(API_ROUTES.tokenRotate.path, { id }), API_ROUTES.tokenRotate.contract.output, input, signal),
  revokeToken: (id: string, input: z.input<typeof API_ROUTES.tokenRevoke.contract.input> = {}, signal?: AbortSignal) => request(options, API_ROUTES.tokenRevoke.method, workLogPath(API_ROUTES.tokenRevoke.path, { id }), API_ROUTES.tokenRevoke.contract.output, input, signal),
  listOAuthGrants: (signal?: AbortSignal) => request(options, API_ROUTES.oauthGrants.method, API_ROUTES.oauthGrants.path, API_ROUTES.oauthGrants.contract.output, undefined, signal),
  revokeOAuthGrant: (id: string, signal?: AbortSignal) => request(options, API_ROUTES.oauthGrantRevoke.method, workLogPath(API_ROUTES.oauthGrantRevoke.path, { id }), API_ROUTES.oauthGrantRevoke.contract.output, undefined, signal),
  listT3HostMappings: (signal?: AbortSignal) => request(options, API_ROUTES.t3HostMappings.method, API_ROUTES.t3HostMappings.path, API_ROUTES.t3HostMappings.contract.output, undefined, signal),
  mapT3Host: (host: string, environmentId: string, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.t3HostMappingPut.method, workLogPath(API_ROUTES.t3HostMappingPut.path, { id: host }, call.dryRun), API_ROUTES.t3HostMappingPut.contract.output, { environmentId }, call.signal),
  unmapT3Host: (host: string, call: WriteCall = {}) => request(writeOptions(options, call), API_ROUTES.t3HostMappingDelete.method, workLogPath(API_ROUTES.t3HostMappingDelete.path, { id: host }, call.dryRun), API_ROUTES.t3HostMappingDelete.contract.output, {}, call.signal),
  listTrash: (query: TrashQuery = {}, signal?: AbortSignal) => request(options, API_ROUTES.trash.method, API_ROUTES.trash.path + catalogQueryString(query), API_ROUTES.trash.contract.output, undefined, signal),
  revertAudit: (id: string, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.auditRevert.method, API_ROUTES.auditRevert.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), API_ROUTES.auditRevert.contract.output, {}, signal),
  deleteLabel: (id: string, dryRun = false, signal?: AbortSignal) => request(options, API_ROUTES.labelDelete.method, API_ROUTES.labelDelete.path.replace(':id', encodeURIComponent(id)) + (dryRun ? '?dryRun=true' : ''), labelWriteOutputSchema, {}, signal),
  listTasks: (query: TasksFilter = {}, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.tasks.method,
      `${API_ROUTES.tasks.path}${catalogQueryString(query)}`,
      tasksListOutputSchema,
      undefined,
      signal,
    ),
  addTask: (input: TaskCreateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.tasksCreate.method, API_ROUTES.tasksCreate.path, taskCreateOutputSchema, input, signal),
  createTask: (input: TaskCreateInput, dryRun = false, signal?: AbortSignal) =>
    request(options, API_ROUTES.tasksCreate.method, API_ROUTES.tasksCreate.path + (dryRun ? '?dryRun=true' : ''), API_ROUTES.tasksCreate.contract.output, input, signal),
  listCards: (board: BoardId = 'personal', signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.cards.method,
      `${API_ROUTES.cards.path}?board=${encodeURIComponent(board)}`,
      cardsListOutputSchema,
      undefined,
      signal,
    ),
  addCard: (input: NewCard, signal?: AbortSignal) =>
    request(options, API_ROUTES.cardsCreate.method, API_ROUTES.cardsCreate.path, cardCreateOutputSchema, input, signal),
  moveCard: (input: CardMove, signal?: AbortSignal) =>
    request(options, API_ROUTES.cardsMove.method, API_ROUTES.cardsMove.path, cardMoveOutputSchema, input, signal),
  listMembers: (signal?: AbortSignal) =>
    request(options, API_ROUTES.members.method, API_ROUTES.members.path, memberListOutputSchema, undefined, signal),
  ensureMember: (input: MemberEnsureInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.membersEnsure.method, API_ROUTES.membersEnsure.path, memberEnsureOutputSchema, input, signal),
  updateMember: (input: MemberUpdateInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.membersUpdate.method, API_ROUTES.membersUpdate.path, memberUpdateOutputSchema, input, signal),
  removeMember: (input: MemberRemoveInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.membersRemove.method, API_ROUTES.membersRemove.path, memberRemoveOutputSchema, input, signal),
  exportMember: (id: string, signal?: AbortSignal) =>
    request(
      options,
      API_ROUTES.membersExport.method,
      `${API_ROUTES.membersExport.path}?id=${encodeURIComponent(id)}`,
      memberExportOutputSchema,
      undefined,
      signal,
    ),
  listStaff: (signal?: AbortSignal) =>
    request(options, API_ROUTES.staff.method, API_ROUTES.staff.path, staffListOutputSchema, undefined, signal),
  grantStaff: (input: StaffGrantInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.staffGrant.method, API_ROUTES.staffGrant.path, staffGrantOutputSchema, input, signal),
  revokeStaff: (input: StaffRevokeInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.staffRevoke.method, API_ROUTES.staffRevoke.path, staffRevokeOutputSchema, input, signal),
  listDomains: (signal?: AbortSignal) =>
    request(options, API_ROUTES.domains.method, API_ROUTES.domains.path, domainListOutputSchema, undefined, signal),
  addDomain: (input: DomainAddInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.domainsAdd.method, API_ROUTES.domainsAdd.path, domainAddOutputSchema, input, signal),
  checkDomain: (input: DomainCheckInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.domainsCheck.method, API_ROUTES.domainsCheck.path, domainCheckOutputSchema, input, signal),
  removeDomain: (input: DomainRemoveInput, signal?: AbortSignal) =>
    request(options, API_ROUTES.domainsRemove.method, API_ROUTES.domainsRemove.path, domainRemoveOutputSchema, input, signal),
  publicTenantDiscovery: (slug: string, signal?: AbortSignal) =>
    request(
      options,
      PUBLIC_API_ROUTES.tenantDiscovery.method,
      publicTenantDiscoveryPath(slug),
      publicTenantDiscoveryOutputSchema,
      undefined,
      signal,
    ),
  publicTenantProfile: (slug: string, version: string, signal?: AbortSignal) =>
    request(
      options,
      PUBLIC_API_ROUTES.tenantProfile.method,
      publicTenantProfilePath(slug, version),
      publicTenantProfileOutputSchema,
      undefined,
      signal,
    ),
});

export type ApiClient = ReturnType<typeof createApiClient>;

/** For TanStack Query: converts a Result into value-or-throw at the query boundary. */
export const unwrap = <T>(result: Result<T, AppError>): T => {
  if (!result.ok) throw new ApiError(result.error);
  return result.value;
};

export type ClientError = AppError & Problem;

export class ApiError extends Error {
  readonly appError: AppError;
  readonly code: AppError['code'];
  readonly detail: string;
  readonly requestId: string | undefined;
  readonly details: unknown;

  constructor(appError: AppError) {
    const problem = problemSchema.safeParse(appError);
    const detail = problem.success ? problem.data.detail : appError.message;
    super(detail);
    this.code = appError.code;
    this.detail = detail;
    this.requestId = problem.success ? problem.data.requestId : undefined;
    this.details = appError.details;
    this.name = 'ApiError';
    this.appError = appError;
  }
}
