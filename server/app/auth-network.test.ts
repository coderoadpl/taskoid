import { getIp } from 'better-auth/api';
import { describe, expect, it } from 'vitest';

import { authIpAddressSettings } from '#adapters/auth/create-auth.js';

import { DEFAULT_AUTH_TRUSTED_PROXIES, serverEnvSchema } from '#core/config.js';

import { clientAddress, trustedAuthHeaders, trustedProxyMatcher } from './auth-network.js';

const defaultProxies = [DEFAULT_AUTH_TRUSTED_PROXIES];
const isDefaultProxy = trustedProxyMatcher(defaultProxies);

describe('trusted auth client IP headers', () => {
  it('overwrites a spoofed forwarded chain on a direct connection', () => {
    const headers = trustedAuthHeaders(
      new Headers({ 'x-forwarded-for': '198.51.100.1' }),
      '203.0.113.5',
      isDefaultProxy,
    );
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.5');
  });

  it('retains the value Caddy overwrote when the exact proxy connected', () => {
    const headers = trustedAuthHeaders(
      new Headers({ 'x-forwarded-for': '203.0.113.5' }),
      '::ffff:10.247.0.3',
      isDefaultProxy,
    );
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.5');
  });

  it('drops an untrusted header when the socket address is unavailable', () => {
    const headers = trustedAuthHeaders(
      new Headers({ 'x-forwarded-for': '198.51.100.1' }),
      undefined,
      isDefaultProxy,
    );
    expect(headers.has('x-forwarded-for')).toBe(false);
  });

  it('retains the forwarded value from any address inside a configured subnet', () => {
    const isTrusted = trustedProxyMatcher(['10.0.0.0/24', 'fd00::/64']);
    for (const proxy of ['10.0.0.17', '::ffff:10.0.0.200', 'fd00::5']) {
      const headers = trustedAuthHeaders(new Headers({ 'x-forwarded-for': '203.0.113.5' }), proxy, isTrusted);
      expect(headers.get('x-forwarded-for')).toBe('203.0.113.5');
    }
  });

  it('overwrites the chain from an address just outside a configured subnet', () => {
    const isTrusted = trustedProxyMatcher(['10.0.0.0/24']);
    const headers = trustedAuthHeaders(new Headers({ 'x-forwarded-for': '198.51.100.1' }), '::ffff:10.0.1.1', isTrusted);
    expect(headers.get('x-forwarded-for')).toBe('10.0.1.1');
  });

  it('never trusts a non-IP remote address', () => {
    expect(trustedProxyMatcher(['10.0.0.0/8'])('not-an-ip')).toBe(false);
  });
});

describe('AUTH_TRUSTED_PROXIES configuration', () => {
  const parse = (value: string | undefined) => serverEnvSchema.shape.AUTH_TRUSTED_PROXIES.safeParse(value);

  it('defaults to the pinned self-host Caddy address', () => {
    expect(parse(undefined)).toMatchObject({ success: true, data: defaultProxies });
  });

  it('accepts a comma-separated list of IPs and CIDRs', () => {
    expect(parse(' 10.0.0.0/24, 192.0.2.10 ,fd00::/64,::1 ')).toMatchObject({
      success: true, data: ['10.0.0.0/24', '192.0.2.10', 'fd00::/64', '::1'],
    });
  });

  it.each(['', ' , ', '10.0.0.300', '10.0.0.0/33', 'proxy.example.test', '10.0.0.1,*'])('refuses %j', (value) => {
    expect(parse(value).success).toBe(false);
  });
});

describe('the client address the rate limiter buckets on', () => {
  const options = { advanced: { ipAddress: authIpAddressSettings(true, defaultProxies) } };
  const forwarded = (chain: string) => getIp(new Headers({ 'x-forwarded-for': chain }), options);

  it('skips the pinned self-host proxy and keeps the client it forwarded for', () => {
    expect(forwarded('203.0.113.5, 10.247.0.3')).toBe('203.0.113.5');
  });

  it('keeps the hop a platform edge wrote, discarding the prefix the client supplied', () => {
    expect(forwarded('9.9.9.9, 203.0.113.5')).toBe('203.0.113.5');
  });

  it.each(['203.0.113.5', '198.51.100.1, 203.0.113.5', '198.51.100.1, 203.0.113.5, 10.42.0.9', '203.0.113.5, ::ffff:10.42.7.1, 10.42.0.9'])(
    'agrees with the OAuth limiter on the client behind a trusted pod subnet for %s', (chain) => {
      const podSubnet = ['10.42.0.0/16'];
      const headers = trustedAuthHeaders(new Headers({ 'x-forwarded-for': chain }), '::ffff:10.42.0.7', trustedProxyMatcher(podSubnet));
      expect(getIp(headers, { advanced: { ipAddress: authIpAddressSettings(true, podSubnet) } })).toBe('203.0.113.5');
      expect(clientAddress(headers, trustedProxyMatcher(podSubnet))).toBe('203.0.113.5');
    },
  );
});

describe('the client address the OAuth limiter buckets on', () => {
  const chain = (value: string) => new Headers({ 'x-forwarded-for': value });

  it('skips every hop inside a configured proxy subnet and keeps the nearest client', () => {
    const isTrusted = trustedProxyMatcher(['10.0.0.0/24']);
    expect(clientAddress(chain('198.51.100.1, 203.0.113.5, 10.0.0.9, 10.0.0.17'), isTrusted)).toBe('203.0.113.5');
  });

  it('keeps the rightmost hop when no proxy is trusted and reports an empty chain as unknown', () => {
    expect(clientAddress(chain('198.51.100.1, 203.0.113.5'), () => false)).toBe('203.0.113.5');
    expect(clientAddress(new Headers(), isDefaultProxy)).toBe('unknown');
    expect(clientAddress(chain('10.0.0.9, 10.0.0.17'), trustedProxyMatcher(['10.0.0.0/24']))).toBe('unknown');
  });
});
