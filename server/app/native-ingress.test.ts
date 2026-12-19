import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { trustedProxyMatcher } from './auth-network.js';
import { isNativeLoopbackIngress, nativePublicFetch, nativeServePeer } from './native-ingress.js';

const origin = 'http://service.example-tailnet.ts.net';
const peer = '100.100.1.2';
const path = '/api/v1/me';
const capture = async ({
  privateListener = true, local = '127.0.0.1', remote = '127.0.0.1', target = path, headers = { 'x-forwarded-for': peer }, proxies = ['10.247.0.3'],
} = {}) => {
  const socket = Object.defineProperties(new Socket(), {
    localAddress: { value: local }, remoteAddress: { value: remote },
  });
  const incoming = new IncomingMessage(socket);
  incoming.url = target;
  const fetch = vi.fn<(request: Request) => Response>(() => new Response());
  const input = new Request(origin + path, { headers });
  await nativePublicFetch(fetch, privateListener, trustedProxyMatcher(proxies))(input, { incoming, outgoing: new ServerResponse(incoming) });
  const forwarded = fetch.mock.calls[0]?.[0];
  if (!forwarded) throw new Error('Expected forwarded request');
  return { input, forwarded };
};

describe('Tailscale Serve address at native ingress', () => {
  it('associates the original Serve address only with the marked request', async () => {
    const { input, forwarded } = await capture();
    expect(isNativeLoopbackIngress(forwarded)).toBe(true);
    expect(nativeServePeer(forwarded)).toBe(peer);
    expect(forwarded.headers.get('x-forwarded-for')).toBe('127.0.0.1');
    expect(nativeServePeer(input)).toBeUndefined();
    expect(nativeServePeer(forwarded.clone())).toBeUndefined();
  });

  it.each([{ privateListener: false }, { local: '0.0.0.0' }, { remote: '192.0.2.1' }, { target: origin + path }])(
    'does not establish a peer outside the native-loopback gate (%j)', async (options) => {
      const { forwarded } = await capture(options);
      expect(isNativeLoopbackIngress(forwarded)).toBe(false);
      expect(nativeServePeer(forwarded)).toBeUndefined();
    },
  );
});

describe('trusted proxies at native ingress', () => {
  it('keeps the forwarded chain only from a configured proxy', async () => {
    const trusted = await capture({ privateListener: false, remote: '10.1.2.3', proxies: ['10.1.0.0/16'] });
    expect(trusted.forwarded.headers.get('x-forwarded-for')).toBe(peer);
    const untrusted = await capture({ privateListener: false, remote: '10.2.2.3', proxies: ['10.1.0.0/16'] });
    expect(untrusted.forwarded.headers.get('x-forwarded-for')).toBe('10.2.2.3');
  });
});
