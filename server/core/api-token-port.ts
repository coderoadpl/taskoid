import type { Actor, ApiTokenEnv, ApiTokenKind, ApiTokenScope, AppError, ProjectAccess, Result } from '@taskoid/domain';

type AgentKind = NonNullable<Actor['agentKind']>;

export interface ApiTokenRecord {
  id: string;
  tenantId: string;
  userId: string;
  actorId: string;
  name: string;
  kind: ApiTokenKind;
  env: ApiTokenEnv;
  selector: string;
  secretDigest: string;
  pepperVersion: number;
  scopes: readonly ApiTokenScope[];
  projectAccess: ProjectAccess;
  agent: { kind: AgentKind; host: string } | null;
  createdAt: Date;
  expiresAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  rotatedFromId: string | null;
}

export interface ApiTokenPrincipalRow {
  token: ApiTokenRecord;
  actor: Actor;
  user: { id: string; email: string; name: string; emailVerified: boolean };
}

export interface NewApiToken {
  id: string;
  tenantId: string;
  userId: string;
  name: string;
  kind: ApiTokenKind;
  env: ApiTokenEnv;
  selector: string;
  secretDigest: string;
  pepperVersion: number;
  scopes: readonly ApiTokenScope[];
  projectAccess: ProjectAccess;
  actor: { kind: 'existing'; actorId: string } | { kind: 'agent'; agentKind: AgentKind; host: string; newActorId: string };
  createdAt: Date;
  expiresAt: Date;
}

interface ApiTokenRotation {
  tenantId: string;
  userId: string;
  predecessorId: string;
  predecessorExpiresAt: Date;
  revokePredecessor: boolean;
  successor: NewApiToken;
  now: Date;
}

export interface ApiTokenSelfIssue {
  grantId: string;
  accessTokenId: string;
  token: NewApiToken & { actor: { kind: 'existing'; actorId: string } };
  audit: { id: string; entityId: string; requestId: string; changes: readonly { field: string; before: unknown; after: unknown }[] };
}

export interface ApiTokenRepository {
  findPrincipal(selector: string): Promise<ApiTokenPrincipalRow | null>;
  listForUser(tenantId: string, userId: string): Promise<ApiTokenRecord[]>;
  findForUser(tenantId: string, userId: string, id: string): Promise<ApiTokenRecord | null>;
  countExistingProjects(tenantId: string, projectIds: readonly string[]): Promise<number>;
  insert(token: NewApiToken): Promise<Result<ApiTokenRecord, AppError>>;
  rotate(rotation: ApiTokenRotation): Promise<Result<ApiTokenRecord, AppError>>;
  revoke(tenantId: string, userId: string, id: string, now: Date, reason: string): Promise<ApiTokenRecord | null>;
  touch(id: string, now: Date, staleBefore: Date): Promise<void>;
  selfIssue(issue: ApiTokenSelfIssue): Promise<Result<ApiTokenRecord, AppError>>;
}

export interface ApiTokenCrypto {
  readonly env: ApiTokenEnv;
  readonly currentPepperVersion: number;
  newSelector(): string;
  newSecret(): string;
  digest(pepperVersion: number, selector: string, secret: string): string | null;
  equals(left: string, right: string): boolean;
}

export interface ApiTokenSettings {
  crypto: ApiTokenCrypto;
  maxDays: number;
}
