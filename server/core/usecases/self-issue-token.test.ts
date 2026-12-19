import { describe, expect, it } from 'vitest';
import { appError, encodePublicId, err, ok, parseApiToken, type Identity } from '@taskoid/domain';
import type { ApiTokenRecord, ApiTokenRepository, ApiTokenSelfIssue } from '../api-token-port.js';
import type { Ctx } from '../context.js';
import { OAUTH_TEST_ISSUER, OAUTH_TEST_TENANT, OAUTH_TEST_USER, createOAuthFixture, oauthTestActor } from '../testing/oauth.js';
import { approveDeviceAuthorization, exchangeOAuthToken, findPendingDeviceAuthorization, startDeviceAuthorization } from './oauth-server.js';
import { selfIssueApiToken } from './self-issue-token.js';

const PROJECT = '00000000-0000-4000-8000-0000000000a1';
const REQUEST = 'req-1';

const identity = (overrides: Partial<Identity> = {}): Identity => ({
  actor: oauthTestActor, userId: OAUTH_TEST_USER, email: 'ada@example.test', name: 'Ada', emailVerified: true,
  tenantId: OAUTH_TEST_TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: null, memberId: 'member-a', ...overrides,
});
const ctxOf = (overrides: Partial<Identity> = {}): Ctx => ({ identity: identity(overrides), tenantCreationMode: 'open' });

const accessTokenFor = async (scope: string, resource = OAUTH_TEST_ISSUER) => {
  const oauth = createOAuthFixture();
  const started = await startDeviceAuthorization([['client_id', 'taskoid-cli'], ['scope', scope], ['resource', resource]], null, oauth.deps);
  if (!started.ok) throw new Error(started.error.error);
  const pending = await findPendingDeviceAuthorization(started.value.user_code, oauth.deps);
  if (pending === null) throw new Error('Expected a pending device code');
  const approved = await approveDeviceAuthorization(ctxOf(), pending.device, oauth.deps);
  if (!approved.ok) throw new Error(approved.error.message);
  const tokens = await exchangeOAuthToken([
    ['grant_type', 'urn:ietf:params:oauth:grant-type:device_code'], ['client_id', 'taskoid-cli'], ['device_code', started.value.device_code],
  ], null, oauth.deps);
  if (!tokens.ok) throw new Error(tokens.error.error);
  return { oauth, accessToken: tokens.value.access_token };
};

const setup = async (scope = 'tasks:read tasks:update pat:issue', resource = OAUTH_TEST_ISSUER) => {
  const { oauth, accessToken } = await accessTokenFor(scope, resource);
  const issued: ApiTokenSelfIssue[] = [];
  const unused = () => Promise.reject(new Error('Not used'));
  const apiTokens: ApiTokenRepository = {
    findPrincipal: unused, listForUser: unused, findForUser: unused, insert: unused, rotate: unused, revoke: unused, touch: unused,
    countExistingProjects: (_tenantId, projectIds) => Promise.resolve(projectIds.filter((id) => id === PROJECT).length),
    selfIssue: (request) => {
      const grant = oauth.grants.get(request.grantId);
      if (grant === undefined || grant.revokedAt !== null) return Promise.resolve(err(appError('conflict', 'Already used')));
      oauth.grants.set(grant.id, { ...grant, revokedAt: request.token.createdAt });
      issued.push(request);
      const { token } = request;
      const record: ApiTokenRecord = {
        id: token.id, tenantId: token.tenantId, userId: token.userId, actorId: token.actor.actorId, name: token.name, kind: token.kind,
        env: token.env, selector: token.selector, secretDigest: token.secretDigest, pepperVersion: token.pepperVersion, scopes: token.scopes,
        projectAccess: token.projectAccess, agent: null, createdAt: token.createdAt, expiresAt: token.expiresAt, lastUsedAt: null,
        revokedAt: null, rotatedFromId: null,
      };
      return Promise.resolve(ok(record));
    },
  };
  const deps = {
    ...oauth.deps,
    apiTokens,
    apiTokenSettings: {
      maxDays: 180,
      crypto: {
        env: 'self' as const, currentPepperVersion: 1, newSelector: () => 'a'.repeat(24), newSecret: () => 'b'.repeat(43),
        digest: () => 'c'.repeat(64), equals: (left: string, right: string) => left === right,
      },
    },
  };
  const selfIssue = (input: Parameters<typeof selfIssueApiToken>[2], ctx = ctxOf(), token: string | null = accessToken) =>
    selfIssueApiToken(ctx, { accessToken: token, requestId: REQUEST }, input, deps);
  return { ...oauth, deps, issued, selfIssue, accessToken };
};

