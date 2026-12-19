import { describe, expect, it } from 'vitest';

import { DEV_ONLY_SECRET, parseEnv, readTogetherSettings, type Env } from './env.js';

const localDev = (): NodeJS.ProcessEnv => ({
  DB_DRIVER: 'node-postgres',
  BETTER_AUTH_SECRET: DEV_ONLY_SECRET,
});

const block = {
  TOGETHER_OIDC_ISSUER: 'https://id.together.example',
  TOGETHER_OIDC_CLIENT_ID: 'taskoid-owner-instance',
  TOGETHER_OIDC_CLIENT_SECRET: 'fixture-client-secret-value',
  TOGETHER_OIDC_OWNER_SUBJECT: 'subject-of-the-owner',
  TOGETHER_OIDC_OWNER_USER_ID: 'owner-fixture',
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
};

const hardened = (): NodeJS.ProcessEnv => ({
  DB_DRIVER: 'node-postgres',
  BETTER_AUTH_SECRET: 'a-real-production-secret-value-of-48-characters',
  SECURE_COOKIES: 'true',
  APP_BASE_URL: 'https://taskoid.example',
  TENANT_CREATION: 'closed',
});

const togetherOnly = (): NodeJS.ProcessEnv => ({ ...hardened(), ...block, SIGN_IN_POLICY: 'together-only' });

const refusedKeys = (source: NodeJS.ProcessEnv): string[] => {
  const result = parseEnv(source);
  return result.success ? [] : Object.keys(result.error.flatten().fieldErrors).sort();
};

const settingsOf = (source: NodeJS.ProcessEnv) => {
  const result = parseEnv(source);
  if (!result.success) throw result.error;
  const env: Env = { ...result.data, APP_BASE_URL: result.data.APP_BASE_URL ?? 'http://localhost:46317' };
  return readTogetherSettings(env);
};

describe('upstream sign-in block (SEC-18)', () => {
  it('is dormant by default: policy open, no block, base-domain cookies', () => {
    const result = parseEnv(localDev());
    if (!result.success) throw result.error;
    expect(result.data.SIGN_IN_POLICY).toBe('open');
    expect(result.data.SESSION_COOKIE_SCOPE).toBe('base-domain');
    expect(settingsOf(localDev())).toBeNull();
  });

  it('treats empty values as an absent block', () => {
    const empty = Object.fromEntries([...Object.keys(block), 'TOGETHER_OIDC_REQUIRED_CLAIMS'].map((key) => [key, '']));
    expect(parseEnv({ ...localDev(), ...empty }).success).toBe(true);
    expect(settingsOf({ ...localDev(), ...empty })).toBeNull();
  });

  it('accepts the complete block next to the open policy', () => {
    expect(parseEnv({ ...localDev(), ...block }).success).toBe(true);
    expect(settingsOf({ ...localDev(), ...block })).toEqual({
      issuer: block.TOGETHER_OIDC_ISSUER,
      clientId: block.TOGETHER_OIDC_CLIENT_ID,
      clientSecret: block.TOGETHER_OIDC_CLIENT_SECRET,
      ownerSubject: block.TOGETHER_OIDC_OWNER_SUBJECT,
      ownerUserId: block.TOGETHER_OIDC_OWNER_USER_ID,
      requiredClaims: {},
      insecureIssuerAllowed: true,
    });
  });

  it.each(Object.keys(block))('refuses a block without %s', (key) => {
    expect(refusedKeys({ ...localDev(), ...block, [key]: undefined })).toEqual([key]);
    expect(refusedKeys({ ...localDev(), ...block, [key]: '' })).toEqual([key]);
  });

  it('refuses required claims without the rest of the block', () => {
    expect(refusedKeys({ ...localDev(), TOGETHER_OIDC_REQUIRED_CLAIMS: '{"workspace":"w1"}' })).toEqual(Object.keys(block).sort());
  });

  it.each([
    'id.together.example',
    'ftp://id.together.example',
    'https://user:pass@id.together.example',
    'https://id.together.example?tenant=1',
    'https://id.together.example#fragment',
  ])('refuses the issuer %s', (issuer) => {
    expect(refusedKeys({ ...localDev(), ...block, TOGETHER_OIDC_ISSUER: issuer })).toEqual(['TOGETHER_OIDC_ISSUER']);
  });

  it('accepts an http issuer only on a process that is not deployed', () => {
    const http = { ...block, TOGETHER_OIDC_ISSUER: 'http://127.0.0.1:40123' };
    expect(parseEnv({ ...localDev(), ...http }).success).toBe(true);
    expect(refusedKeys({ ...hardened(), ...http })).toEqual(['TOGETHER_OIDC_ISSUER']);
    expect(refusedKeys({ ...hardened(), ...http, SECURE_COOKIES: undefined, VERCEL: '1', DB_DRIVER: 'neon-http' })).toContain('TOGETHER_OIDC_ISSUER');
  });

  it('marks a deployed process as refusing insecure issuer requests', () => {
    expect(settingsOf({ ...hardened(), ...block })).toMatchObject({ insecureIssuerAllowed: false });
  });

  it.each([
    ['TOGETHER_OIDC_CLIENT_ID', 'has a space'],
    ['TOGETHER_OIDC_OWNER_SUBJECT', 'line\nbreak'],
    ['TOGETHER_OIDC_OWNER_USER_ID', '../owner'],
    ['TOGETHER_OIDC_OWNER_WORKSPACE_ID', 'acme'],
  ])('refuses a malformed %s', (key, value) => {
    expect(refusedKeys({ ...localDev(), ...block, [key]: value })).toEqual([key]);
  });

  it('parses required claims as an exact-match map', () => {
    const claims = '{"workspace":"w1","verified":true,"tier":2}';
    expect(settingsOf({ ...localDev(), ...block, TOGETHER_OIDC_REQUIRED_CLAIMS: claims })).toMatchObject({
      requiredClaims: { workspace: 'w1', verified: true, tier: 2 },
    });
  });

  it.each(['not-json', '[]', '"text"', '{"workspace":{"id":"w1"}}', '{"workspace":null}'])('refuses required claims %s', (claims) => {
    expect(refusedKeys({ ...localDev(), ...block, TOGETHER_OIDC_REQUIRED_CLAIMS: claims })).toEqual(['TOGETHER_OIDC_REQUIRED_CLAIMS']);
  });

  it('refuses an unknown sign-in policy or cookie scope', () => {
    expect(refusedKeys({ ...localDev(), SIGN_IN_POLICY: 'closed' })).toEqual(['SIGN_IN_POLICY']);
    expect(refusedKeys({ ...localDev(), SESSION_COOKIE_SCOPE: 'tenant' })).toEqual(['SESSION_COOKIE_SCOPE']);
  });

  it('accepts the host cookie scope on its own', () => {
    const result = parseEnv({ ...localDev(), SESSION_COOKIE_SCOPE: 'host' });
    if (!result.success) throw result.error;
    expect(result.data.SESSION_COOKIE_SCOPE).toBe('host');
  });
});

