import type { Actor } from '@taskoid/domain';
import { encodePublicId, truncateName, ok } from '@taskoid/domain';
import type { IdGenerator, WorkspaceRepository } from './ports.js';
import type { PlannedWrite } from './write.js';

export const planHumanActor = (
  tenantId: string, user: { userId: string; name: string }, ids: IdGenerator,
): PlannedWrite<Actor> => {
  const actor: Actor = {
    id: ids.nextId(), tenantId, kind: 'human', displayName: truncateName(user.name.trim() || user.userId),
    userId: user.userId, agentKind: null, hostLabel: null, color: 'gray', disabledAt: null,
  };
  return { tenantId, result: actor, rows: [actor], audit: [{
    id: ids.nextId(), entityType: 'actor', entityId: encodePublicId('act', actor.id) ?? '',
    action: 'actor.create', changes: [{ field: 'displayName', before: null, after: actor.displayName }],
  }], request: {
    actorId: actor.id, actorUserId: user.userId, principal: `system:human-actor:${user.userId}`,
    requestId: ids.nextId(), source: 'system', host: null, sessionId: null, dryRun: false,
    idempotencyKey: 'human-actor', requestHash: `human-actor:${user.userId}`,
  }, response: { status: 200, headers: {}, body: JSON.stringify(actor) } };
};

export const ensureHumanActor = async (
  tenantId: string, user: { userId: string; name: string }, deps: { workspaces: WorkspaceRepository; ids: IdGenerator },
) => {
  const existing = await deps.workspaces.findActor(tenantId, user.userId);
  return existing ? ok(existing) : deps.workspaces.applyHumanActor(planHumanActor(tenantId, user, deps.ids));
};
