import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { API_PATHS, API_ROUTES, publicTenantDiscoveryPath } from '@taskoid/contract';
import type { TailscaleOwnerReader } from '#core/tailscale-owner-port.js';
import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';
import { buildApp } from './app.js';
import { LIVE_STREAM_DEFAULTS } from './composition.js';
import { nativePublicFetch } from './native-ingress.js';
import { baseDeps } from './testing.js';

const host = 'service.example-tailnet.ts.net';
const origin = `https://${host}`;
const login = 'fixture@example.test';
const port = 46317;
const userId = 'owner-fixture';
const tenantId = 'workspace-fixture';
const workspaceId = '019b0000-0000-7000-8000-000000000022';
const attribution = { 'Taskoid-Actor': 'human', 'Taskoid-Host': 'fixture-host', 'Taskoid-Session': 'session-1' };
const authPath = BETTER_AUTH_API_PATH_PATTERN.replace('*', 'get-session');

const fixture = () => {
  const deps = baseDeps();
  const actor = {
    id: '019b0000-0000-7000-8000-000000000011', tenantId, userId, kind: 'human' as const, displayName: 'Owner',
    agentKind: null, hostLabel: null, disabledAt: null, color: 'gray',
  };
  const reader = {
    findOwner: vi.fn<TailscaleOwnerReader['findOwner']>().mockResolvedValue({
      actor, userId, email: 'account@example.test', emailVerified: true, name: 'Owner', tenantId,
      tenantSlug: 'workspace-fixture', tenantName: 'Example Workspace', staffRole: 'owner', memberId: null,
    }),
    findAgent: vi.fn<TailscaleOwnerReader['findAgent']>().mockResolvedValue(null),
  };
  const betterAuth = vi.spyOn(deps.authPort, 'getAuthenticatedUser').mockResolvedValue({
    userId, email: 'account@example.test', emailVerified: true, name: 'Owner', sessionId: 'better-auth-session',
  });
  const legacyWrite = vi.spyOn(deps.todos, 'create');
  const ping = vi.spyOn(deps.health, 'pingDatabase');
  const provision = vi.spyOn(deps.workspaces, 'applyHumanActor');
  deps.liveStream = LIVE_STREAM_DEFAULTS;
  deps.tailscaleOwner = { settings: { origin, host, login, userId, workspaceId, port }, reader };
  const app = buildApp(deps);
  const fetch = nativePublicFetch(app.fetch, true);
  const native = async (path: string, init?: RequestInit, network: { peer?: string; listener?: string; authority?: string; target?: string } = {}) => {
    const authority = network.authority ?? host;
    const socket = Object.defineProperties(new Socket(), {
      remoteAddress: { value: network.peer ?? '127.0.0.1' },
      localAddress: { value: network.listener ?? '127.0.0.1' },
    });
    const incoming = new IncomingMessage(socket);
    incoming.url = network.target ?? path;
    const headers = new Headers({ host: authority, 'Tailscale-User-Login': login });
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    const response = await fetch(new Request(`http://${authority}${path}`, { ...init, headers }), { incoming, outgoing: new ServerResponse(incoming) });
    if (!(response instanceof Response)) throw new Error('Expected HTTP response');
    return response;
  };
  return { app, deps, actor, reader, native, betterAuth, legacyWrite, ping, provision };
};

const write = (headers: Record<string, string> = {}) => ({
  method: 'POST', headers: { ...attribution, ...headers }, body: JSON.stringify({ title: 'fixture' }),
});

