import type { MiddlewareHandler } from 'hono';
import { TrieRouter } from 'hono/router/trie-router';
import { z } from 'zod';
import { API_PATHS, API_ROUTES, TENANT_HEADER, writeQuerySchema } from '@taskoid/contract';
import { actorSchema, err, forbidden, notFound, unauthorized, validation, type Identity } from '@taskoid/domain';
import type { TailscaleOwnerReader } from '#core/tailscale-owner-port.js';
import type { TailscaleSettings } from './env.js';
import { isNativeLoopbackIngress } from './native-ingress.js';
import { respond } from './respond.js';

export interface TailscaleOwner {
  settings: TailscaleSettings;
  reader: TailscaleOwnerReader;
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
const writeAttribution = z.object({
  actor: z.enum(['human', ...actorSchema.shape.agentKind.unwrap().exclude(['other']).options]),
  host: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/),
  session: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+\-]{0,254}$/),
});

export const tailscaleAuthorization = ({ settings, reader }: TailscaleOwner): MiddlewareHandler<Vars> => async (c, next) => {
  const native = isNativeLoopbackIngress(c.req.raw);
  const host = c.req.header('host');
  const url = new URL(c.req.url);
  const pinnedHost = host === settings.host && host === url.host;
  const loopbackHealth = native && host === url.host && (host === `127.0.0.1:${settings.port}` || host === `localhost:${settings.port}`);
  if (readMethods.has(c.req.method) && healthPaths.has(c.req.path) && (pinnedHost || loopbackHealth)) return next();
  if (!native || c.req.header('Tailscale-User-Login') !== settings.login) return respond(c.req, err(unauthorized()));
  if (!pinnedHost) return respond(c.req, err(forbidden('Request authority does not match the configured origin')));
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
  c.set('identity', owner);
  c.set('sessionId', null);
  if (write) {
    const attribution = writeAttribution.safeParse({ actor: c.req.header('Taskoid-Actor'), host: c.req.header('Taskoid-Host'), session: c.req.header('Taskoid-Session') });
    if (!attribution.success) return respond(c.req, err(validation('Writes require valid Taskoid-Actor, Taskoid-Host and Taskoid-Session headers')));
    const { actor: kind, host: claimedHost, session } = attribution.data;
    const actor = kind === 'human' ? owner.actor : await reader.findAgent(owner.tenantId, kind, claimedHost);
    if (!actor) return respond(c.req, err(forbidden('No enabled actor is provisioned for this attribution')));
    c.set('identity', { ...owner, actor });
    c.set('sessionId', session);
  }
  await next();
};
