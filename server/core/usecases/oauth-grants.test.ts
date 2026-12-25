import { describe, expect, it } from 'vitest';
import type { Identity } from '@taskoid/domain';
import type { Ctx } from '../context.js';
import { OAUTH_TEST_TENANT, OAUTH_TEST_USER, createOAuthFixture, oauthTestActor, oauthTestClient } from '../testing/oauth.js';
import { listOAuthGrants, revokeOAuthGrant } from './oauth-grants.js';

const GRANT = '00000000-0000-4000-8000-00000000a001';
const OTHER_GRANT = '00000000-0000-4000-8000-00000000a002';

const ctxOf = (overrides: Partial<Identity> = {}): Ctx => ({
  identity: {
    actor: oauthTestActor, userId: OAUTH_TEST_USER, email: 'ada@example.test', name: 'Ada', emailVerified: true,
    tenantId: OAUTH_TEST_TENANT, tenantSlug: 'acme', tenantName: 'Acme', staffRole: null, memberId: 'member-a', ...overrides,
  },
  tenantCreationMode: 'open',
});

const seeded = () => {
  const fixture = createOAuthFixture();
  const base = {
    clientId: oauthTestClient.id, tenantId: OAUTH_TEST_TENANT, actorId: oauthTestActor.id, scopes: ['tasks:read' as const],
    resource: 'api' as const, revokedAt: null,
  };
  fixture.grants.set(GRANT, { ...base, id: GRANT, userId: OAUTH_TEST_USER, createdAt: new Date('2026-12-01T00:00:00.000Z') });
  fixture.grants.set(OTHER_GRANT, { ...base, id: OTHER_GRANT, userId: 'user-b', createdAt: new Date('2026-12-02T00:00:00.000Z') });
  fixture.accessTokens.set('access-1', {
    id: 'access-1', grantId: GRANT, scopes: ['tasks:read'], selector: 'a'.repeat(24), secretDigest: 'd'.repeat(64), pepperVersion: 1,
    createdAt: new Date('2026-12-18T09:00:00.000Z'), expiresAt: new Date('2026-12-18T09:10:00.000Z'), revokedAt: null, firstUsedAt: null, rotatedFromId: null,
  });
  return fixture;
};

describe('listOAuthGrants', () => {
  it('lists only the caller’s grants with derived expiry, status and last use', async () => {
    const fixture = seeded();
    const result = await listOAuthGrants(ctxOf(), fixture.deps);
    expect(result).toEqual({
      ok: true,
      value: {
        items: [{
          id: GRANT, clientId: 'taskoid-cli', clientName: 'Taskoid CLI', scopes: ['tasks:read'], resource: 'api', status: 'active',
          createdAt: '2026-12-01T00:00:00.000Z', lastUsedAt: '2026-12-18T09:00:00.000Z', expiresAt: '2027-03-01T00:00:00.000Z', revokedAt: null,
        }],
      },
    });
  });

  it('marks a grant past its 90-day cap as expired', async () => {
    const fixture = seeded();
    fixture.setNow('2027-03-01T00:00:00.000Z');
    const result = await listOAuthGrants(ctxOf(), fixture.deps);
    expect(result.ok && result.value.items[0]?.status).toBe('expired');
  });

  it('refuses token identities before reading grants', async () => {
    const result = await listOAuthGrants(ctxOf({ scopes: ['tasks:read'] }), seeded().deps);
    expect(result.ok ? null : result.error.code).toBe('forbidden');
  });

  it('is not found while the OAuth server is off', async () => {
    const fixture = seeded();
    const result = await listOAuthGrants(ctxOf(), { ...fixture.deps, oauthSettings: null });
    expect(result.ok ? null : result.error.code).toBe('not_found');
  });
});

describe('revokeOAuthGrant', () => {
  it('revokes the grant and its access tokens once, then answers idempotently', async () => {
    const fixture = seeded();
    const first = await revokeOAuthGrant(ctxOf(), GRANT, fixture.deps);
    expect(first.ok && first.value).toMatchObject({ revokedNow: true, clientId: 'taskoid-cli', grant: { status: 'revoked', revokedAt: '2026-12-19T10:00:00.000Z' } });
    expect(fixture.accessTokens.get('access-1')?.revokedAt?.toISOString()).toBe('2026-12-19T10:00:00.000Z');
    fixture.setNow('2026-12-19T11:00:00.000Z');
    const second = await revokeOAuthGrant(ctxOf(), GRANT, fixture.deps);
    expect(second.ok && second.value).toMatchObject({ revokedNow: false, grant: { revokedAt: '2026-12-19T10:00:00.000Z' } });
  });

  it.each([OTHER_GRANT, '00000000-0000-4000-8000-00000000ffff', 'not-a-uuid'])('is not found for grant %s', async (id) => {
    const fixture = seeded();
    const result = await revokeOAuthGrant(ctxOf(), id, fixture.deps);
    expect(result.ok ? null : result.error.code).toBe('not_found');
    expect(fixture.grants.get(OTHER_GRANT)?.revokedAt).toBeNull();
  });

  it('refuses token identities before touching grants', async () => {
    const fixture = seeded();
    const result = await revokeOAuthGrant(ctxOf({ scopes: ['tasks:read'] }), GRANT, fixture.deps);
    expect(result.ok ? null : result.error.code).toBe('forbidden');
    expect(fixture.grants.get(GRANT)?.revokedAt).toBeNull();
  });
});
