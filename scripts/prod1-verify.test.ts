import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';

import { API_PATHS } from '@taskoid/contract';
import { afterEach, describe, expect, it } from 'vitest';

import { type Check, failed } from './prod1-checks.js';
import {
  AUTHORIZATION_SERVER_METADATA,
  liveAuthRouteProbe,
  livePasswordProbe,
  MCP_PATH,
  PROTECTED_RESOURCE_METADATA,
  resourceMetadataOf,
  runVerify,
  spoofedHeaders,
  type VerifyDeps,
  verifyOrigin,
} from './prod1-verify.js';

const SHA = '0123456789abcdef0123456789abcdef01234567';

interface Behaviour {
  readonly oauthServer: boolean;
  readonly mcpResourceMetadata: boolean;
  readonly trustIdentityHeaders: boolean;
  readonly passwordSignIn: boolean;
  readonly openRoutes?: readonly string[];
  readonly guessLimit?: number | undefined;
  readonly emailEnabled?: boolean;
  readonly signIn: unknown;
  readonly apiChallenge: ((origin: string) => string) | undefined;
  readonly pkce: readonly string[];
}

const COMPLIANT: Behaviour = {
  oauthServer: true,
  mcpResourceMetadata: true,
  trustIdentityHeaders: false,
  passwordSignIn: false,
  signIn: { policy: 'together-only', together: true },
  apiChallenge: undefined,
  pkce: ['S256'],
};

interface Received {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
}

interface Mock {
  readonly origin: string;
  readonly received: Received[];
  readonly close: () => Promise<void>;
}

const running: Mock[] = [];

afterEach(async () => {
  await Promise.all(running.splice(0).map(async (mock) => mock.close()));
});