describe('Tailscale single-owner request boundary', () => {
  it('uses the pinned identity without cookies, fallback, or provisioning', async () => {
    const { native, reader, betterAuth, provision } = fixture();
    const response = await native(API_PATHS.me, { headers: { cookie: 'ignored=1', 'x-tenant': 'workspace-fixture' } });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { userId, tenant: { id: tenantId, staffRole: 'owner' } } });
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(reader.findOwner).toHaveBeenCalledWith(workspaceId, userId, host);
    expect(reader.findAgent).not.toHaveBeenCalled();
    expect(betterAuth).not.toHaveBeenCalled();
    expect(provision).not.toHaveBeenCalled();
  });

  it('keeps direct fetch and other listeners outside the transport boundary', async () => {
    const { app, native, reader } = fixture();
    const headers = { host, 'Tailscale-User-Login': login };
    expect((await app.fetch(new Request(origin + API_PATHS.me, { headers }))).status).toBe(401);
    expect((await native(API_PATHS.me, undefined, { listener: '0.0.0.0' })).status).toBe(401);
    expect((await native(API_PATHS.me, undefined, { peer: '192.0.2.1' })).status).toBe(401);
    expect(reader.findOwner).not.toHaveBeenCalled();
  });

  it('accepts origin-form queries that the URL parser percent-encodes', async () => {
    const { native } = fixture();
    expect((await native(`${API_PATHS.me}?q=O'Brien`)).status).toBe(200);
  });

  it('rejects absolute targets, authority prefixes and noncanonical paths', async () => {
    const { native, reader } = fixture();
    for (const target of [`http://other.example.test${API_PATHS.me}`, `//${host}${API_PATHS.me}`, `/./${API_PATHS.me.slice(1)}`]) {
      expect((await native(API_PATHS.me, undefined, { target })).status).toBe(401);
    }
    expect(reader.findOwner).not.toHaveBeenCalled();
  });

  it('rejects missing or unmatched login, authority mismatch and foreign tenant selection', async () => {
    const { native, reader, betterAuth } = fixture();
    expect((await native(API_PATHS.me, { headers: { 'Tailscale-User-Login': '', cookie: 'ignored=1' } })).status).toBe(401);
    expect((await native(API_PATHS.me, { headers: { 'Tailscale-User-Login': 'different@example.test' } })).status).toBe(401);
    expect((await native(API_PATHS.me, undefined, { authority: 'localhost:46317' })).status).toBe(403);
    expect((await native(API_PATHS.me, { headers: { host: 'different.example.test' } })).status).toBe(403);
    expect(reader.findOwner).not.toHaveBeenCalled();
    expect((await native(API_PATHS.me, { headers: { 'x-tenant': 'another-workspace' } })).status).toBe(403);
    reader.findOwner.mockResolvedValue(null);
    expect((await native(API_PATHS.me)).status).toBe(403);
    expect(betterAuth).not.toHaveBeenCalled();
  });

  it('exposes only read health probes on loopback without owner authentication', async () => {
    const { native, reader, ping } = fixture();
    const headers = { 'Tailscale-User-Login': '', origin: 'https://other.example.test' };
    const live = await native(API_PATHS.healthLive, { headers }, { authority: '127.0.0.1:46317' });
    expect(live.status).toBe(200);
    expect(live.headers.get('cache-control')).toBe('no-store');
    expect(live.headers.get('access-control-allow-origin')).toBeNull();
    expect(ping).not.toHaveBeenCalled();
    expect((await native(API_PATHS.healthLive, { headers, method: 'HEAD' })).status).toBe(200);
    ping.mockResolvedValue(false);
    expect((await native(API_PATHS.healthReady, { headers })).status).toBe(503);
    expect((await native(API_PATHS.health, { headers })).status).toBe(200);
    expect((await native(API_PATHS.health, { headers }, { authority: 'other.example.test' })).status).toBe(401);
    expect((await native(API_PATHS.health, { headers, method: 'POST' })).status).toBe(401);
    expect(reader.findOwner).not.toHaveBeenCalled();
  });

  it('does not expose legacy writes, Better Auth, anonymous discovery, or the SPA', async () => {
    const { native, legacyWrite, betterAuth } = fixture();
    expect((await native(API_PATHS.todos, write())).status).toBe(404);
    expect((await native(API_PATHS.tenants, write())).status).toBe(404);
    expect((await native(authPath, write())).status).toBe(404);
    expect((await native(authPath)).status).toBe(404);
    expect((await native('/')).status).toBe(404);
    const profile = await native(publicTenantDiscoveryPath('another-workspace'), { headers: { origin: 'https://other.example.test' } });
    expect(profile.status).toBe(404);
    expect(profile.headers.get('access-control-allow-origin')).toBeNull();
    expect(legacyWrite).not.toHaveBeenCalled();
    expect(betterAuth).not.toHaveBeenCalled();
  });

  it('rejects foreign browser writes and does not grant CORS preflights', async () => {
    const { native, reader } = fixture();
    const path = API_ROUTES.tasksCreate.path;
    expect((await native(path, write({ origin: 'https://other.example.test', cookie: 'ignored=1' }))).status).toBe(403);
    expect((await native(path, write({ origin, 'sec-fetch-site': 'same-site' }))).status).toBe(403);
    const preflight = await native(path, { method: 'OPTIONS', headers: { origin: 'https://other.example.test' } });
    expect(preflight.status).toBe(404);
    expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    expect(reader.findOwner).not.toHaveBeenCalled();
  });

  it.each([
    ['Taskoid-Actor', ''], ['Taskoid-Actor', 'other'], ['Taskoid-Host', ''], ['Taskoid-Host', 'invalid host'],
    ['Taskoid-Session', ''], ['Taskoid-Session', 'a,b'],
  ])('requires valid %s metadata (%s)', async (key, value) => {
    const { native } = fixture();
    expect((await native(API_ROUTES.tasksCreate.path, write({ [key]: value }))).status).toBe(400);
  });

  it('passes a provisioned agent and the declared metadata to the audited write pipeline', async () => {
    const { native, actor, deps, reader, betterAuth } = fixture();
    const agentId = '019b0000-0000-7000-8000-000000000033';
    const labelId = '019b0000-0000-7000-8000-000000000044';
    const claim = { 'Taskoid-Actor': 'antigravity', 'Taskoid-Host': 'Fixture-Host', 'Taskoid-Session': 'Thread:Example/1' };
    deps.ids.nextId = () => labelId;
    const snapshot = deps.catalog.snapshot;
    deps.catalog.snapshot = async (...args) => ({ ...await snapshot(...args), workspaceId });
    const apply = vi.spyOn(deps.catalog, 'apply');
    reader.findAgent.mockResolvedValue({ ...actor, id: agentId, kind: 'agent', userId: null, agentKind: 'antigravity', hostLabel: claim['Taskoid-Host'] });
    const response = await native(API_PATHS.labelCreate, {
      method: 'POST', headers: { ...claim, origin, 'sec-fetch-site': 'same-origin', cookie: 'ignored=1' }, body: JSON.stringify({ name: 'Example Label' }),
    });
    expect(response.status).toBe(200);
    expect(apply.mock.calls[0]?.[0].request).toMatchObject({
      actorId: agentId, actorUserId: userId, host: claim['Taskoid-Host'], sessionId: claim['Taskoid-Session'], principal: `user:${userId}`,
    });
    expect(betterAuth).not.toHaveBeenCalled();
  });

  it('does not provision an unknown agent during a dry run and leaves changes polling available', async () => {
    const { native, reader, provision } = fixture();
    expect((await native(`${API_ROUTES.tasksCreate.path}?dryRun=true`, write({ 'Taskoid-Actor': 'codex' }))).status).toBe(403);
    expect(reader.findAgent).toHaveBeenCalledWith(tenantId, 'codex', attribution['Taskoid-Host']);
    expect(provision).not.toHaveBeenCalled();
    expect((await native(API_PATHS.changes)).status).toBe(200);
    expect((await native(API_PATHS.eventsStream)).status).toBe(503);
  });
});
