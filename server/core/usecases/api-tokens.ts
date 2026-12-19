import {
  API_TOKEN_DEFAULT_DAYS,
  API_TOKEN_DEFAULT_OVERLAP_SECONDS,
  appError,
  decodePublicId,
  encodePublicId,
  err,
  forbidden,
  formatApiToken,
  notFound,
  ok,
  parseApiToken,
  unavailable,
  validation,
  apiTokenDisplayPrefix,
  type AppError,
  type ProjectAccess,
  type Result,
} from '@taskoid/domain';
import type { ApiTokenCreateInput, ApiTokenRotateInput, ApiTokenWire } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { ApiTokenRecord, ApiTokenRepository, ApiTokenSettings, NewApiToken } from '../api-token-port.js';
import type { AuthenticatedUser, Clock, IdGenerator } from '../ports.js';

export interface ApiTokenDeps {
  apiTokens: ApiTokenRepository;
  apiTokenSettings: ApiTokenSettings | null;
  clock: Clock;
  ids: IdGenerator;
}

export interface ApiTokenIssued {
  token: ApiTokenWire;
  secret: string;
}

export const DAY_MS = 86_400_000;
const TOUCH_INTERVAL_MS = 60_000;
const DUMMY_DIGEST = '0'.repeat(64);

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;
const publicId = (prefix: 'tok' | 'prj', uuid: string): string => {
  const encoded = encodePublicId(prefix, uuid);
  if (encoded === null) throw new Error(`Stored ${prefix} id is not a UUID`);
  return encoded;
};

export const toWire = (token: ApiTokenRecord): ApiTokenWire => ({
  id: publicId('tok', token.id),
  name: token.name,
  kind: token.kind,
  displayPrefix: apiTokenDisplayPrefix(token.env, token.selector),
  scopes: [...token.scopes],
  projectAccess: token.projectAccess.mode === 'listed'
    ? { mode: 'listed', projectIds: token.projectAccess.projectIds.map((id) => publicId('prj', id)) }
    : { mode: 'all_including_future' },
  agent: token.agent,
  createdAt: token.createdAt.toISOString(),
  expiresAt: token.expiresAt.toISOString(),
  lastUsedAt: iso(token.lastUsedAt),
  revokedAt: iso(token.revokedAt),
  rotatedFromId: token.rotatedFromId === null ? null : publicId('tok', token.rotatedFromId),
});

export const configured = (deps: Pick<ApiTokenDeps, 'apiTokenSettings'>): Result<ApiTokenSettings, AppError> =>
  deps.apiTokenSettings === null ? err(unavailable('API tokens are not configured on this instance')) : ok(deps.apiTokenSettings);

export const lifetime = (settings: ApiTokenSettings, requested: number | undefined): Result<number, AppError> => {
  const days = requested ?? Math.min(API_TOKEN_DEFAULT_DAYS, settings.maxDays);
  return days > settings.maxDays
    ? err(validation(`Token lifetime exceeds the ${String(settings.maxDays)}-day limit`, { maxDays: settings.maxDays }))
    : ok(days);
};

export const issue = (settings: ApiTokenSettings, fields: Omit<NewApiToken, 'env' | 'selector' | 'secretDigest' | 'pepperVersion'>) => {
  const { crypto } = settings;
  const selector = crypto.newSelector();
  const secret = crypto.newSecret();
  const secretDigest = crypto.digest(crypto.currentPepperVersion, selector, secret);
  if (secretDigest === null) throw new Error('The current token pepper is missing');
  const token: NewApiToken = { ...fields, env: crypto.env, selector, secretDigest, pepperVersion: crypto.currentPepperVersion };
  return { token, secret: formatApiToken({ env: crypto.env, selector, secret }) };
};

