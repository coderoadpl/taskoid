import { encodePublicId, err, forbidden, ok, PAT_ISSUE_SCOPE, unauthorized, type ApiTokenScope, type AppError, type OAuthScope, type Result } from '@taskoid/domain';
import type { ApiTokenSelfIssueInput } from '@taskoid/contract';
import { authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import { configured, DAY_MS, issue, lifetime, resolveProjectAccess, toWire, type ApiTokenDeps, type ApiTokenIssued } from './api-tokens.js';
import { findLiveOAuthAccessToken, type OAuthDeps } from './oauth-server.js';

type SelfIssueDeps = ApiTokenDeps & Pick<OAuthDeps, 'oauth' | 'oauthSettings'>;

const isApiTokenScope = (scope: OAuthScope): scope is ApiTokenScope => scope !== PAT_ISSUE_SCOPE;

export const selfIssueApiToken = async (
  ctx: Ctx,
  request: { accessToken: string | null; requestId: string },
  input: ApiTokenSelfIssueInput,
  deps: SelfIssueDeps,
): Promise<Result<ApiTokenIssued, AppError>> => {
  const tenant = authorizeTenant(ctx, 'token:self-issue');
  if (!tenant.ok) return tenant;
  const settings = configured(deps);
  if (!settings.ok) return settings;
  const principal = request.accessToken === null ? null : await findLiveOAuthAccessToken(request.accessToken, deps);
  if (principal === null || principal.user.id !== ctx.identity.userId) return err(unauthorized('The OAuth access token is no longer valid'));
  const { grant } = principal;
  if (!principal.scopes.includes(PAT_ISSUE_SCOPE) || grant.resource !== 'api' || grant.tenantId !== tenant.value || grant.userId !== ctx.identity.userId) {
    return err(forbidden('This token cannot issue an API token'));
  }
  if (principal.actor.kind !== 'human' || principal.actor.id !== grant.actorId) return err(forbidden('Only a person can issue an API token'));
  const granted = principal.scopes.filter(isApiTokenScope);
  const scopes = input.scopes ?? granted;
  if (scopes.length === 0 || scopes.some((scope) => !granted.includes(scope))) return err(forbidden('The API token cannot exceed the authorized scopes'));
  const days = lifetime(settings.value, input.expiresInDays);
  if (!days.ok) return days;
  const projectAccess = await resolveProjectAccess(tenant.value, input.projectAccess ?? { mode: 'all_including_future' }, deps);
  if (!projectAccess.ok) return projectAccess;
  const now = new Date(deps.clock.nowIso());
  const { token, secret } = issue(settings.value, {
    id: deps.ids.nextId(),
    tenantId: tenant.value,
    userId: ctx.identity.userId,
    name: input.name,
    kind: 'personal',
    scopes,
    projectAccess: projectAccess.value,
    actor: { kind: 'existing', actorId: grant.actorId },
    createdAt: now,
    expiresAt: new Date(now.getTime() + days.value * DAY_MS),
  });
  const stored = await deps.apiTokens.selfIssue({
    grantId: grant.id,
    accessTokenId: principal.id,
    token: { ...token, actor: { kind: 'existing', actorId: grant.actorId } },
    audit: {
      id: deps.ids.nextId(),
      entityId: encodePublicId('tok', token.id) ?? token.id,
      requestId: request.requestId,
      changes: [
        { field: 'name', before: null, after: token.name },
        { field: 'scopes', before: null, after: token.scopes },
        { field: 'projectAccess', before: null, after: token.projectAccess.mode },
        { field: 'expiresAt', before: null, after: token.expiresAt.toISOString() },
      ],
    },
  });
  return stored.ok ? ok({ token: toWire(stored.value), secret }) : stored;
};
