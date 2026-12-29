import { describe, expect, it } from 'vitest';

import { DEV_ONLY_SECRET, parseEnv } from './env.js';

const hosted = (): NodeJS.ProcessEnv => ({
  DB_DRIVER: 'node-postgres',
  BETTER_AUTH_SECRET: 'a-real-production-secret-value-of-48-characters',
  SECURE_COOKIES: 'true',
  APP_BASE_URL: 'https://taskoid.example',
  TENANT_CREATION: 'closed',
  SIGN_IN_POLICY: 'closed-registration',
  EMAIL_TRANSPORT: 'none',
});

const local = (): NodeJS.ProcessEnv => ({
  DB_DRIVER: 'node-postgres',
  BETTER_AUTH_SECRET: DEV_ONLY_SECRET,
  TENANT_CREATION: 'closed',
  SIGN_IN_POLICY: 'closed-registration',
});

const refusedKeys = (source: NodeJS.ProcessEnv): string[] => {
  const result = parseEnv(source);
  return result.success ? [] : Object.keys(result.error.flatten().fieldErrors).sort();
};

describe('closed-registration boot gate (ADR-0023)', () => {
  it('boots hardened, with no Together block and no mail transport', () => {
    expect(refusedKeys(hosted())).toEqual([]);
    expect(refusedKeys({ ...hosted(), OAUTH_SERVER: 'on', TOKEN_PEPPERS: '1:a-pepper-of-at-least-thirty-two-characters' })).toEqual([]);
  });

  it.each([
    ['APP_BASE_URL', undefined],
    ['APP_BASE_URL', 'http://taskoid.example'],
    ['SECURE_COOKIES', 'false'],
    ['SECURE_COOKIES', undefined],
    ['TENANT_CREATION', 'open'],
    ['TENANT_CREATION', 'staff'],
    ['TENANT_CREATION', undefined],
    ['AUTH_RATE_LIMIT', 'off'],
  ])('cannot boot with %s=%s', (key, value) => {
    expect(refusedKeys({ ...hosted(), [key]: value })).toContain(key);
  });

  it('runs on localhost for development, but not as a production build', () => {
    expect(refusedKeys(local())).toEqual([]);
    expect(refusedKeys({ ...local(), TENANT_CREATION: 'open' })).toEqual(['TENANT_CREATION']);
    expect(refusedKeys({ ...local(), NODE_ENV: 'production' })).toEqual(expect.arrayContaining(['APP_BASE_URL', 'SECURE_COOKIES']));
  });

  it('is refused next to tailscale-single-owner', () => {
    expect(refusedKeys({
      TASKOID_AUTH_MODE: 'tailscale-single-owner',
      APP_BASE_URL: 'https://service.example-tailnet.ts.net',
      TASKOID_TAILSCALE_OWNER_LOGIN: 'owner@example.test',
      TASKOID_TAILSCALE_OWNER_USER_ID: 'owner-fixture',
      TASKOID_TAILSCALE_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
      SIGN_IN_POLICY: 'closed-registration',
    })).toEqual(['SIGN_IN_POLICY']);
  });
});