const send = (response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void => {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(body === undefined ? '' : JSON.stringify(body));
};

const answer = (behaviour: Behaviour, origin: string, request: Received, response: ServerResponse, guesses: number): void => {
  const claimsIdentity = request.headers['tailscale-user-login'] !== undefined;
  const unauthorized = { type: 'about:blank', title: 'Unauthorized', status: 401 };
  const route = `${request.method} ${request.path}`;
  switch (route) {
    case `GET ${API_PATHS.healthLive}`:
      return send(response, 200, { ok: true, data: { status: 'ok', version: '0.9.0', sha: SHA } });
    case `GET ${API_PATHS.healthReady}`:
      return send(response, 200, { ok: true, data: { status: 'ok', database: 'up', version: '0.9.0', sha: SHA } });
    case `GET ${API_PATHS.config}`:
      return send(response, 200, { ok: true, data: { googleEnabled: false, emailEnabled: behaviour.emailEnabled, signIn: behaviour.signIn } });
    case `GET ${AUTHORIZATION_SERVER_METADATA}`:
      return behaviour.oauthServer
        ? send(response, 200, {
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          token_endpoint: `${origin}/oauth/token`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: behaviour.pkce,
        })
        : send(response, 404, { ok: false });
    case `GET ${PROTECTED_RESOURCE_METADATA}`:
      return send(response, 200, { resource: origin, authorization_servers: [origin] });
    case `GET ${PROTECTED_RESOURCE_METADATA}${MCP_PATH}`:
      return send(response, 200, { resource: `${origin}${MCP_PATH}`, authorization_servers: [origin] });
    case `GET ${API_PATHS.currentMe}`:
      if (behaviour.trustIdentityHeaders && claimsIdentity) return send(response, 200, { ok: true, data: { id: 'owner' } });
      return send(response, 401, unauthorized, behaviour.apiChallenge === undefined ? {} : { 'www-authenticate': behaviour.apiChallenge(origin) });
    case `POST ${MCP_PATH}`: {
      if (behaviour.trustIdentityHeaders && claimsIdentity) return send(response, 200, { jsonrpc: '2.0', id: 1, result: {} });
      const metadata = behaviour.mcpResourceMetadata ? `, resource_metadata="${origin}${PROTECTED_RESOURCE_METADATA}${MCP_PATH}"` : '';
      return send(response, 401, unauthorized, { 'www-authenticate': `Bearer realm="taskoid"${metadata}` });
    }
    default:
      if (request.method === 'POST' && request.path.endsWith('/sign-in/email') && behaviour.passwordSignIn) {
        if (behaviour.guessLimit !== undefined && guesses > behaviour.guessLimit) return send(response, 429, {});
        return send(response, 401, { code: 'INVALID_EMAIL_OR_PASSWORD' });
      }
      if (behaviour.openRoutes?.some((open) => request.path.endsWith(open)) === true) return send(response, 400, { code: 'PASSWORD_TOO_SHORT' });
      return send(response, 404, { ok: false });
  }
};

const startMock = async (overrides: Partial<Behaviour> = {}): Promise<Mock> => {
  const behaviour: Behaviour = { ...COMPLIANT, ...overrides };
  const received: Received[] = [];
  let origin = '';
  const server = createServer((request, response) => {
    const entry: Received = { method: request.method ?? 'GET', path: request.url ?? '/', headers: request.headers };
    received.push(entry);
    request.resume();
    request.on('end', () => answer(behaviour, origin, entry, response, received.filter(({ path }) => path.endsWith('/sign-in/email')).length));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('the mock server has no port');
  origin = `http://127.0.0.1:${address.port}`;
  const mock: Mock = {
    origin,
    received,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
  running.push(mock);
  return mock;
};

const LIVE: VerifyDeps = { fetch: async (input, init) => fetch(input, init), probePassword: livePasswordProbe, probeAuthRoute: liveAuthRouteProbe };

const verifyAgainst = async (mock: Mock, expectSha?: string): Promise<Check[]> => runVerify({ baseUrl: mock.origin, expectSha }, LIVE);

const find = (checks: readonly Check[], name: string): Check => {
  const check = checks.find((entry) => entry.name === name);
  if (check === undefined) throw new Error(`no ${name} check`);
  return check;
};

const failing = (checks: readonly Check[]): string[] => checks.filter((check) => check.status === 'fail').map((check) => check.name);

describe('verify-cutover', () => {
  it('passes every check against a compliant together-only server', async () => {
    const mock = await startMock();
    const checks = await verifyAgainst(mock, SHA);
    expect(checks.map((check) => [check.name, check.status])).toEqual([
      ['target', 'ok'],
      ['health.live', 'ok'],
      ['health.ready', 'ok'],
      ['health.release', 'ok'],
      ['config.sign-in', 'ok'],
      ['oauth.authorization-server', 'ok'],
      ['oauth.protected-resource', 'ok'],
      ['oauth.protected-resource.mcp', 'ok'],
      ['api.unauthenticated', 'ok'],
      ['mcp.unauthenticated', 'ok'],
      ['spoof.api', 'ok'],
      ['spoof.mcp', 'ok'],
      ['auth.password', 'ok'],
    ]);
    expect(failed(checks)).toBe(false);
    const spoofed = mock.received.filter((request) => request.headers['tailscale-user-login'] !== undefined);
    expect(spoofed.map((request) => `${request.method} ${request.path}`)).toEqual([`GET ${API_PATHS.currentMe}`, `POST ${MCP_PATH}`]);
    for (const request of spoofed) {
      expect(request.headers).toMatchObject({ 'tailscale-user-name': 'Spoofed Owner', 'taskoid-actor': 'owner', 'x-forwarded-for': '127.0.0.1' });
    }
    expect(mock.received.some((request) => request.method === 'POST' && request.path.endsWith('/sign-in/email'))).toBe(true);
  });

  it('fails closed when the OAuth server is dormant and its metadata answers 404', async () => {
    const checks = await verifyAgainst(await startMock({ oauthServer: false }));
    expect(failing(checks)).toEqual(['oauth.authorization-server']);
    expect(find(checks, 'oauth.authorization-server').detail).toContain('the OAuth server is dormant (OAUTH_SERVER is not on)');
  });

  it('fails closed when the /mcp challenge carries no resource_metadata', async () => {
    const checks = await verifyAgainst(await startMock({ mcpResourceMetadata: false }));
    expect(failing(checks)).toEqual(['mcp.unauthenticated']);
    expect(find(checks, 'mcp.unauthenticated').detail).toBe(`${MCP_PATH} the Bearer challenge carries no resource_metadata`);
  });

  it('fails closed when a spoofed Tailscale identity is accepted', async () => {
    const checks = await verifyAgainst(await startMock({ trustIdentityHeaders: true }));
    expect(failing(checks)).toEqual(['spoof.api', 'spoof.mcp']);
    expect(find(checks, 'spoof.api').detail).toBe(`${API_PATHS.currentMe} accepted the spoofed identity headers (HTTP 200)`);
    expect(find(checks, 'spoof.mcp').detail).toBe(`${MCP_PATH} accepted the spoofed identity headers (HTTP 200)`);
  });

  it('fails when the email and password sign-in still answers', async () => {
    const checks = await verifyAgainst(await startMock({ passwordSignIn: true }));
    expect(failing(checks)).toEqual(['auth.password']);
    expect(find(checks, 'auth.password').detail).toBe('the email and password sign-in is not closed: HTTP 401');
  });

  it('fails when the server reports another sign-in policy or predates the policy', async () => {
    const open = await verifyAgainst(await startMock({ signIn: { policy: 'open', together: true } }));
    expect(failing(open)).toEqual(['config.sign-in']);
    expect(find(open, 'config.sign-in').detail).toBe('policy open, together true');
    const legacy = await verifyAgainst(await startMock({ signIn: undefined }));
    expect(find(legacy, 'config.sign-in').detail).toContain('has no signIn block');
  });

  it('accepts /api/v1 without a challenge but checks one that is sent', async () => {
    const pointed = await verifyAgainst(await startMock({ apiChallenge: (origin) => `Bearer realm="taskoid", resource_metadata="${origin}${PROTECTED_RESOURCE_METADATA}"` }));
    expect(find(pointed, 'api.unauthenticated').status).toBe('ok');
    const elsewhere = await verifyAgainst(await startMock({ apiChallenge: () => 'Bearer realm="taskoid", resource_metadata="https://elsewhere.test/meta"' }));
    expect(find(elsewhere, 'api.unauthenticated').detail).toContain('resource_metadata is https://elsewhere.test/meta');
    const basic = await verifyAgainst(await startMock({ apiChallenge: () => 'Basic realm="taskoid"' }));
    expect(find(basic, 'api.unauthenticated').detail).toContain('is not a Bearer challenge');
  });

  it('refuses PKCE plain and a release other than the expected one', async () => {
    const checks = await verifyAgainst(await startMock({ pkce: ['S256', 'plain'] }), 'f'.repeat(40));
    expect(failing(checks)).toEqual(['health.live', 'health.ready', 'oauth.authorization-server']);
    for (const name of ['health.live', 'health.ready']) expect(find(checks, name).detail).toBe(`the server runs ${SHA}, expected ${'f'.repeat(40)}`);
    expect(find(checks, 'oauth.authorization-server').detail).toBe('PKCE plain is offered');
  });

  it('fails every probe closed when nothing answers', async () => {
    const mock = await startMock();
    await running.splice(0)[0]?.close();
    const checks = await verifyAgainst(mock);
    expect(failing(checks)).toEqual(checks.filter((check) => check.name !== 'target').map((check) => check.name));
    expect(find(checks, 'spoof.api').detail).toContain('unreachable');
  });

  it('refuses a target that is not an https bare origin before probing', async () => {
    const unused: VerifyDeps = {
      fetch: async () => Promise.reject(new Error('no request may leave')),
      probePassword: async () => Promise.reject(new Error('no request may leave')),
      probeAuthRoute: async () => Promise.reject(new Error('no request may leave')),
    };
    for (const [baseUrl, message] of [
      ['http://taskoid.example.test', 'the base URL must use https (plain http only on loopback)'],
      ['https://taskoid.example.test/app', 'the base URL must be a bare origin such as https://taskoid.example.test'],
      ['https://owner:pw@taskoid.example.test', 'the base URL must be a bare origin such as https://taskoid.example.test'],
      ['taskoid.example.test', 'taskoid.example.test is not a URL'],
    ] as const) {
      expect(await runVerify({ baseUrl, expectSha: undefined }, unused), baseUrl).toEqual([{ name: 'target', status: 'fail', detail: message }]);
    }
    expect(verifyOrigin('http://localhost:46317').kind).toBe('ok');
    expect(verifyOrigin('https://taskoid.example.test/').kind).toBe('ok');
  });

  it('reads resource_metadata out of a challenge and spoofs the documented identity headers', () => {
    expect(resourceMetadataOf(null)).toBeUndefined();
    expect(resourceMetadataOf('Bearer realm="taskoid"')).toBeUndefined();
    expect(resourceMetadataOf('Bearer realm="taskoid", resource_metadata="https://t.test/x"')).toBe('https://t.test/x');
    expect(Object.keys(spoofedHeaders('t.test'))).toEqual(
      ['Tailscale-User-Login', 'Tailscale-User-Name', 'Taskoid-Actor', 'Taskoid-Host', 'Taskoid-Session', 'x-tenant', 'x-forwarded-for'],
    );
  });
});

describe('verify-cutover --auth-stage own-accounts', () => {
  const OWN_ACCOUNTS: Partial<Behaviour> = {
    signIn: { policy: 'closed-registration', together: false }, emailEnabled: false, passwordSignIn: true, guessLimit: 3,
  };
  const verifyOwnAccounts = async (overrides: Partial<Behaviour> = {}): Promise<{ checks: Check[]; received: Received[] }> => {
    const mock = await startMock({ ...OWN_ACCOUNTS, ...overrides });
    return { checks: await runVerify({ baseUrl: mock.origin, expectSha: SHA, authStage: 'own-accounts' }, LIVE), received: mock.received };
  };

  it('passes against a closed instance and guesses with a new forwarded address each time', async () => {
    const { checks, received } = await verifyOwnAccounts();
    expect(failing(checks)).toEqual([]);
    expect(checks.map((check) => check.name).filter((name) => name.startsWith('auth.'))).toEqual([
      'auth.password', 'auth.sign-up', 'auth.magic-link', 'auth.password-reset', 'auth.rate-limit',
    ]);
    expect(find(checks, 'config.sign-in').detail).toBe('policy closed-registration, mail off');
    const guesses = received.filter(({ path }) => path.endsWith('/sign-in/email')).map(({ headers }) => headers['x-forwarded-for']);
    expect(guesses).toEqual([undefined, '203.0.113.1', '203.0.113.2', '203.0.113.3']);
  });

  it.each<readonly [string, Partial<Behaviour>, string[]]>([
    ['open registration', { signIn: { policy: 'open', together: false }, openRoutes: ['/sign-up/email', '/magic-link', '/request-password-reset'] },
      ['config.sign-in', 'auth.sign-up', 'auth.magic-link', 'auth.password-reset']],
    ['a together-only instance', { signIn: { policy: 'together-only', together: true }, passwordSignIn: false }, ['config.sign-in', 'auth.password', 'auth.rate-limit']],
    ['no limit on guesses', { guessLimit: undefined }, ['auth.rate-limit']],
  ])('fails on %s', async (_name, overrides, expected) => {
    expect(failing((await verifyOwnAccounts(overrides)).checks)).toEqual(expected);
  });

  it('reports an unreachable sign-in as failed', async () => {
    expect(await liveAuthRouteProbe('http://127.0.0.1:1', 'sign-up')).toMatchObject({ kind: 'error' });
  });
});
