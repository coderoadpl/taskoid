import type { serve } from '@hono/node-server';
import { trustedAuthHeaders } from './auth-network.js';

type NativeFetch = Parameters<typeof serve>[0]['fetch'];
const loopbackRequests = new WeakSet<Request>();

export const isNativeLoopbackIngress = (req: Request) => loopbackRequests.has(req);

export const nativePublicFetch = (fetch: NativeFetch, privateListener: boolean): NativeFetch => (request, bindings) => {
  const { incoming } = bindings;
  const { socket } = incoming;
  const headers = trustedAuthHeaders(request.headers, socket.remoteAddress);
  const forwarded = new Request(request, { headers });
  if (privateListener && socket.localAddress === '127.0.0.1' && socket.remoteAddress === '127.0.0.1') {
    const { pathname, search } = new URL(forwarded.url);
    if (!pathname.startsWith('//') && incoming.url === pathname + search) loopbackRequests.add(forwarded);
  }
  return fetch(forwarded, bindings);
};
