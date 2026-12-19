import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { API_PATHS, API_ROUTES, currentMeSchema, envelopeSchema, publicTenantDiscoveryPath } from '@taskoid/contract';
import { encodePublicId } from '@taskoid/domain';
import type { TailnetPeer, TailnetPeerLookup } from '#core/tailnet-peer-port.js';
import type { TailscaleOwnerReader } from '#core/tailscale-owner-port.js';
import { DEFAULT_AUTH_TRUSTED_PROXIES } from '#core/config.js';
import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';
import { buildApp } from './app.js';
import { trustedProxyMatcher } from './auth-network.js';
import { MCP_PATH } from './mcp-path.js';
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
const tailnetSuffix = 'example-tailnet.ts.net';
const taggedAddress = '100.100.1.2';
const taggedHost = 'bound-host';
const taggedPeer = {
  kind: 'tagged', name: `untrusted-node-name.${tailnetSuffix}.`, tags: ['tag:bound'], sharer: false, stableId: 'nFixture',
} as const;

const fixture = (enableTagged = true) => {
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
  const lookup = vi.fn<TailnetPeerLookup['lookup']>().mockResolvedValue(taggedPeer);
  const taggedAgents = new Map(enableTagged ? [['tag:bound', taggedHost], ['tag:other', 'other-host']] : []);
  deps.tailscaleOwner = {
    settings: { origin, host, login, userId, workspaceId, port, taggedAgents, tailnetSuffix, localApiSocket: enableTagged ? '/fixture.sock' : null },
    reader, peers: { lookup },
  };
  const app = buildApp(deps);
  const fetch = nativePublicFetch(app.fetch, true, trustedProxyMatcher([DEFAULT_AUTH_TRUSTED_PROXIES]));
  const native = async (path: string, init?: RequestInit, network: { peer?: string; listener?: string; authority?: string; target?: string; omitLogin?: boolean } = {}) => {
    const authority = network.authority ?? host;
    const socket = Object.defineProperties(new Socket(), {
      remoteAddress: { value: network.peer ?? '127.0.0.1' },
      localAddress: { value: network.listener ?? '127.0.0.1' },
    });
    const incoming = new IncomingMessage(socket);
    incoming.url = network.target ?? path;
    const headers = new Headers({ host: authority });
    if (!network.omitLogin) headers.set('Tailscale-User-Login', login);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    const response = await fetch(new Request(`http://${authority}${path}`, { ...init, headers }), { incoming, outgoing: new ServerResponse(incoming) });
    if (!(response instanceof Response)) throw new Error('Expected HTTP response');
    return response;
  };
  return { app, deps, actor, reader, native, betterAuth, legacyWrite, ping, provision, lookup };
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

  it.each(['/llms.txt', '/openapi.json', API_ROUTES.openapi.path])('serves %s to an owner device and a registered tagged agent through Serve', async (path) => {
    const { native, reader } = fixture();
    for (const response of [await native(path), await native(path, tagged(), noLogin)]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('max-age');
    }
    expect((await native(path, { method: 'HEAD' })).status).toBe(200);
    expect((await native(path, { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'GET' } })).status).toBe(204);
    expect(reader.findOwner).not.toHaveBeenCalled();
  });

  it.each(['/llms.txt', '/openapi.json', API_ROUTES.openapi.path])('refuses %s without a trusted Serve identity, host and read method', async (path) => {
    const { app, native } = fixture();
    expect((await app.request(`http://${host}${path}`, { headers: { 'Tailscale-User-Login': login } })).status).toBe(401);
    expect((await native(path, {}, noLogin)).status).toBe(401);
    expect((await native(path, { headers: { 'Tailscale-User-Login': 'intruder@example.test' } })).status).toBe(401);
    expect((await native(path, {}, { authority: 'other.example-tailnet.ts.net' })).status).toBe(403);
    expect((await native(path, { method: 'POST', headers: attribution, body: '{}' })).status).toBe(404);
    expect((await native(`${path}/extra`)).status).toBe(404);
  });

  it('does not expose legacy writes, Better Auth, tenant profiles, or the SPA', async () => {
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

const noLogin = { omitLogin: true };
const tagged = (address = taggedAddress) => ({ headers: { 'X-Forwarded-For': address } });
const labelWrite = (headers: Record<string, string> = {}) => ({
  method: 'POST', headers: { ...tagged().headers, 'Taskoid-Actor': 'codex', 'Taskoid-Session': 'tagged-session', ...headers },
  body: JSON.stringify({ name: 'Tagged label' }),
});

describe('Tailscale tagged-agent request boundary', () => {
  it('resolves neither verified owner headers nor mismatching login headers through LocalAPI', async () => {
    const { native, lookup } = fixture();
    lookup.mockResolvedValue({ kind: 'unavailable', reason: 'down' });
    expect((await native(API_PATHS.me, tagged())).status).toBe(200);
    for (const value of ['not-the-owner@example.test', '']) {
      expect((await native(API_PATHS.me, { headers: { ...tagged().headers, 'Tailscale-User-Login': value } })).status).toBe(401);
    }
    expect((await native(API_PATHS.healthLive, tagged(), noLogin)).status).toBe(200);
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each([taggedAddress, '100.64.0.0', '100.127.255.255', 'fd7a:115c:a1e0::12'])('accepts a tagged read from %s', async (address) => {
    const { native, lookup, reader } = fixture();
    const response = await native(API_PATHS.me, tagged(address), noLogin);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { userId, tenant: { id: tenantId, staffRole: 'owner' } } });
    expect(lookup).toHaveBeenCalledExactlyOnceWith(address);
    expect(reader.findAgent).not.toHaveBeenCalled();
  });

  it('returns the workspace without selecting an actor for a tagged current-user read', async () => {
    const { native, deps, reader, lookup } = fixture();
    vi.spyOn(deps.workspaces, 'find').mockResolvedValue({
      id: workspaceId, tenantId, slug: tenantId, name: 'Example Workspace', locale: 'en', timezone: 'UTC',
      weekStart: 1, createdAt: '2026-12-05T00:00:00.000Z',
    });
    vi.spyOn(deps.workspaces, 'findInbox').mockResolvedValue({
      id: '019b0000-0000-7000-8000-000000000033', tenantId, name: 'Inbox', key: 'INB',
    });
    const schema = envelopeSchema(currentMeSchema);
    const agent = await native(API_PATHS.currentMe, tagged(), noLogin);
    expect(agent.status).toBe(200);
    expect(schema.parse(await agent.json())).toMatchObject({ ok: true, data: { actor: null, workspace: { id: encodePublicId('wsp', workspaceId) } } });
    expect(reader.findAgent).not.toHaveBeenCalled();
    const owner = await native(API_PATHS.currentMe);
    expect(owner.status).toBe(200);
    expect(schema.parse(await owner.json())).toMatchObject({ ok: true, data: { actor: { kind: 'human' } } });
    expect(lookup).toHaveBeenCalledExactlyOnceWith(taggedAddress);
  });

  it('does not expose human actor-specific read metadata to a tag', async () => {
    const { native, deps, actor } = fixture();
    vi.spyOn(deps.changes, 'head').mockResolvedValue('1');
    vi.spyOn(deps.changes, 'replay').mockResolvedValue({ head: '1', expired: false, rows: [{
      seq: '1', entityType: 'label', entityId: actor.id, action: 'label.create', at: '2026-12-05T00:00:00.000Z',
      actorId: actor.id, actorKind: 'human', requestId: 'owner-request', projectIds: [], projectMatch: 'any', taskIds: [],
    }] });
    const path = `${API_PATHS.changes}?since=0`;
    const owner = await native(path);
    expect(owner.status).toBe(200);
    expect(await owner.json()).toMatchObject({ data: { items: [{ requestId: 'owner-request' }] } });
    const agent = await native(path, tagged(), noLogin);
    expect(agent.status).toBe(200);
    expect(await agent.json()).toMatchObject({ data: { items: [{ requestId: null }] } });
  });

  it.each([undefined, taggedHost])('uses the bound actor and audit host for Taskoid-Host %s', async (claim) => {
    const { native, actor, deps, reader } = fixture();
    const agentId = '019b0000-0000-7000-8000-000000000033';
    deps.ids.nextId = () => '019b0000-0000-7000-8000-000000000044';
    const snapshot = deps.catalog.snapshot;
    deps.catalog.snapshot = async (...args) => ({ ...await snapshot(...args), workspaceId });
    const apply = vi.spyOn(deps.catalog, 'apply');
    reader.findAgent.mockResolvedValue({ ...actor, id: agentId, kind: 'agent', userId: null, agentKind: 'codex', hostLabel: taggedHost });
    const response = await native(API_PATHS.labelCreate, labelWrite(claim === undefined ? {} : { 'Taskoid-Host': claim }), noLogin);
    expect(response.status).toBe(200);
    expect(reader.findAgent).toHaveBeenCalledExactlyOnceWith(tenantId, 'codex', taggedHost);
    expect(apply.mock.calls[0]?.[0].request).toMatchObject({ actorId: agentId, actorUserId: userId, host: taggedHost, sessionId: 'tagged-session' });
  });

  it.each([
    { 'Taskoid-Actor': 'human' }, { 'Taskoid-Host': 'other-host' }, { 'Taskoid-Host': 'Bound-Host' },
    { 'Taskoid-Host': '' }, { 'Taskoid-Host': 'invalid host' },
  ])('refuses incorrect tagged attribution (%j)', async (headers) => {
    const { native, reader, deps } = fixture();
    const apply = vi.spyOn(deps.catalog, 'apply');
    expect((await native(API_PATHS.labelCreate, labelWrite(headers), noLogin)).status).toBe(403);
    expect(reader.findAgent).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('requires an agent kind, session and enabled actor for the bound host', async () => {
    const { native, reader } = fixture();
    for (const headers of [{ 'Taskoid-Actor': '' }, { 'Taskoid-Session': '' }]) {
      expect((await native(API_PATHS.labelCreate, labelWrite(headers), noLogin)).status).toBe(400);
    }
    expect(reader.findAgent).not.toHaveBeenCalled();
    expect((await native(API_PATHS.labelCreate, labelWrite(), noLogin)).status).toBe(403);
    expect(reader.findAgent).toHaveBeenCalledExactlyOnceWith(tenantId, 'codex', taggedHost);
  });

  const peerDenials: [TailnetPeer, number][] = [
    [{ kind: 'unavailable', reason: 'down' }, 503], [{ kind: 'unknown' }, 401], [{ kind: 'user', login }, 401],
    [{ ...taggedPeer, sharer: true }, 401], [{ ...taggedPeer, name: 'shared.other-tailnet.ts.net.' }, 401],
    [{ ...taggedPeer, tags: ['tag:unlisted'] }, 401], [{ ...taggedPeer, tags: ['tag:bound', 'tag:other'] }, 403],
  ];
  it.each(peerDenials)('refuses a peer that did not resolve to one eligible tag (%j)', async (peer, status) => {
    const { native, lookup, reader } = fixture();
    lookup.mockResolvedValue(peer);
    expect((await native(API_PATHS.me, tagged(), noLogin)).status).toBe(status);
    expect(lookup).toHaveBeenCalledExactlyOnceWith(taggedAddress);
    expect(reader.findOwner).not.toHaveBeenCalled();
  });

  it.each([
    undefined, '', '100.100.1.2, 100.100.1.2', '100.100.1.2:443', '[fd7a:115c:a1e0::12]', '[fd7a:115c:a1e0::12]:443',
    'fd7a:115c:a1e0::12%en0', 'fd7a:115c:a1e1::12', '::ffff:100.100.1.2', '100.63.255.255', '100.128.0.0', '192.0.2.1',
  ])('rejects invalid Serve address %s without LocalAPI', async (address) => {
    const { native, lookup } = fixture();
    const init = address === undefined ? undefined : tagged(address);
    expect((await native(API_PATHS.me, init, noLogin)).status).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('does not look up a peer outside native loopback', async () => {
    const { app, native, lookup } = fixture();
    expect((await app.fetch(new Request(origin + API_PATHS.me, tagged()))).status).toBe(401);
    expect((await native(API_PATHS.me, tagged(), { ...noLogin, listener: '0.0.0.0' })).status).toBe(401);
    expect((await native(API_PATHS.me, tagged(), { ...noLogin, target: origin + API_PATHS.me })).status).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('does not look up a peer when the allow-list is empty', async () => {
    const { native, lookup } = fixture(false);
    expect((await native(API_PATHS.me, tagged(), noLogin)).status).toBe(401);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('keeps the authority, foreign origin and audited-write gates', async () => {
    const { native, reader } = fixture();
    expect((await native(API_PATHS.me, tagged(), { ...noLogin, authority: 'localhost:46317' })).status).toBe(403);
    expect((await native(API_PATHS.labelCreate, labelWrite({ origin: 'https://other.example.test' }), noLogin)).status).toBe(403);
    expect((await native(API_PATHS.labelCreate, labelWrite({ origin, 'sec-fetch-site': 'same-site' }), noLogin)).status).toBe(403);
    expect((await native(API_PATHS.todos, labelWrite(), noLogin)).status).toBe(404);
    expect(reader.findOwner).not.toHaveBeenCalled();
  });
});

describe('Tailscale MCP endpoint', () => {
  const findTasks = (headers: Record<string, string> = {}) => ({
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'find_tasks', arguments: {} } }),
  });

  it('serves tools to a native tailnet caller through the pinned identity', async () => {
    const { native, reader, betterAuth } = fixture();
    const response = await native(MCP_PATH, findTasks({ origin }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: 1, result: { structuredContent: { ok: true } } });
    expect(reader.findOwner).toHaveBeenCalledWith(workspaceId, userId, host);
    expect(betterAuth).not.toHaveBeenCalled();
  });

  it('refuses callers outside the native ingress and foreign origins', async () => {
    const { app, native, reader } = fixture();
    const outside = await app.request(`${origin}${MCP_PATH}`, findTasks({ host }));
    expect(outside.status).toBe(401);
    expect(await outside.json()).toMatchObject({ code: 'auth_required' });
    expect((await native(MCP_PATH, findTasks({ origin: 'https://other.example' }))).status).toBe(403);
    expect(reader.findOwner).not.toHaveBeenCalled();
  });
});
