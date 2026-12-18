import type { serve } from '@hono/node-server';
import { trustedAuthHeaders, type TrustedProxyMatcher } from './auth-network.js';

type NativeFetch = Parameters<typeof serve>[0]['fetch'];
const loopbackRequests = new WeakSet<Request>();
const servePeers = new WeakMap<Request, string>();

const matchesOriginForm = (target: string | undefined, url: URL) => {
  if (!target?.startsWith('/') || target.startsWith('//') || target.includes('#')) return false;
  const queryStart = target.indexOf('?');
  const rawPath = queryStart === -1 ? target : target.slice(0, queryStart);
  return rawPath === url.pathname && new URL(target, url.origin).search === url.search;
};

export const isNativeLoopbackIngress = (req: Request) => loopbackRequests.has(req);
export const nativeServePeer = (req: Request) => servePeers.get(req);
export const inheritNativeIngress = (from: Request, to: Request) => {
  if (loopbackRequests.has(from)) loopbackRequests.add(to);
  const peer = servePeers.get(from);
  if (peer !== undefined) servePeers.set(to, peer);
};

export const nativePublicFetch = (
  fetch: NativeFetch,
  privateListener: boolean,
  isTrustedProxy: TrustedProxyMatcher,
): NativeFetch => (request, bindings) => {
  const { incoming } = bindings;
  const { socket } = incoming;
  const loopback = privateListener && socket.localAddress === '127.0.0.1' && socket.remoteAddress === '127.0.0.1' &&
    matchesOriginForm(incoming.url, new URL(request.url));
  const servePeer = loopback ? request.headers.get('x-forwarded-for') : null;
  const headers = trustedAuthHeaders(request.headers, socket.remoteAddress, isTrustedProxy);
  const forwarded = new Request(request, { headers });
  if (loopback) {
    loopbackRequests.add(forwarded);
    if (servePeer !== null) servePeers.set(forwarded, servePeer);
  }
  return fetch(forwarded, bindings);
};
