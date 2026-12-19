import { describe, expect, it } from 'vitest';

import { authIpAddressSettings } from '../server/adapters/auth/create-auth.js';

import { DEFAULT_AUTH_TRUSTED_PROXIES } from '../server/core/config.js';

describe('auth rate-limit IP configuration', () => {
  it('fails closed when rate limiting is enabled without a trusted proxy', () => {
    expect(() => authIpAddressSettings(true, [])).toThrow(/trusted proxy/i);
  });

  it('retains the deployed proxy when rate limiting is enabled', () => {
    expect(authIpAddressSettings(true, [DEFAULT_AUTH_TRUSTED_PROXIES])).toEqual({
      trustedProxies: ['10.247.0.3'],
    });
  });
});
