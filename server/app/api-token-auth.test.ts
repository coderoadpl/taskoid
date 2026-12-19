import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { Identity } from '@taskoid/domain';
import { API_TOKEN_LISTED_ACCESS_ROUTES, API_TOKEN_LISTED_DENIED_ROUTES, API_TOKEN_SCOPE_BY_ROUTE } from '@taskoid/contract';
import type { AuthPort } from '#core/ports.js';
import { apiTokenRouteGate, apiTokenScopeGate, createApiTokenAuthPort } from './api-token-auth.js';
import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';
import { createOAuthFixture } from '#core/testing/oauth.js';
import { emptyOAuthRepository } from './testing.js';

const PAT = `taskoid_self_v1_${'a'.repeat(24)}_${'b'.repeat(43)}_00000000`;

const identity = (scopes: readonly string[] | undefined, listed: boolean): Identity => ({
  userId: 'user-a', email: 'ada@example.test', name: 'Ada', emailVerified: true, tenantId: 'tenant-a',
  tenantSlug: 'acme', tenantName: 'Acme', staffRole: null, memberId: 'member-a', ...(scopes === undefined ? {} : { scopes }),
  ...(listed ? { projectAccess: { mode: 'listed', projectIds: ['00000000-0000-4000-8000-000000000001'] } } : {}),
});

const gated = (scopes: readonly string[] | undefined, listed = false) => {
  const app = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
  app.use('/api/*', apiTokenRouteGate());
  app.use('/api/*', async (c, next) => {
    c.set('identity', identity(scopes, listed));
    c.set('sessionId', null);
    await next();
  });
  app.use('/api/*', apiTokenScopeGate());
  app.all('/api/*', (c) => c.text('reached'));
  return app;
};

const bearer = (token: string) => ({ headers: { authorization: `Bearer ${token}` } });

describe('API token route gate', () => {
  it('refuses a token on routes outside the token surface', async () => {
    const app = gated(['tasks:read']);
    for (const [method, path] of [
      ['POST', BETTER_AUTH_API_PATH_PATTERN.replace('*', 'sign-in/email')], ['GET', '/api/v1/tokens'], ['POST', '/api/v1/tokens'],
      ['GET', '/api/tenants'], ['GET', '/api/v1/unknown'],
    ] as const) {
      const response = await app.request(path, { method, ...bearer(PAT) });
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({ ok: false, code: 'forbidden' });
    }
  });

  it('treats an OAuth access token as an API token', async () => {
    const response = await gated(['tasks:read']).request('/api/v1/tokens', bearer(`tkat_${'a'.repeat(24)}_${'b'.repeat(43)}`));
    expect(response.status).toBe(403);
  });

  it('lets sessions and non-token bearers through untouched', async () => {
    const app = gated(undefined);
    expect(await (await app.request('/api/v1/tokens')).text()).toBe('reached');
    expect(await (await app.request('/api/v1/tokens', bearer('session-token'))).text()).toBe('reached');
  });
});

