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
  DomainAddInput,
  DomainCheckInput,
  DomainRemoveInput,
  MemberEnsureInput,
  StaffGrantInput,
  StaffRevokeInput,
  TenantCreateInput,
  TaskCreateInput,
} from '@taskoid/contract';
import { ok, type BoardId, type CardMove, type NewCard, type NewTodo } from '@taskoid/domain';
import { PAGE_LIMIT_MAX } from '@taskoid/contract';

import type {
  AuthClientPort,
  AuthSessionResult,
  ChangePasswordInput,
  MagicLinkRequest,
  PasswordResetCompletion,
  PasswordResetRequest,
  SocialSignInInput,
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

export const tasksScopes = {
  all: () => ['tasks'] as const,
  lists: () => ['tasks', 'list'] as const,
  page: (cursor?: string, projectId?: string) => ['tasks', 'list', cursor ?? null, ...(projectId === undefined ? [] : [projectId])] as const,
  openCounts: () => ['tasks', 'list', 'open-counts'] as const,
};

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

export const workspaceQuery = (api: ApiClient) =>
  defineQuery({ queryKey: ['workspace'], call: ({ signal }) => api.workspace(signal) });

export const projectsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: ['projects', 'all'],
    call: ({ signal }) => collectPages((cursor) => api.projects({ cursor, limit: PAGE_LIMIT_MAX }, signal)),
  });

export const openTaskCountsQuery = (api: ApiClient) =>
  defineQuery({
    queryKey: tasksScopes.openCounts(),
    call: async ({ signal }) => {
      const result = await collectPages((cursor) => api.listTasks({ cursor, limit: PAGE_LIMIT_MAX }, signal));
      if (!result.ok) return result;
      const counts: Record<string, number> = {};
      for (const task of result.value.items) {
        if (task.statusCategory !== 'completed' && task.statusCategory !== 'cancelled') {
          counts[task.projectId] = (counts[task.projectId] ?? 0) + 1;
        }
      }
      return ok(counts);
    },
  });

export const tasksQuery = (api: ApiClient, cursor?: string, projectId?: string) =>
  defineQuery({
    queryKey: tasksScopes.page(cursor, projectId),
    call: ({ signal }) => api.listTasks({ ...(cursor === undefined ? {} : { cursor }), ...(projectId === undefined ? {} : { projectId }) }, signal),
  });

export const addTaskMutation = (api: ApiClient) =>
  defineMutation({
    mutationKey: [...tasksScopes.all(), 'create'],
    call: (input: TaskCreateInput) => api.addTask(input),
  });

export const addTaskInvalidates = () => ({ queryKey: tasksScopes.lists() });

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