export const resolveProjectAccess = async (
  tenantId: string,
  access: ApiTokenCreateInput['projectAccess'],
  deps: Pick<ApiTokenDeps, 'apiTokens'>,
): Promise<Result<ProjectAccess, AppError>> => {
  if (access.mode === 'all_including_future') return ok(access);
  const projectIds = [...new Set(access.projectIds.map((id) => decodePublicId('prj', id)))];
  const decoded = projectIds.filter((id): id is string => id !== null);
  if (decoded.length !== projectIds.length) return err(validation('Invalid project id'));
  const existing = await deps.apiTokens.countExistingProjects(tenantId, decoded);
  return existing === decoded.length ? ok({ mode: 'listed', projectIds: decoded }) : err(notFound('Project not found'));
};

const ownedToken = async (tenantId: string, ctx: Ctx, id: string, deps: ApiTokenDeps): Promise<Result<ApiTokenRecord, AppError>> => {
  const uuid = decodePublicId('tok', id);
  const token = uuid === null ? null : await deps.apiTokens.findForUser(tenantId, ctx.identity.userId, uuid);
  return token === null ? err(notFound('Token not found')) : ok(token);
};

export const listApiTokens = async (ctx: Ctx, deps: ApiTokenDeps): Promise<Result<{ items: ApiTokenWire[] }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  const settings = configured(deps);
  if (!settings.ok) return settings;
  const tokens = await deps.apiTokens.listForUser(tenant.value, ctx.identity.userId);
  return ok({ items: tokens.map(toWire) });
};

const RECENT_AUTH_MAX_AGE_SECONDS = 300;
const RECENT_AUTH_MAX_FUTURE_SKEW_MS = 60_000;

const recentlyAuthenticated = (ctx: Ctx, deps: Pick<ApiTokenDeps, 'clock'>): Result<null, AppError> => {
  const signedInAt = ctx.identity.authenticatedAt === undefined ? Number.NaN : Date.parse(ctx.identity.authenticatedAt);
  const ageMs = Date.parse(deps.clock.nowIso()) - signedInAt;
  return ageMs >= -RECENT_AUTH_MAX_FUTURE_SKEW_MS && ageMs <= RECENT_AUTH_MAX_AGE_SECONDS * 1000
    ? ok(null)
    : err(appError('recent_auth_required', 'Sign in again to manage API tokens', { maxAgeSeconds: RECENT_AUTH_MAX_AGE_SECONDS }));
};

export const createApiToken = async (ctx: Ctx, input: ApiTokenCreateInput, deps: ApiTokenDeps): Promise<Result<ApiTokenIssued, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  const settings = configured(deps);
  if (!settings.ok) return settings;
  const days = lifetime(settings.value, input.expiresInDays);
  if (!days.ok) return days;
  const humanActor = ctx.identity.actor;
  if (humanActor === undefined || humanActor === null || humanActor.kind !== 'human') return err(forbidden('Token management requires a human session'));
  const fresh = recentlyAuthenticated(ctx, deps);
  if (!fresh.ok) return fresh;
  const projectAccess = await resolveProjectAccess(tenant.value, input.projectAccess, deps);
  if (!projectAccess.ok) return projectAccess;
  const now = new Date(deps.clock.nowIso());
  const { token, secret } = issue(settings.value, {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    userId: ctx.identity.userId,
    name: input.name,
    kind: input.agent === undefined ? 'personal' : 'agent',
    scopes: input.scopes,
    projectAccess: projectAccess.value,
    actor: input.agent === undefined
      ? { kind: 'existing', actorId: humanActor.id }
      : { kind: 'agent', agentKind: input.agent.kind, host: input.agent.host, newActorId: deps.ids.nextId() },
    createdAt: now,
    expiresAt: new Date(now.getTime() + days.value * DAY_MS),
  });
  const stored = await deps.apiTokens.insert(token);
  return stored.ok ? ok({ token: toWire(stored.value), secret }) : stored;
};

