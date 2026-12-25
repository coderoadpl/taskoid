import type { Actor, OAuthScope } from '@taskoid/domain';

export const OAUTH_RESOURCES = ['api', 'mcp'] as const;
export type OAuthResource = (typeof OAUTH_RESOURCES)[number];
export type OAuthSecretKind = 'code' | 'refresh' | 'access' | 'device' | 'user_code';

export interface OAuthClient {
  id: string;
  clientId: string;
  name: string;
  redirectUris: readonly string[];
  scopes: readonly OAuthScope[];
  resources: readonly OAuthResource[];
  deviceGrant: boolean;
  disabledAt: Date | null;
}

export interface OAuthGrantRecord {
  id: string;
  clientId: string;
  tenantId: string;
  userId: string;
  actorId: string;
  scopes: readonly OAuthScope[];
  resource: OAuthResource;
  createdAt: Date;
  revokedAt: Date | null;
}

export interface OAuthGrantView extends OAuthGrantRecord {
  client: { clientId: string; name: string };
  lastUsedAt: Date | null;
}

interface OAuthSecretRecord {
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

export interface OAuthUnusedSuccessor {
  accessId: string;
  refreshId: string;
  scopes: readonly OAuthScope[];
}

export interface OAuthRefreshRecord extends OAuthSecretRecord {
  scopes: readonly OAuthScope[];
  usedAt: Date | null;
  unusedSuccessor: OAuthUnusedSuccessor | null;
}

export interface OAuthAccessPrincipal extends OAuthSecretRecord {
  scopes: readonly OAuthScope[];
  revokedAt: Date | null;
  firstUsedAt: Date | null;
  actor: Actor;
  user: { id: string; email: string; name: string; emailVerified: boolean };
}

export interface OAuthDeviceRecord extends Omit<OAuthSecretRecord, 'grant'> {
  client: OAuthClient;
  scopes: readonly OAuthScope[];
  resource: OAuthResource;
  intervalSeconds: number;
  grant: OAuthGrantRecord | null;
  deniedAt: Date | null;
  consumedAt: Date | null;
}

export interface NewOAuthSecret {
  id: string;
  selector: string;
  secretDigest: string;
  pepperVersion: number;
  createdAt: Date;
  expiresAt: Date;
}

interface NewOAuthDeviceCode extends NewOAuthSecret {
  clientId: string;
  userCodeDigest: string;
  scopes: readonly OAuthScope[];
  resource: OAuthResource;
  intervalSeconds: number;
}

type NewGrant = Omit<OAuthGrantRecord, 'revokedAt'>;

interface NewOAuthGrant {
  grant: NewGrant;
  code: NewOAuthSecret & { redirectUri: string; codeChallenge: string };
}

type NewOAuthToken = NewOAuthSecret & { scopes: readonly OAuthScope[] };

interface OAuthTokenPair {
  grantId: string;
  access: NewOAuthToken;
  refresh: NewOAuthToken | null;
}

export interface OAuthSuccessorPair extends OAuthTokenPair {
  refresh: NewOAuthToken;
}

export type OAuthDevicePoll =
  | { readonly status: 'replayed'; readonly grantId: string | null }
  | { readonly status: 'too_fast' }
  | { readonly status: 'pending' }
  | { readonly status: 'consumed' };

export interface OAuthRepository {
  findClient(clientId: string): Promise<OAuthClient | null>;
  createGrant(input: NewOAuthGrant): Promise<void>;
  findCode(selector: string): Promise<OAuthCodeRecord | null>;
  consumeCode(id: string, now: Date): Promise<boolean>;
  findRefreshToken(selector: string): Promise<OAuthRefreshRecord | null>;
  useRefreshToken(id: string, now: Date): Promise<boolean>;
  rotateRefreshToken(id: string, successor: OAuthSuccessorPair, now: Date, retryable: boolean): Promise<boolean>;
  replaceUnusedSuccessor(id: string, unused: OAuthUnusedSuccessor, successor: OAuthSuccessorPair, now: Date): Promise<boolean>;
  findAccessPrincipal(selector: string): Promise<OAuthAccessPrincipal | null>;
  useAccessToken(id: string, now: Date): Promise<boolean>;
  issueTokens(pair: OAuthTokenPair): Promise<boolean>;
  revokeGrant(grantId: string, now: Date, reason: string): Promise<void>;
  revokeAccessToken(id: string, now: Date): Promise<void>;
  createDeviceCode(code: NewOAuthDeviceCode): Promise<boolean>;
  findDeviceCode(selector: string): Promise<OAuthDeviceRecord | null>;
  findPendingDeviceCode(userCodeDigest: string, now: Date): Promise<OAuthDeviceRecord | null>;
  pollDeviceCode(id: string, approvedGrantId: string | null, now: Date): Promise<OAuthDevicePoll>;
  approveDeviceCode(id: string, grant: NewGrant, now: Date): Promise<boolean>;
  denyDeviceCode(id: string, now: Date): Promise<boolean>;
  listGrantsForUser(tenantId: string, userId: string): Promise<OAuthGrantView[]>;
  findGrantForUser(tenantId: string, userId: string, grantId: string): Promise<OAuthGrantView | null>;
  revokeGrantAccessTokens(grantId: string, now: Date): Promise<void>;
}

export interface OAuthCrypto {
  readonly currentPepperVersion: number;
  newSelector(): string;
  newSecret(): string;
  newUserCode(): string;
  digest(kind: OAuthSecretKind, pepperVersion: number, selector: string, secret: string): string | null;
  equals(left: string, right: string): boolean;
  s256(verifier: string): string;
}

export interface RateLimitRule {
  windowSeconds: number;
  max: number;
}

export interface RateLimiter {
  hit(key: string, rule: RateLimitRule, now: Date): Promise<{ allowed: boolean; retryAfterSeconds: number }>;
}

export interface OAuthSettings {
  issuer: string;
  crypto: OAuthCrypto;
  refreshRetryGrace: boolean;
}
