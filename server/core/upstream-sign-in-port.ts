import type { AppError, Result } from '@taskoid/domain';

export interface UpstreamSignInTransaction {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface UpstreamSignInStart {
  authorizationUrl: string;
  transaction: UpstreamSignInTransaction;
}

export interface UpstreamIdentity {
  issuer: string;
  subject: string;
  claims: Readonly<Record<string, unknown>>;
}

export interface UpstreamSignInPort {
  begin(): Promise<Result<UpstreamSignInStart, AppError>>;
  complete(
    callbackParams: URLSearchParams,
    transaction: UpstreamSignInTransaction,
  ): Promise<Result<UpstreamIdentity, AppError>>;
}

export interface UpstreamLinkReader {
  findLinkedUserIds(subject: string): Promise<readonly string[]>;
}

export interface UpstreamOwnerLinkTarget {
  subject: string;
  userId: string;
  workspaceId: string;
  host: string;
}

export interface UpstreamOwnerLinkState {
  userExists: boolean;
  tenantId: string | null;
  ownsWorkspace: boolean;
  subjectUserIds: readonly string[];
  ownerSubjects: readonly string[];
  host: { tenantId: string; verified: boolean } | null;
}

export interface UpstreamOwnerLinkChange {
  link: 'created' | 'unchanged';
  host: 'created' | 'verified' | 'unchanged';
}

export interface UpstreamOwnerLinkStore {
  read(target: UpstreamOwnerLinkTarget): Promise<UpstreamOwnerLinkState>;
  apply(target: UpstreamOwnerLinkTarget, tenantId: string, change: UpstreamOwnerLinkChange): Promise<void>;
}