describe('API token scope gate', () => {
  it('requires the route scope', async () => {
    expect((await gated(['tasks:read']).request('/api/v1/tasks', bearer(PAT))).status).toBe(200);
    expect((await gated(['tasks:read']).request('/api/v1/tasks', { method: 'HEAD', ...bearer(PAT) })).status).toBe(200);
    expect((await gated(['tasks:create']).request('/api/v1/tasks', bearer(PAT))).status).toBe(403);
    expect((await gated([]).request('/api/v1/tasks', bearer(PAT))).status).toBe(403);
    expect((await gated(['tasks:read']).request('/api/v1/tasks', { method: 'POST', ...bearer(PAT) })).status).toBe(403);
  });

  it('keeps a project-limited token on routes that enforce project access', async () => {
    const scopes = ['tasks:read', 'tasks:create', 'tasks:update', 'projects:read', 'projects:update', 'labels:read'];
    expect((await gated(scopes, true).request('/api/v1/tasks', bearer(PAT))).status).toBe(200);
    expect((await gated(scopes, true).request('/api/v1/tasks', { method: 'POST', ...bearer(PAT) })).status).toBe(200);
    expect((await gated(scopes, true).request('/api/v1/projects', bearer(PAT))).status).toBe(200);
    expect((await gated(scopes, true).request('/api/v1/tasks/INB-1', { method: 'PATCH', ...bearer(PAT) })).status).toBe(200);
    expect((await gated(scopes, true).request('/api/v1/statuses', bearer(PAT))).status).toBe(200);
    expect((await gated(scopes, true).request('/api/v1/labels', bearer(PAT))).status).toBe(200);
    expect((await gated(scopes, false).request('/api/v1/tasks/INB-1', { method: 'PATCH', ...bearer(PAT) })).status).toBe(200);
  });

  it('refuses workspace-wide writes to a project-limited token and says why', async () => {
    const scopes = ['projects:create', 'labels:write', 'worklogs:write'];
    for (const [method, path, reason] of [
      ['POST', '/api/v1/projects', 'a new project would fall outside the token project list'],
      ['POST', '/api/v1/labels', 'labels are workspace-wide'], ['PATCH', '/api/v1/labels/lbl_1', 'labels are workspace-wide'],
      ['DELETE', '/api/v1/labels/lbl_1', 'labels are workspace-wide'], ['POST', '/api/v1/labels/lbl_1/restore', 'labels are workspace-wide'],
      ['PUT', '/api/v1/t3-host-mappings/host-1', 'T3 host mappings'], ['DELETE', '/api/v1/t3-host-mappings/host-1', 'T3 host mappings'],
    ] as const) {
      const refused = await gated(scopes, true).request(path, { method, ...bearer(PAT) });
      expect(refused.status, `${method} ${path}`).toBe(403);
      expect(await refused.json()).toMatchObject({ ok: false, code: 'forbidden', detail: expect.stringContaining(reason) });
      expect((await gated(scopes, false).request(path, { method, ...bearer(PAT) })).status, `${method} ${path}`).toBe(200);
    }
    const selfIssue = await gated(['pat:issue'], true).request('/api/v1/tokens/self-issue', { method: 'POST', ...bearer(PAT) });
    expect(selfIssue.status).toBe(403);
    expect(await selfIssue.json()).toMatchObject({ code: 'forbidden', detail: expect.stringContaining('outside the token project list') });
    expect((await gated(['pat:issue'], false).request('/api/v1/tokens/self-issue', { method: 'POST', ...bearer(PAT) })).status).toBe(200);
  });

  it('places every token route either on the project-limited surface or on the reasoned denial list', () => {
    const listed = new Set<string>(API_TOKEN_LISTED_ACCESS_ROUTES);
    const denied = new Set(Object.keys(API_TOKEN_LISTED_DENIED_ROUTES));
    const tokenRoutes = Object.entries(API_TOKEN_SCOPE_BY_ROUTE).filter(([, requirement]) => requirement !== null).map(([name]) => name);
    expect(tokenRoutes.filter((name) => listed.has(name) === denied.has(name))).toEqual([]);
    expect([...listed, ...denied].filter((name) => !tokenRoutes.includes(name))).toEqual([]);
  });

  it('serves scope-free routes only when the token surface lists them', async () => {
    expect((await gated([]).request('/api/me', bearer(PAT))).status).toBe(200);
    expect((await gated(['tasks:read']).request('/api/v1/tokens', bearer(PAT))).status).toBe(403);
  });
});

describe('createApiTokenAuthPort', () => {
  const session = (): AuthPort & { getAuthenticatedUser: ReturnType<typeof vi.fn> } => ({
    getAuthenticatedUser: vi.fn(() => Promise.resolve({ userId: 'session-user', email: 'a@b.c', name: 'A', emailVerified: true })),
  });
  const tokenDeps = {
    apiTokens: {
      findPrincipal: vi.fn(() => Promise.resolve(null)),
      listForUser: vi.fn(), findForUser: vi.fn(), countExistingProjects: vi.fn(), insert: vi.fn(), rotate: vi.fn(), revoke: vi.fn(), touch: vi.fn(), selfIssue: vi.fn(),
    },
    apiTokenSettings: null,
    oauth: emptyOAuthRepository,
    oauthSettings: null,
    clock: { nowIso: () => '2026-12-19T10:00:00.000Z' },
  };

  it('never falls back to the session for a token-shaped bearer', async () => {
    const port = session();
    const auth = createApiTokenAuthPort(port, tokenDeps);
    expect(await auth.getAuthenticatedUser(new Headers({ authorization: `Bearer ${PAT}` }))).toBeNull();
    expect(await auth.getAuthenticatedUser(new Headers({ authorization: 'Bearer taskoid_bogus', cookie: 'session=1' }))).toBeNull();
    expect(port.getAuthenticatedUser).not.toHaveBeenCalled();
  });

  it('routes an OAuth access token to the OAuth server only', async () => {
    const port = session();
    const findAccessPrincipal = vi.fn(() => Promise.resolve(null));
    const auth = createApiTokenAuthPort(port, { ...tokenDeps, oauth: { ...emptyOAuthRepository, findAccessPrincipal }, oauthSettings: createOAuthFixture().settings });
    expect(await auth.getAuthenticatedUser(new Headers({ authorization: `Bearer tkat_${'a'.repeat(24)}_${'b'.repeat(43)}` }))).toBeNull();
    expect(findAccessPrincipal).toHaveBeenCalledWith('a'.repeat(24));
    expect(tokenDeps.apiTokens.findPrincipal).not.toHaveBeenCalled();
    expect(port.getAuthenticatedUser).not.toHaveBeenCalled();
  });

  it('hands every other request to the session port', async () => {
    const port = session();
    const auth = createApiTokenAuthPort(port, tokenDeps);
    const headers = new Headers({ cookie: 'session=1' });
    expect(await auth.getAuthenticatedUser(headers, { dryRun: true })).toMatchObject({ userId: 'session-user' });
    expect(port.getAuthenticatedUser).toHaveBeenCalledWith(headers, { dryRun: true });
  });
});