export const rotateApiToken = async (
  ctx: Ctx,
  id: string,
  input: ApiTokenRotateInput,
  deps: ApiTokenDeps,
): Promise<Result<ApiTokenIssued, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  const settings = configured(deps);
  if (!settings.ok) return settings;
  if (input.compromised === true && input.overlapSeconds !== undefined && input.overlapSeconds > 0) {
    return err(validation('A compromised token is revoked at once and cannot keep an overlap'));
  }
  const fresh = recentlyAuthenticated(ctx, deps);
  if (!fresh.ok) return fresh;
  const current = await ownedToken(tenant.value, ctx, id, deps);
  if (!current.ok) return current;
  const now = new Date(deps.clock.nowIso());
  const predecessor = current.value;
  if (predecessor.revokedAt !== null || predecessor.expiresAt <= now) return err(appError('conflict', 'Only an active token can be rotated'));
  const scopes = input.scopes ?? predecessor.scopes;
  if (scopes.some((scope) => !predecessor.scopes.includes(scope))) return err(forbidden('A rotated token cannot gain scopes'));
  const days = lifetime(settings.value, input.expiresInDays);
  if (!days.ok) return days;
  const overlapMs = input.compromised === true ? 0 : (input.overlapSeconds ?? API_TOKEN_DEFAULT_OVERLAP_SECONDS) * 1000;
  const { token, secret } = issue(settings.value, {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    userId: ctx.identity.userId,
    name: predecessor.name,
    kind: predecessor.kind,
    scopes,
    projectAccess: predecessor.projectAccess,
    actor: { kind: 'existing', actorId: predecessor.actorId },
    createdAt: now,
    expiresAt: new Date(now.getTime() + days.value * DAY_MS),
  });
  const rotated = await deps.apiTokens.rotate({
    tenantId: tenant.value,
    userId: ctx.identity.userId,
    predecessorId: predecessor.id,
    predecessorExpiresAt: new Date(Math.min(predecessor.expiresAt.getTime(), now.getTime() + overlapMs)),
    revokePredecessor: input.compromised === true,
    successor: token,
    now,
  });
  return rotated.ok ? ok({ token: toWire(rotated.value), secret }) : rotated;
};

export const revokeApiToken = async (
  ctx: Ctx,
  id: string,
  input: { reason?: string | undefined },
  deps: ApiTokenDeps,
): Promise<Result<{ token: ApiTokenWire }, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:manage');
  if (!tenant.ok) return tenant;
  const settings = configured(deps);
  if (!settings.ok) return settings;
  const uuid = decodePublicId('tok', id);
  const revoked = uuid === null ? null : await deps.apiTokens.revoke(
    tenant.value, ctx.identity.userId, uuid, new Date(deps.clock.nowIso()), input.reason ?? 'revoked',
  );
  return revoked === null ? err(notFound('Token not found')) : ok({ token: toWire(revoked) });
};

export const authenticateApiToken = async (
  raw: string,
  options: { dryRun: boolean },
  deps: Pick<ApiTokenDeps, 'apiTokens' | 'apiTokenSettings' | 'clock'>,
): Promise<AuthenticatedUser | null> => {
  const settings = deps.apiTokenSettings;
  const parts = parseApiToken(raw);
  if (settings === null || parts === null || parts.env !== settings.crypto.env) return null;
  const { crypto } = settings;
  const row = await deps.apiTokens.findPrincipal(parts.selector);
  if (row === null) {
    crypto.equals(DUMMY_DIGEST, crypto.digest(crypto.currentPepperVersion, parts.selector, parts.secret) ?? DUMMY_DIGEST);
    return null;
  }
  const digest = crypto.digest(row.token.pepperVersion, parts.selector, parts.secret);
  if (digest === null || !crypto.equals(digest, row.token.secretDigest)) return null;
  const now = new Date(deps.clock.nowIso());
  if (row.token.revokedAt !== null || row.token.expiresAt <= now || row.actor.disabledAt !== null) return null;
  const staleBefore = new Date(now.getTime() - TOUCH_INTERVAL_MS);
  if (!options.dryRun && (row.token.lastUsedAt === null || row.token.lastUsedAt < staleBefore)) {
    await deps.apiTokens.touch(row.token.id, now, staleBefore);
  }
  return {
    userId: row.user.id,
    email: row.user.email,
    name: row.user.name,
    emailVerified: row.user.emailVerified,
    apiToken: {
      tokenId: row.token.id,
      tenantId: row.token.tenantId,
      actor: row.actor,
      scopes: row.token.scopes,
      projectAccess: row.token.projectAccess,
    },
  };
};
