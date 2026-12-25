import { appError, err, ok, type AppError, type Result } from '@taskoid/domain';

import type { FirstAccount, FirstAccountRequest, FirstAccountState, FirstAccountStore } from '../first-account-port.js';
import type { Clock, IdGenerator } from '../ports.js';
import { planWorkspaceProvision } from './provision-workspace.js';

export const FIRST_ACCOUNT_MARKER = 'first-account';

export interface FirstAccountOutcome {
  change: 'created' | 'unchanged';
  account: FirstAccount;
}

const refused = (reason: 'account_exists' | 'workspace_exists' | 'unsettled'): Result<never, AppError> =>
  err(appError('conflict', 'The first account can only be created in an empty database', { reason }));

const isEmpty = (state: FirstAccountState): boolean => state.users === 0 && state.workspaces === 0;

const settledAccount = (request: FirstAccountRequest, state: FirstAccountState): Result<FirstAccount, AppError> => {
  if (state.users === 1 && state.provisioned?.email === request.email) return ok(state.provisioned);
  if (state.users > 0) return refused('account_exists');
  return refused(state.workspaces > 0 ? 'workspace_exists' : 'unsettled');
};

export const createFirstAccount = async (
  request: FirstAccountRequest,
  { store, ids, clock }: { store: FirstAccountStore; ids: IdGenerator; clock: Clock },
): Promise<Result<FirstAccountOutcome, AppError>> => {
  const before = await store.read(FIRST_ACCOUNT_MARKER);
  if (!isEmpty(before)) {
    const existing = settledAccount(request, before);
    return existing.ok ? ok({ change: 'unchanged', account: existing.value }) : existing;
  }
  const user = { id: ids.nextId(), ...request };
  const plan = planWorkspaceProvision(user, { ids, clock });
  await store.createIfEmpty(user, { ...plan, request: { ...plan.request, requestId: FIRST_ACCOUNT_MARKER } });
  const settled = settledAccount(request, await store.read(FIRST_ACCOUNT_MARKER));
  if (!settled.ok) return settled;
  return ok({ change: settled.value.userId === user.id ? 'created' : 'unchanged', account: settled.value });
};
