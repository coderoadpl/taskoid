import { defaultStatuses, normalizeSlug, truncateName, encodePublicId, ok, type Actor, type Inbox, type Workspace } from '@taskoid/domain';
import type { Clock, IdGenerator, WorkspaceRepository, ProvisionRow, PlannedProvision } from '../ports.js';
import type { ChangeSet, WriteRequest } from '../write.js';

export const planWorkspaceProvision = (
  user: { id: string; name: string; email: string },
  deps: { ids: IdGenerator; clock: Clock; baseDomain?: string },
  existing?: { tenant: { id: string; slug: string; name: string; createdAt: string }; ownerGrant: { id: string } },
  caller?: Pick<WriteRequest, 'requestId' | 'sessionId' | 'source' | 'host'>,
): PlannedProvision => {
  const tenantId = existing?.tenant.id ?? `personal-${user.id}`;
  const id = deps.ids.nextId();
  const displayName = user.name.trim() || user.email.split('@')[0] || 'Workspace';
  const base = normalizeSlug(displayName).slice(0, 24).replace(/-+$/, '') || 'workspace';
  const workspace: Workspace = {
    id, tenantId, slug: existing?.tenant.slug ?? `${base}-${id.replaceAll('-', '')}`, name: existing?.tenant.name ?? truncateName(displayName),
    timezone: 'UTC', weekStart: 1, locale: 'en', createdAt: existing?.tenant.createdAt ?? deps.clock.nowIso(),
  };
  const actor: Actor = {
    id: deps.ids.nextId(), tenantId, kind: 'human', displayName: truncateName(displayName),
    userId: user.id, agentKind: null, hostLabel: null, color: 'gray', disabledAt: null,
  };
  const inbox: Inbox = { id: deps.ids.nextId(), tenantId, key: 'INB', name: 'Inbox' };
  const statuses = defaultStatuses(inbox.id, tenantId, deps.clock.nowIso(), () => deps.ids.nextId());
  const rows = [workspace, actor, inbox, ...statuses];
  const plan: ChangeSet<ProvisionRow> = {
    tenantId, result: workspace, rows, audit: [
      { id: deps.ids.nextId(), entityType: 'workspace', entityId: encodePublicId('wsp', workspace.id) ?? '', action: 'workspace.create', changes: [{ field: 'name', before: null, after: workspace.name }] },
      { id: deps.ids.nextId(), entityType: 'actor', entityId: encodePublicId('act', actor.id) ?? '', action: 'actor.create', changes: [{ field: 'displayName', before: null, after: actor.displayName }] },
      { id: deps.ids.nextId(), entityType: 'project', entityId: encodePublicId('prj', inbox.id) ?? '', action: 'project.create', changes: [{ field: 'isInbox', before: null, after: true }] },
      ...statuses.map((status) => ({ id: deps.ids.nextId(), entityType: 'status', entityId: encodePublicId('sts', status.id) ?? '', action: 'status.create', changes: [{ field: 'name', before: null, after: status.name }] })),
    ],
  };
  const request: WriteRequest = {
    actorUserId: user.id, actorId: actor.id, principal: `system:workspace:${user.id}`, requestId: deps.ids.nextId(),
    source: 'system', host: null, sessionId: null, idempotencyKey: existing ? null : 'personal-workspace',
    requestHash: `personal-workspace:${user.id}`, dryRun: false,
    ...(caller ? { ...caller, principal: `user:${user.id}` } : {}),
  };
  return { ...plan, request, managedDomain: deps.baseDomain ? `${workspace.slug}.${deps.baseDomain}` : null, personalUserId: existing ? null : user.id, ownerGrantId: existing?.ownerGrant.id ?? actor.id, response: {
    status: 200, headers: {}, body: JSON.stringify({ tenantId }),
  } };
};

export const provisionWorkspace = async (
  user: { id: string; name: string; email: string },
  deps: { workspaces: WorkspaceRepository; ids: IdGenerator; clock: Clock; baseDomain?: string },
) => {
  const tenantId = `personal-${user.id}`;
  if (await deps.workspaces.find(tenantId)) return ok({ response: { status: 200, headers: {}, body: JSON.stringify({ tenantId }) }, replayed: true });
  return deps.workspaces.applyProvision(planWorkspaceProvision(user, deps));
};
