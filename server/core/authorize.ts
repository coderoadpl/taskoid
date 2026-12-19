import {
  allowsProject,
  appError,
  decide,
  err,
  forbidden,
  ok,
  workspaceNotFound,
  type ApiTokenScope,
  type AppError,
  type Capability,
  type Result,
} from '@taskoid/domain';

import type { Ctx } from './context.js';

/**
 * The authorization predicate every use-case runs before touching a repository.
 * Naming a `capability` is required, so a new use-case cannot compile without
 * declaring what it guards (the type-level nudge). What is NOT type-forced: a
 * use-case that never calls this helper at all still compiles — the predicate is
 * a discipline the tests and review enforce, not the compiler.
 */
export const authorize = (ctx: Ctx, capability: Capability): AppError | null => {
  const verdict = decide(ctx.identity, capability, ctx.tenantCreationMode);
  return verdict.allowed ? null : forbidden(verdict.reason);
};

/**
 * Tenant-scoped variant: authorize, then hand back the resolved `tenantId` so
 * repository calls narrow to a non-null tenant without a second guard. A denied
 * principal (including the tenant-less visitor, denied every tenant-scoped
 * capability) returns `forbidden`; an allowed-but-tenant-less identity — a role
 * carried without a resolved tenant, which real resolution never produces — is
 * refused with `workspace_not_found` rather than queried against a null tenant.
 */
export const authorizeTenant = (ctx: Ctx, capability: Capability, scope?: ApiTokenScope): Result<string, AppError> => {
  const denial = authorize(ctx, capability);
  if (denial) return err(denial);
  if (scope !== undefined && ctx.identity.scopes !== undefined && !ctx.identity.scopes.includes(scope)) {
    return err(appError('insufficient_scope', `The API token lacks the ${scope} scope`, { required: scope }));
  }
  return ctx.identity.tenantId === null
    ? err(workspaceNotFound('Select a tenant'))
    : ok(ctx.identity.tenantId);
};

export const isHumanWorkspaceOwner = (
  actor: Pick<NonNullable<Ctx['identity']['actor']>, 'kind'>,
  staffRole: Ctx['identity']['staffRole'],
): boolean => actor.kind === 'human' && staffRole === 'owner';

const RESOURCE_SCOPES: Partial<Record<Capability, string>> = {
  'epic:create': 'epics:write',
  'task:read': 'tasks:read', 'task:update': 'tasks:update',
  'comment:read': 'comments:read', 'comment:create': 'comments:create',
  'comment:update': 'comments:update', 'comment:delete': 'comments:delete',
  'change:read': 'changes:read',
  'worklog:read': 'worklogs:read', 'worklog:write': 'worklogs:write',
};
export const mayWithToken = (ctx: Ctx, capability: Capability): boolean => {
  const scope = RESOURCE_SCOPES[capability];
  const scoped = ctx.identity.scopes === undefined || scope === undefined || ctx.identity.scopes.includes(scope);
  return scoped && authorize(ctx, capability) === null;
};

export const mayOnProject = (ctx: Ctx, capability: Capability, projectId: string): boolean =>
  mayWithToken(ctx, capability) && allowsProject(ctx.identity.projectAccess, projectId);

export const listedTokenDenial = (ctx: Ctx, action: string): AppError | null =>
  ctx.identity.projectAccess?.mode === 'listed' ? forbidden(`A project-scoped token cannot ${action}`) : null;

export const reachesProject = (ctx: Ctx, projectId: string): boolean => allowsProject(ctx.identity.projectAccess, projectId);

export const mayOnUnresolvedProject = (ctx: Ctx, capability: Capability): boolean =>
  mayWithToken(ctx, capability) && ctx.identity.projectAccess?.mode !== 'listed';

export const commentReadProjectIds = (ctx: Ctx): readonly string[] | undefined => {
  if (!mayWithToken(ctx, 'task:read') || !mayWithToken(ctx, 'comment:read')) return [];
  const access = ctx.identity.projectAccess;
  return access?.mode === 'listed' ? access.projectIds : undefined;
};
