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