describe('together-only boot gate (SEC-18)', () => {
  it('boots on the complete, hardened shape', () => {
    expect(parseEnv(togetherOnly()).success).toBe(true);
  });

  it('cannot boot without the block', () => {
    expect(refusedKeys({ ...hardened(), SIGN_IN_POLICY: 'together-only' })).toEqual(['SIGN_IN_POLICY']);
  });

  it('cannot boot on a partial block', () => {
    expect(refusedKeys({ ...togetherOnly(), TOGETHER_OIDC_CLIENT_SECRET: undefined })).toEqual([
      'SIGN_IN_POLICY',
      'TOGETHER_OIDC_CLIENT_SECRET',
    ]);
  });

  it.each([
    ['APP_BASE_URL', undefined],
    ['APP_BASE_URL', 'http://taskoid.example'],
    ['SECURE_COOKIES', 'false'],
    ['SECURE_COOKIES', undefined],
    ['TENANT_CREATION', 'open'],
    ['TENANT_CREATION', 'staff'],
    ['TENANT_CREATION', undefined],
  ])('cannot boot with %s=%s', (key, value) => {
    expect(refusedKeys({ ...togetherOnly(), [key]: value })).toContain(key);
  });

  it('cannot boot on an http issuer', () => {
    expect(refusedKeys({ ...togetherOnly(), TOGETHER_OIDC_ISSUER: 'http://id.together.example' })).toEqual(['TOGETHER_OIDC_ISSUER']);
  });
});

describe('upstream sign-in next to tailscale-single-owner (SEC-18)', () => {
  const tailscale = {
    TASKOID_AUTH_MODE: 'tailscale-single-owner',
    APP_BASE_URL: 'https://service.example-tailnet.ts.net',
    TASKOID_TAILSCALE_OWNER_LOGIN: 'owner@example.test',
    TASKOID_TAILSCALE_OWNER_USER_ID: 'owner-fixture',
    TASKOID_TAILSCALE_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
  };

  it('refuses the together-only policy', () => {
    expect(refusedKeys({ ...tailscale, SIGN_IN_POLICY: 'together-only' })).toEqual(['SIGN_IN_POLICY']);
  });

  it('refuses the block, complete or partial', () => {
    expect(refusedKeys({ ...tailscale, ...block })).toEqual(['TOGETHER_OIDC_ISSUER']);
    expect(refusedKeys({ ...tailscale, TOGETHER_OIDC_CLIENT_ID: block.TOGETHER_OIDC_CLIENT_ID })).toEqual(['TOGETHER_OIDC_ISSUER']);
  });

  it('never yields upstream settings in that mode', () => {
    const result = parseEnv(tailscale);
    if (!result.success) throw result.error;
    expect(readTogetherSettings({ ...result.data, ...block, APP_BASE_URL: tailscale.APP_BASE_URL })).toBeNull();
  });
});

describe('readTogetherSettings', () => {
  it('throws on a block that bypassed the boot gate', () => {
    const result = parseEnv(localDev());
    if (!result.success) throw result.error;
    const env: Env = { ...result.data, APP_BASE_URL: 'http://localhost:46317', TOGETHER_OIDC_ISSUER: block.TOGETHER_OIDC_ISSUER };
    expect(() => readTogetherSettings(env)).toThrow('Invalid TOGETHER_OIDC_* block');
  });
});
