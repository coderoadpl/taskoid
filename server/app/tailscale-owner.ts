import { BlockList, isIP } from 'node:net';
import type { MiddlewareHandler } from 'hono';
import { TrieRouter } from 'hono/router/trie-router';
import { API_PATHS, API_ROUTES, TENANT_HEADER, tailscaleWriteAttributionSchema, writeQuerySchema } from '@taskoid/contract';
import { appError, err, forbidden, notFound, ok, unauthorized, validation, type AppError, type Identity, type Result } from '@taskoid/domain';
import { decideTaggedAgent } from '#core/tagged-agent.js';
import type { TailnetPeerLookup } from '#core/tailnet-peer-port.js';
import type { TailscaleOwnerReader } from '#core/tailscale-owner-port.js';
import type { TailscaleSettings } from './env.js';
import { isNativeLoopbackIngress, nativeServePeer } from './native-ingress.js';
import { DISCOVERY_PATHS } from './llms-txt.js';
import { respond } from './respond.js';
import { MCP_PATH } from './mcp-path.js';

export interface TailscaleOwner {
  settings: TailscaleSettings;
  reader: TailscaleOwnerReader;
  peers: TailnetPeerLookup | null;
}

type Vars = { Variables: { identity: Identity; sessionId: string | null } };
const auditedWrites = new TrieRouter<true>();
for (const route of Object.values(API_ROUTES)) {
  if (route.method !== 'GET' && route.path.startsWith('/api/v1/') && 'contract' in route &&
    'query' in route.contract && route.contract.query === writeQuerySchema) {
    auditedWrites.add(route.method, route.path, true);
  }
}
const healthPaths = new Set<string>([API_PATHS.health, API_PATHS.healthLive, API_PATHS.healthReady]);
const readMethods = new Set(['GET', 'HEAD']);
const discoveryMethods = new Set(['GET', 'HEAD', 'OPTIONS']);
const tailnetV4 = new BlockList();
const tailnetV6 = new BlockList();
tailnetV4.addSubnet('100.64.0.0', 10, 'ipv4');
tailnetV6.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

const isTailnetAddress = (address: string) => {
  const family = isIP(address);
  return family === 4 ? tailnetV4.check(address, 'ipv4') :
    family === 6 && !address.includes('%') && tailnetV6.check(address, 'ipv6');
};

type Principal = { kind: 'owner-device' } | { kind: 'tagged-agent'; hostLabel: string };
const tailnetPrincipal = async (request: Request, { settings, peers }: TailscaleOwner): Promise<Result<Principal, AppError>> => {
  const login = request.headers.get('Tailscale-User-Login');
  if (login !== null) return login === settings.login ? ok({ kind: 'owner-device' }) : err(unauthorized());
  if (settings.taggedAgents.size === 0) return err(unauthorized());
  const address = nativeServePeer(request);
  if (address === undefined || !isTailnetAddress(address)) return err(unauthorized());
  const peer = await peers?.lookup(address);
  if (peer === undefined || peer.kind === 'unavailable') return err(appError('unavailable', 'Tailnet identity is unavailable', { reason: 'tailnet_identity_unavailable' }));
  if (peer.kind !== 'tagged') return err(unauthorized());
  const decision = decideTaggedAgent(settings.taggedAgents, settings.tailnetSuffix, peer);
  if ('ok' in decision) return ok({ kind: 'tagged-agent', hostLabel: decision.ok });
  return err(decision.deny === 'ambiguous' ? forbidden('Tailnet node matches several configured tags') : unauthorized());
};

export const tailscaleAuthorization = (deps: TailscaleOwner): MiddlewareHandler<Vars> => async (c, next) => {
  const { settings, reader } = deps;
  if (c.req.path === MCP_PATH) return next();
  const native = isNativeLoopbackIngress(c.req.raw);
  const host = c.req.header('host');
  const url = new URL(c.req.url);
  const pinnedHost = host === settings.host && host === url.host;
  const loopbackHealth = native && host === url.host && (host === `127.0.0.1:${settings.port}` || host === `localhost:${settings.port}`);
  if (readMethods.has(c.req.method) && healthPaths.has(c.req.path) && (pinnedHost || loopbackHealth)) return next();
  if (!native) return respond(c.req, err(unauthorized()));
  const principal = await tailnetPrincipal(c.req.raw, deps);
  if (!principal.ok) return respond(c.req, principal);
  if (!pinnedHost) return respond(c.req, err(forbidden('Request authority does not match the configured origin')));
  if (discoveryMethods.has(c.req.method) && DISCOVERY_PATHS.has(c.req.path)) return next();
  if (!c.req.path.startsWith('/api/')) return respond(c.req, err(notFound()));

  const write = !readMethods.has(c.req.method);
  if (write && auditedWrites.match(c.req.method, c.req.path)[0].length === 0) return respond(c.req, err(notFound()));
  const origin = c.req.header('origin');
  const site = c.req.header('sec-fetch-site');
  if (write && ((origin !== undefined && origin !== settings.origin) || (site !== undefined && site !== 'same-origin'))) {
    return respond(c.req, err(forbidden('Writes require the configured Origin and same-origin fetch metadata when present')));
  }

  const owner = await reader.findOwner(settings.workspaceId, settings.userId, url.hostname);
  if (!owner) return respond(c.req, err(forbidden('Configured workspace owner is unavailable')));
  const selector = c.req.header(TENANT_HEADER);
  if (selector !== undefined && selector !== owner.tenantSlug) return respond(c.req, err(forbidden('Tenant does not match the configured workspace')));
  const boundHost = principal.value.kind === 'tagged-agent' ? principal.value.hostLabel : undefined;
  if (!write) {
    c.set('identity', boundHost === undefined ? owner : { ...owner, actor: null });
    c.set('sessionId', null);
    return next();
  }

  const kindHeader = c.req.header('Taskoid-Actor');
  const hostHeader = c.req.header('Taskoid-Host');
  if (boundHost !== undefined) {
    if (kindHeader === 'human') return respond(c.req, err(forbidden('Human writes require an owner device')));
    if (hostHeader !== undefined && hostHeader !== boundHost) return respond(c.req, err(forbidden('Taskoid-Host does not match the tailnet node')));
  }
  const attribution = tailscaleWriteAttributionSchema.safeParse({ actor: kindHeader, host: boundHost ?? hostHeader, session: c.req.header('Taskoid-Session') });
  if (!attribution.success) {
    const required = boundHost === undefined ? 'Taskoid-Actor, Taskoid-Host and Taskoid-Session' : 'Taskoid-Actor and Taskoid-Session';
    return respond(c.req, err(validation(`Writes require valid ${required} headers`)));
  }
  const { actor: kind, host: actorHost, session } = attribution.data;
  const actor = kind === 'human' ? owner.actor : await reader.findAgent(owner.tenantId, kind, actorHost);
  if (!actor) return respond(c.req, err(forbidden('No enabled actor is provisioned for this attribution')));
  if (boundHost !== undefined) c.req.raw.headers.set('Taskoid-Host', boundHost);
  c.set('identity', { ...owner, actor });
  c.set('sessionId', session);
  await next();
};
