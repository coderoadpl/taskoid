import { ok } from '@taskoid/domain';
import type { WorkspaceRepository } from '../ports.js';

export const fakeWorkspaces = (): WorkspaceRepository => ({
  find: async () => null,
  findActor: async () => null,
  findInbox: async () => null,
  applyHumanActor: async (plan) => ok(plan.result),
  applyUpdate: async (plan) => ok({ response: plan.response, replayed: false }),
  applyProvision: async (plan) => ok({ response: plan.response, replayed: false }),
});
