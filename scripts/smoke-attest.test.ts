import { API_PATHS } from '@taskoid/contract';
import { describe, expect, it } from 'vitest';

import { failed, type Fetch } from './prod1-checks.js';
import { MCP_PATH, PROTECTED_RESOURCE_METADATA } from './prod1-verify.js';
import { runAttest, smokeMode } from './smoke-attest.js';

const ORIGIN = 'https://taskoid.example';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const VERSION = '0.9.0';
const OLD_SHA = 'fedcba9876543210fedcba9876543210fedcba98';
const OLD_VERSION = '0.8.0';

interface Release {
  readonly version: string;
  readonly sha: string;
}

interface Instance {
  readonly live: Release;
  readonly ready: Release;
  readonly signIn: unknown;
  readonly mcpMetadata: string | undefined;
  readonly trustsIdentityHeaders: boolean;
  readonly protected: boolean;
}

const TOGETHER_ONLY: Instance = {
  live: { version: VERSION, sha: SHA },
  ready: { version: VERSION, sha: SHA },
  signIn: { policy: 'together-only', together: true },
  mcpMetadata: undefined,
  trustsIdentityHeaders: false,
  protected: true,
};

interface Sent {
  readonly route: string;
  readonly headers: Headers;
}

const instance = (overrides: Partial<Instance> = {}): { fetch: Fetch; sent: Sent[] } => {
  const behaviour = { ...TOGETHER_ONLY, ...overrides };
  const sent: Sent[] = [];
  const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const fetchImpl: Fetch = async (input, init) => {
    const headers = new Headers(init?.headers);
    const { pathname } = new URL(input);
    sent.push({ route: `${init?.method ?? 'GET'} ${pathname}`, headers });
    if (pathname === API_PATHS.healthLive) return json(200, { ok: true, data: { status: 'ok', ...behaviour.live } });
    if (pathname === API_PATHS.healthReady) return json(200, { ok: true, data: { status: 'ok', database: 'up', ...behaviour.ready } });
    if (pathname === API_PATHS.config) return json(200, { ok: true, data: { signIn: behaviour.signIn } });
    if (!behaviour.protected || (behaviour.trustsIdentityHeaders && headers.has('tailscale-user-login'))) return json(200, { ok: true, data: {} });
    const metadata = pathname === MCP_PATH && behaviour.mcpMetadata !== undefined ? `, resource_metadata="${behaviour.mcpMetadata}"` : '';
    return json(401, { status: 401 }, pathname === MCP_PATH ? { 'www-authenticate': `Bearer realm="taskoid"${metadata}` } : {});
  };
  return { fetch: fetchImpl, sent };
};

const attest = async (overrides: Partial<Instance> = {}, expected: Parameters<typeof runAttest>[1] = { expectSha: SHA, expectVersion: VERSION }) => {
  const { fetch: fetchImpl, sent } = instance(overrides);
  const checks = await runAttest(ORIGIN, expected, fetchImpl);
  return { checks, sent, failures: checks.filter((check) => check.status === 'fail').map((check) => check.name) };
};

describe('smokeMode', () => {
  it.each([{}, { SMOKE_MODE: '' }, { SMOKE_MODE: 'full', EXPECTED_SHA: SHA, EXPECTED_VERSION: '' }])('keeps the full smoke by default (%j)', (env) => {
    expect(smokeMode(env)).toEqual({ kind: 'full' });
  });

  it('attests with whichever expectations are set', () => {
    expect(smokeMode({ SMOKE_MODE: 'attest', EXPECTED_SHA: SHA, EXPECTED_VERSION: VERSION }))
      .toEqual({ kind: 'attest', expected: { expectSha: SHA, expectVersion: VERSION }, policy: 'together-only' });
    expect(smokeMode({ SMOKE_MODE: 'attest', EXPECTED_SHA: '', EXPECTED_VERSION: '' }))
      .toEqual({ kind: 'attest', expected: { expectSha: undefined, expectVersion: undefined }, policy: 'together-only' });
    expect(smokeMode({ SMOKE_MODE: 'attest', EXPECTED_SIGN_IN_POLICY: 'closed-registration' })).toMatchObject({ policy: 'closed-registration' });
  });

  it.each([{ SMOKE_MODE: 'attest-only' }, { SMOKE_MODE: 'ATTEST' }, { EXPECTED_VERSION: VERSION },
    { EXPECTED_SIGN_IN_POLICY: 'closed-registration' }, { SMOKE_MODE: 'attest', EXPECTED_SIGN_IN_POLICY: 'open' }, { SMOKE_MODE: 'attest', EXPECTED_SIGN_IN_POLICY: 'closed' }])('refuses settings it would otherwise ignore (%j)', (env) => {
    expect(smokeMode(env).kind).toBe('error');
  });
});

