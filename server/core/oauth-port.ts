import type { Actor, ApiTokenScope } from '@taskoid/domain';

export const OAUTH_RESOURCES = ['api', 'mcp'] as const;
export type OAuthResource = (typeof OAUTH_RESOURCES)[number];
export type OAuthSecretKind = 'code' | 'refresh' | 'access';

export interface OAuthClient {
  id: string;
  clientId: string;
  name: string;
  redirectUris: readonly string[];
  scopes: readonly ApiTokenScope[];
  resources: readonly OAuthResource[];
  disabledAt: Date | null;
}

export interface OAuthGrantRecord {
  id: string;
  clientId: string;
  tenantId: string;
  userId: string;
  actorId: string;
  scopes: readonly ApiTokenScope[];
  resource: OAuthResource;
  createdAt: Date;
  revokedAt: Date | null;
}

export interface OAuthGrantView extends OAuthGrantRecord {
  client: { clientId: string; name: string };
  lastUsedAt: Date | null;
}

export interface OAuthSecretRecord {
  id: string;
  grant: OAuthGrantRecord;
  selector: string;
  secretDigest: string;
  pepperVersion: number;
  createdAt: Date;
  expiresAt: Date;
}

export interface OAuthCodeRecord extends OAuthSecretRecord {
  redirectUri: string;
  codeChallenge: string;
}

export interface OAuthRefreshRecord extends OAuthSecretRecord {
  scopes: readonly ApiTokenScope[];
}

export interface OAuthAccessPrincipal extends OAuthSecretRecord {
  scopes: readonly ApiTokenScope[];
  revokedAt: Date | null;
  actor: Actor;
  user: { id: string; email: string; name: string; emailVerified: boolean };
}

export interface NewOAuthSecret {
  id: string;
  selector: string;
  secretDigest: string;
  pepperVersion: number;
  createdAt: Date;
  expiresAt: Date;
}

interface NewOAuthGrant {
  grant: Omit<OAuthGrantRecord, 'revokedAt'>;
  code: NewOAuthSecret & { redirectUri: string; codeChallenge: string };
}

interface OAuthTokenPair {
  grantId: string;
  access: NewOAuthSecret & { scopes: readonly ApiTokenScope[] };
  refresh: NewOAuthSecret & { scopes: readonly ApiTokenScope[] };
}

export interface OAuthRepository {
  findClient(clientId: string): Promise<OAuthClient | null>;
  createGrant(input: NewOAuthGrant): Promise<void>;
  findCode(selector: string): Promise<OAuthCodeRecord | null>;
  consumeCode(id: string, now: Date): Promise<boolean>;
  findRefreshToken(selector: string): Promise<OAuthRefreshRecord | null>;
  useRefreshToken(id: string, now: Date): Promise<boolean>;
  findAccessPrincipal(selector: string): Promise<OAuthAccessPrincipal | null>;
  issueTokens(pair: OAuthTokenPair): Promise<boolean>;
  revokeGrant(grantId: string, now: Date, reason: string): Promise<void>;
  revokeAccessToken(id: string, now: Date): Promise<void>;
  listGrantsForUser(tenantId: string, userId: string): Promise<OAuthGrantView[]>;
  findGrantForUser(tenantId: string, userId: string, grantId: string): Promise<OAuthGrantView | null>;
  revokeGrantAccessTokens(grantId: string, now: Date): Promise<void>;
}

export interface OAuthCrypto {
  readonly currentPepperVersion: number;
  newSelector(): string;
  newSecret(): string;
  digest(kind: OAuthSecretKind, pepperVersion: number, selector: string, secret: string): string | null;
  equals(left: string, right: string): boolean;
  s256(verifier: string): string;
}

export interface OAuthSettings {
  issuer: string;
  crypto: OAuthCrypto;
}
