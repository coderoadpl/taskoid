import {
  appError, encodePublicId, err, ok, validation, workspaceSchema, workspaceUpdateSchema,
  type WorkspaceUpdate,
} from '@taskoid/domain';
import { currentMeSchema, workspaceToWire } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { Clock, IdGenerator, WorkspaceRepository } from '../ports.js';
import { executePlan, type StoredResponse, type WriteRequest } from '../write.js';

const isWorkspaceConflict = (details: unknown) =>
  typeof details === 'object' && details !== null && 'reason' in details && details.reason === 'workspace_changed';

interface WorkspaceDeps { workspaces: WorkspaceRepository; ids: IdGenerator; clock: Clock }

export const getWorkspace = async (ctx: Ctx, deps: WorkspaceDeps) => {
  const scope = authorizeTenant(ctx, 'workspace:read');
  if (!scope.ok) return scope;
  const workspace = await deps.workspaces.find(scope.value);
  return workspace ? ok(workspaceToWire(workspace)) : err(appError('workspace_not_found', 'Workspace not found'));
};

export const getCurrentMe = async (ctx: Ctx, deps: WorkspaceDeps) => {
  const scope = authorizeTenant(ctx, 'workspace:read');
  if (!scope.ok) return scope;
  const workspace = await deps.workspaces.find(scope.value);
  const inbox = await deps.workspaces.findInbox(scope.value);
  const actor = ctx.identity.actor;
  if (!workspace || !inbox || (actor && actor.disabledAt !== null)) return err(appError('workspace_not_found', 'Workspace provisioning is incomplete'));
  return ok(currentMeSchema.parse({
    user: { id: encodePublicId('usr', ctx.identity.userId) ?? ctx.identity.userId },
    email: ctx.identity.email, name: ctx.identity.name, emailVerified: ctx.identity.emailVerified,
    actor: actor ? { id: encodePublicId('act', actor.id), kind: actor.kind, displayName: actor.displayName } : null,
    workspace: workspaceToWire(workspace), inboxProjectId: encodePublicId('prj', inbox.id), scopes: [],
  }));
};

export const updateWorkspace = async (
  ctx: Ctx, input: WorkspaceUpdate, deps: WorkspaceDeps, request: WriteRequest,
  serialize: (data: ReturnType<typeof workspaceToWire>) => StoredResponse,
) => {
  const scope = authorizeTenant(ctx, 'workspace:update');
  if (!scope.ok) return scope;
  if (!request.sessionId || ctx.identity.actor?.kind !== 'human' || ctx.identity.actor.disabledAt !== null) return err(appError('forbidden', 'Workspace settings require an active human session'));
  const parsed = workspaceUpdateSchema.safeParse(input);
  if (!parsed.success) return err(validation('Invalid workspace settings', parsed.error.flatten()));
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await deps.workspaces.find(scope.value);
    if (!before) return err(appError('workspace_not_found', 'Workspace not found'));
    const result = workspaceSchema.parse({ ...before,
      name: parsed.data.name ?? before.name, timezone: parsed.data.timezone ?? before.timezone,
      weekStart: parsed.data.weekStart ?? before.weekStart, locale: parsed.data.locale ?? before.locale,
    });
    const applied = await executePlan({ tenantId: scope.value, result, rows: [result], audit: [{
      id: deps.ids.nextId(), entityType: 'workspace', entityId: workspaceToWire(result).id, action: 'workspace.update',
      changes: (['name', 'timezone', 'weekStart', 'locale'] as const).flatMap((field) => {
        const after = parsed.data[field];
        return after === undefined ? [] : [{ field, before: before[field], after }];
      }),
    }] }, request, workspaceToWire, serialize, (plan) => deps.workspaces.applyUpdate(plan, parsed.data, before));
    if (applied.ok || applied.error.code !== 'conflict' || !isWorkspaceConflict(applied.error.details)) return applied;
  }
  return err(appError('conflict', 'Workspace settings are changing; retry the request'));
};