describe('selfIssueApiToken (SEC-46)', () => {
  it('mints a personal API token once from a pat:issue access token and records the audit fields', async () => {
    const { selfIssue, issued } = await setup();
    const result = await selfIssue({ name: 'CLI on laptop' });
    if (!result.ok) throw new Error(result.error.message);
    expect(parseApiToken(result.value.secret)).toMatchObject({ env: 'self' });
    expect(result.value.token).toMatchObject({
      name: 'CLI on laptop', kind: 'personal', scopes: ['tasks:read', 'tasks:update'], projectAccess: { mode: 'all_including_future' },
      expiresAt: '2027-03-19T10:00:00.000Z',
    });
    const [request] = issued;
    expect(request).toMatchObject({
      token: { actor: { kind: 'existing', actorId: oauthTestActor.id }, tenantId: OAUTH_TEST_TENANT, userId: OAUTH_TEST_USER },
      audit: { entityId: encodePublicId('tok', request?.token.id ?? ''), requestId: REQUEST },
    });
    expect(request?.audit.changes.map((change) => change.field)).toEqual(['name', 'scopes', 'projectAccess', 'expiresAt']);
    expect(JSON.stringify(request?.audit)).not.toContain(result.value.secret);
    expect(await selfIssue({ name: 'again' })).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });

  it('narrows scopes and project access but never widens them', async () => {
    const narrowed = await setup();
    const result = await narrowed.selfIssue({ name: 'read only', scopes: ['tasks:read'], projectAccess: { mode: 'listed', projectIds: [encodePublicId('prj', PROJECT) ?? ''] }, expiresInDays: 7 });
    expect(result).toMatchObject({ ok: true, value: { token: { scopes: ['tasks:read'], projectAccess: { mode: 'listed' } } } });
    const widened = await setup();
    expect(await widened.selfIssue({ name: 'wider', scopes: ['tasks:read', 'tasks:create'] })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await widened.selfIssue({ name: 'missing project', projectAccess: { mode: 'listed', projectIds: [encodePublicId('prj', '00000000-0000-4000-8000-0000000000a9') ?? ''] } }))
      .toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await widened.selfIssue({ name: 'too long', expiresInDays: 181 })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(widened.issued).toEqual([]);
  });

  it('refuses an access token without pat:issue, another user, a visitor and a non-OAuth bearer', async () => {
    const plain = await setup('tasks:read');
    expect(await plain.selfIssue({ name: 'x' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    const { selfIssue, issued } = await setup();
    expect(await selfIssue({ name: 'x' }, ctxOf({ userId: 'user-b' }))).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(await selfIssue({ name: 'x' }, ctxOf({ tenantId: 'tenant-b' }))).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await selfIssue({ name: 'x' }, ctxOf({ memberId: null }))).toMatchObject({ ok: false });
    expect(await selfIssue({ name: 'x' }, ctxOf(), 'taskoid_self_v1_nope')).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(await selfIssue({ name: 'x' }, ctxOf(), null)).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
    expect(issued).toEqual([]);
  });

  it('refuses when API tokens are not configured', async () => {
    const { deps, accessToken } = await setup();
    expect(await selfIssueApiToken(ctxOf(), { accessToken, requestId: REQUEST }, { name: 'x' }, { ...deps, apiTokenSettings: null }))
      .toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });
});
