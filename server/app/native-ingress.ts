import type { serve } from '@hono/node-server';
import { trustedAuthHeaders } from './auth-network.js';

type NativeFetch = Parameters<typeof serve>[0]['fetch'];
const loopbackRequests = new WeakSet<Request>();

const matchesOriginForm = (target: string | undefined, url: URL) => {
  if (!target?.startsWith('/') || target.startsWith('//') || target.includes('#')) return false;
  const queryStart = target.indexOf('?');
  const rawPath = queryStart === -1 ? target : target.slice(0, queryStart);
  return rawPath === url.pathname && new URL(target, url.origin).search === url.search;
};

export const isNativeLoopbackIngress = (req: Request) => loopbackRequests.has(req);

export const nativePublicFetch = (fetch: NativeFetch, privateListener: boolean): NativeFetch => (request, bindings) => {
  const { incoming } = bindings;
  const { socket } = incoming;
  const headers = trustedAuthHeaders(request.headers, socket.remoteAddress);
  const forwarded = new Request(request, { headers });
  if (privateListener && socket.localAddress === '127.0.0.1' && socket.remoteAddress === '127.0.0.1') {
    if (matchesOriginForm(incoming.url, new URL(forwarded.url))) loopbackRequests.add(forwarded);
  }
  return fetch(forwarded, bindings);
};
