import { appError, err, ok, type AppError, type Result } from '@taskoid/domain';

import type { UpstreamIdentity, UpstreamLinkReader } from '../upstream-sign-in-port.js';

export interface UpstreamOwnerPolicy {
  issuer: string;
  subject: string;
  userId: string;
  requiredClaims: Readonly<Record<string, string | number | boolean>>;
}

export interface ResolveUpstreamOwnerDeps {
  links: UpstreamLinkReader;
  policy: UpstreamOwnerPolicy;
}

type UpstreamDenialReason = 'issuer' | 'subject' | 'claim' | 'link';

const denied = (reason: UpstreamDenialReason): Result<never, AppError> =>
  err(appError('sign_in_denied', 'Upstream identity is not the pinned owner', { reason }));

export const resolveUpstreamOwner = async (
  identity: UpstreamIdentity,
  { links, policy }: ResolveUpstreamOwnerDeps,
): Promise<Result<{ userId: string }, AppError>> => {
  if (identity.issuer !== policy.issuer) return denied('issuer');
  if (identity.subject === '' || identity.subject !== policy.subject) return denied('subject');
  const claimsMatch = Object.entries(policy.requiredClaims).every(
    ([name, expected]) => Object.hasOwn(identity.claims, name) && identity.claims[name] === expected,
  );
  if (!claimsMatch) return denied('claim');
  const linked = await links.findLinkedUserIds(identity.subject);
  if (linked.length !== 1 || linked[0] !== policy.userId) return denied('link');
  return ok({ userId: policy.userId });
};
