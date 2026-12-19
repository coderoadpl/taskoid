import { appError, err, ok, type AppError, type Result } from '@taskoid/domain';

import type {
  UpstreamOwnerLinkChange,
  UpstreamOwnerLinkState,
  UpstreamOwnerLinkStore,
  UpstreamOwnerLinkTarget,
} from '../upstream-sign-in-port.js';

type MissingReason = 'user' | 'workspace';
type ConflictReason = 'workspace_owner' | 'subject_linked' | 'owner_linked' | 'host_attached' | 'unsettled';

const missing = (reason: MissingReason): Result<never, AppError> =>
  err(appError('not_found', 'The pinned owner target does not exist', { reason }));

const refused = (reason: ConflictReason): Result<never, AppError> =>
  err(appError('conflict', 'The pinned owner link conflicts with the stored state', { reason }));

const isSettled = (change: UpstreamOwnerLinkChange): boolean =>
  change.link === 'unchanged' && change.host === 'unchanged';

const hostChangeOf = (host: UpstreamOwnerLinkState['host']): UpstreamOwnerLinkChange['host'] => {
  if (host === null) return 'created';
  return host.verified ? 'unchanged' : 'verified';
};

const decide = (
  target: UpstreamOwnerLinkTarget,
  state: UpstreamOwnerLinkState,
): Result<{ tenantId: string; change: UpstreamOwnerLinkChange }, AppError> => {
  if (!state.userExists) return missing('user');
  if (state.tenantId === null) return missing('workspace');
  if (!state.ownsWorkspace) return refused('workspace_owner');
  if (state.subjectUserIds.some((userId) => userId !== target.userId)) return refused('subject_linked');
  if (state.ownerSubjects.some((subject) => subject !== target.subject)) return refused('owner_linked');
  if (state.host !== null && state.host.tenantId !== state.tenantId) return refused('host_attached');
  return ok({
    tenantId: state.tenantId,
    change: {
      link: state.subjectUserIds.includes(target.userId) ? 'unchanged' : 'created',
      host: hostChangeOf(state.host),
    },
  });
};

export const linkUpstreamOwner = async (
  target: UpstreamOwnerLinkTarget,
  { store }: { store: UpstreamOwnerLinkStore },
): Promise<Result<UpstreamOwnerLinkChange, AppError>> => {
  const decision = decide(target, await store.read(target));
  if (!decision.ok) return decision;
  const { tenantId, change } = decision.value;
  if (isSettled(change)) return ok(change);
  await store.apply(target, tenantId, change);
  const settled = decide(target, await store.read(target));
  if (!settled.ok) return settled;
  return isSettled(settled.value.change) ? ok(change) : refused('unsettled');
};