describe('runAttest', () => {
  it('passes on a together-only instance, with or without the OAuth server', async () => {
    expect((await attest()).failures).toEqual([]);
    const withOAuth = await attest({ mcpMetadata: `${ORIGIN}${PROTECTED_RESOURCE_METADATA}${MCP_PATH}` });
    expect(withOAuth.failures).toEqual([]);
    expect(withOAuth.checks.map((check) => check.name)).toEqual([
      'target', 'health.live', 'health.ready', 'health.release', 'config.sign-in', 'api.unauthenticated', 'mcp.unauthenticated', 'spoof.api', 'spoof.mcp',
    ]);
  });

  it('attests the closed-registration policy only when it is the expected one', async () => {
    const closed = instance({ signIn: { policy: 'closed-registration', together: false } });
    expect(failed(await runAttest(ORIGIN, { expectSha: SHA }, closed.fetch, 'closed-registration'))).toBe(false);
    expect(failed(await runAttest(ORIGIN, { expectSha: SHA }, closed.fetch))).toBe(true);
    expect(failed(await runAttest(ORIGIN, { expectSha: SHA }, instance().fetch, 'closed-registration'))).toBe(true);
  });

  it('sends no sign-in request, cookie or bearer token', async () => {
    const { sent } = await attest();
    expect(new Set(sent.map(({ route }) => route))).toEqual(new Set([
      `GET ${API_PATHS.healthLive}`, `GET ${API_PATHS.healthReady}`, `GET ${API_PATHS.config}`, `GET ${API_PATHS.currentMe}`, `POST ${MCP_PATH}`,
    ]));
    expect(sent.filter(({ headers }) => headers.has('cookie') || headers.has('authorization'))).toEqual([]);
  });

  it.each([
    ['another commit', {}, { expectSha: 'f'.repeat(40) }, ['health.live', 'health.ready']],
    ['another version', {}, { expectSha: SHA, expectVersion: '0.9.1' }, ['health.live', 'health.ready']],
    ['an instance with open sign-in', { signIn: { policy: 'open', together: true } }, { expectSha: SHA }, ['config.sign-in']],
    ['MCP metadata of another origin', { mcpMetadata: 'https://other.example/x' }, { expectSha: SHA }, ['mcp.unauthenticated']],
    ['trusted spoofed identity headers', { trustsIdentityHeaders: true }, { expectSha: SHA }, ['spoof.api', 'spoof.mcp']],
    ['an API open to anonymous callers', { protected: false }, { expectSha: SHA }, ['api.unauthenticated', 'mcp.unauthenticated', 'spoof.api', 'spoof.mcp']],
  ])('fails on %s', async (_label, overrides, expected, failures) => {
    expect((await attest(overrides, expected)).failures).toEqual(failures);
  });

  describe('during a RollingUpdate', () => {
    const current: Release = { version: VERSION, sha: SHA };
    const old: Release = { version: OLD_VERSION, sha: OLD_SHA };
    const both = { expectSha: SHA, expectVersion: VERSION };

    it.each([
      ['liveness on the old release', { live: old }, both, ['health.live', 'health.release']],
      ['readiness on the old release', { ready: old }, both, ['health.ready', 'health.release']],
      ['liveness on an old commit of the same version', { live: { ...current, sha: OLD_SHA } }, both, ['health.live', 'health.release']],
      ['liveness on an old version of the same commit', { live: { ...current, version: OLD_VERSION } }, both, ['health.live', 'health.release']],
      ['an old liveness with only the commit expected', { live: old }, { expectSha: SHA }, ['health.live', 'health.release']],
      ['an old liveness with only the version expected', { live: old }, { expectSha: undefined, expectVersion: VERSION }, ['health.live', 'health.release']],
      ['mixed releases with nothing expected', { live: old }, { expectSha: undefined }, ['health.release']],
    ])('fails on %s', async (_label, overrides, expected, failures) => {
      expect((await attest(overrides, expected)).failures).toEqual(failures);
    });

    it('names the old and the expected release', async () => {
      const { checks } = await attest({ live: old });
      expect(checks.find((check) => check.name === 'health.live')?.detail)
        .toBe(`the server runs ${OLD_SHA}, expected ${SHA}; the server runs ${OLD_VERSION}, expected ${VERSION}`);
      expect(checks.find((check) => check.name === 'health.release')?.detail)
        .toBe(`${API_PATHS.healthLive} reports ${OLD_VERSION} (${OLD_SHA}), ${API_PATHS.healthReady} reports ${VERSION} (${SHA})`);
    });
  });

  it('fails every probe of an unreachable instance', async () => {
    const checks = await runAttest(ORIGIN, { expectSha: undefined }, async () => Promise.reject(new Error('refused')));
    expect(checks.filter((check) => check.status === 'ok').map((check) => check.name)).toEqual(['target']);
  });

  it.each(['http://taskoid.example', `${ORIGIN}/app`, 'nonsense'])('sends nothing to the target %s', async (target) => {
    const { fetch: fetchImpl, sent } = instance();
    expect(failed(await runAttest(target, { expectSha: undefined }, fetchImpl))).toBe(true);
    expect(sent).toEqual([]);
  });
});
