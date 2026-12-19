import type { Member } from '@taskoid/domain';

import { ensureHumanActor } from '../actor-plan.js';
import type { Clock, MemberRepository, WorkspaceRepository, IdGenerator } from '../ports.js';

export interface BindMemberDeps {
  members: MemberRepository;
  workspaces: WorkspaceRepository;
  ids: IdGenerator;
  clock: Clock;
}

export interface BindMemberInput {
  tenantId: string;
  userId: string;
  email: string;
  emailVerified: boolean;
}

/**
 * US-026 member↔user binding. A member provisioned by `ensureMember` (a payment
 * webhook, staff) has a null `userId` until they first authenticate — via magic
 * link, social, or any method — into the tenant. This is the trigger: on the
 * first authenticated resolution where no member is yet bound to this account,
 * the (tenant, email) member row is claimed by binding its `userId` and stamping
 * `lastSeenAt`. It carries no capability — like tenant resolution itself, it is a
 * system step gated by an established session, not a tenant-staff action.
 *
 * Idempotent and safe: once bound, `findMember(userId)` upstream finds the row so
 * this rarely runs again for that account, and when a concurrent first request bound
 * it in between, the row is returned as this account's; a member already bound to a DIFFERENT
 * account is left untouched and NOT granted (returns null), so an email collision
 * can never hand one user another's provisioned membership. Only an account whose
 * email is verified may claim an unbound row: an unverified email/password sign-up
 * proves nothing about owning the invitee's address.
 */
export const bindMemberOnSignIn = async (
  input: BindMemberInput,
  deps: BindMemberDeps,
): Promise<Member | null> => {
  const member = await deps.members.findByEmail(input.tenantId, input.email);
  if (member?.userId === input.userId) return member;
  if (!member || member.userId !== null || !input.emailVerified) return null;
  const actor = await ensureHumanActor(input.tenantId, { userId: input.userId, name: member.displayName ?? input.email.split('@')[0] ?? input.userId }, deps);
  if (!actor.ok) return null;
  const bound: Member = { ...member, userId: input.userId, lastSeenAt: deps.clock.nowIso() };
  await deps.members.update(bound);
  return bound;
};
