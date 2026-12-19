import { afterEach, describe, expect, it } from 'vitest';

import { authorizeOnDevice, sleep, type DeviceLoginDeps } from './oauth-device.js';
import { grantCredentials } from './oauth-login.js';
import { startMockOAuthServer, type MockOAuthServer } from './oauth-mock-server.js';

const RAW_TOKEN = /tk(at|rt|dc|ac)_/;

const servers: MockOAuthServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

const boot = async (options: Parameters<typeof startMockOAuthServer>[0] = {}): Promise<MockOAuthServer> => {
  const server = await startMockOAuthServer(options);
  servers.push(server);
  return server;
};

const fakeDeps = (fetchImpl: typeof fetch = fetch) => {
  let clock = 1_000_000;
  const sleeps: number[] = [];
  const notes: string[] = [];
  const deps: DeviceLoginDeps = {
    fetchImpl,
    notify: (line) => {
      notes.push(line);
    },
    now: () => clock,
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve(true);
    },
  };
  return { deps, sleeps, notes };
};

const rewriteJson = (path: string, rewrite: (body: Record<string, unknown>) => Record<string, unknown>): typeof fetch => async (input, init) => {
  const response = await fetch(input, init);
  if (!String(input).endsWith(path)) return response;
  const body: Record<string, unknown> = await response.json();
  return new Response(JSON.stringify(rewrite(body)), { status: response.status, headers: { 'content-type': 'application/json' } });
};

describe('authorizeOnDevice', () => {
  it('honors the interval, waits on authorization_pending, adds 5 s on slow_down and returns the token pair', async () => {
    const server = await boot();
    server.deviceSteps = ['authorization_pending', 'slow_down', 'authorization_pending', 'approve'];
    const { deps, sleeps, notes } = fakeDeps();
    const grant = await authorizeOnDevice({ apiUrl: server.origin, scopes: ['tasks:read'] }, deps);
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;
    expect(sleeps).toEqual([5000, 5000, 10_000, 10_000]);
    expect(grant.value.tokens.refresh_token).toMatch(/^tkrt_/);
    expect(grant.value.scopes).toEqual(['tasks:read']);
    expect(notes.join('\n')).toContain(`open ${server.origin}/oauth/device and enter the code BCDF-GHJK`);
    expect(notes.join('\n')).toContain(`${server.origin}/oauth/device?user_code=BCDF-GHJK`);
    expect(notes.join('\n')).not.toMatch(RAW_TOKEN);
    const started = server.seen.find((request) => request.path === '/oauth/device_authorization');
    expect(started?.form).toEqual({ client_id: 'taskoid-cli', scope: 'tasks:read', resource: server.origin });
    const polls = server.tokenRequests();
    expect(polls).toHaveLength(4);
    expect(polls[0]?.form).toEqual({
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: expect.stringMatching(/^tkdc_/), client_id: 'taskoid-cli', resource: server.origin,
    });
    const credentials = grantCredentials(grant.value, 0);
    expect(credentials.ok && credentials.value.expiresAt).toBe(new Date(600_000).toISOString());
  });

  it('adds 5 s to an advertised 120 s interval on every slow_down, never shrinking it', async () => {
    const server = await boot({ deviceInterval: 120 });
    server.deviceSteps = ['slow_down', 'slow_down', 'approve'];
    const { deps, sleeps } = fakeDeps();
    const grant = await authorizeOnDevice({ apiUrl: server.origin }, deps);
    expect(grant.ok).toBe(true);
    expect(sleeps).toEqual([120_000, 125_000, 130_000]);
  });

  it('refuses a server that advertises another issuer before starting a device authorization', async () => {
    const legitimate = await boot();
    const attacker = await boot({ advertisedIssuer: legitimate.origin });
    const { deps, notes } = fakeDeps();
    const grant = await authorizeOnDevice({ apiUrl: attacker.origin, patIssue: true }, deps);
    expect(grant.ok ? null : grant.error).toMatchObject({ code: 'unauthorized', message: expect.stringContaining('not its own origin') });
    expect(attacker.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
    expect(legitimate.seen).toEqual([]);
    expect(notes).toEqual([]);
  });

  it('requests pat:issue next to the target scopes and gets no refresh token', async () => {
    const server = await boot();
    const { deps } = fakeDeps();
    const grant = await authorizeOnDevice({ apiUrl: server.origin, scopes: ['tasks:read', 'projects:read'], patIssue: true }, deps);
    expect(grant.ok).toBe(true);
    if (!grant.ok) return;
    expect(server.seen.find((request) => request.path === '/oauth/device_authorization')?.form.scope).toBe('tasks:read projects:read pat:issue');
    expect(grant.value.tokens.refresh_token).toBeUndefined();
    const credentials = grantCredentials(grant.value, 0);
    expect(credentials.ok).toBe(false);
    expect(credentials.ok ? '' : credentials.error.message).not.toMatch(RAW_TOKEN);
  });

  it.each([
    ['access_denied', 'sign_in_denied'],
    ['expired_token', 'auth_required'],
  ] as const)('stops on %s with %s and never echoes a token', async (step, code) => {
    const server = await boot();
    server.deviceSteps = ['authorization_pending', step];
    const { deps } = fakeDeps();
    const grant = await authorizeOnDevice({ apiUrl: server.origin }, deps);
    expect(grant.ok ? null : grant.error.code).toBe(code);
    expect(JSON.stringify(grant)).not.toMatch(RAW_TOKEN);
  });

  it('fails not_found against a dormant server and when the device grant is not offered', async () => {
    const dormant = await boot({ dormant: true });
    const first = await authorizeOnDevice({ apiUrl: dormant.origin }, fakeDeps().deps);
    expect(first.ok ? null : first.error).toMatchObject({ code: 'not_found', message: expect.stringContaining('does not offer OAuth sign-in') });
    const browserOnly = await boot({ deviceGrant: false });
    const second = await authorizeOnDevice({ apiUrl: browserOnly.origin }, fakeDeps().deps);
    expect(second.ok ? null : second.error).toMatchObject({ code: 'not_found', message: expect.stringContaining('does not offer device sign-in') });
    expect(browserOnly.seen.map((request) => request.path)).toEqual(['/.well-known/oauth-authorization-server']);
  });

  it('maps a network failure while polling to unavailable', async () => {
    const server = await boot();
    const failing: typeof fetch = (input, init) => String(input).endsWith('/oauth/token') ? Promise.reject(new Error('offline')) : fetch(input, init);
    const grant = await authorizeOnDevice({ apiUrl: server.origin }, fakeDeps(failing).deps);
    expect(grant.ok ? null : grant.error.code).toBe('unavailable');
  });

  it('gives up at the local deadline without sleeping past it', async () => {
    const server = await boot();
    server.deviceSteps = ['authorization_pending'];
    const { deps, sleeps } = fakeDeps();
    const grant = await authorizeOnDevice({ apiUrl: server.origin, timeoutMs: 12_000 }, deps);
    expect(grant.ok ? null : grant.error).toMatchObject({ code: 'unauthorized', message: expect.stringContaining('within 12 seconds') });
    expect(sleeps).toEqual([5000, 5000]);
  });

  it('stops before discovery answers are used once the signal aborts', async () => {
    const server = await boot();
    const controller = new AbortController();
    controller.abort();
    const grant = await authorizeOnDevice({ apiUrl: server.origin, signal: controller.signal }, fakeDeps().deps);
    expect(grant.ok ? null : grant.error).toMatchObject({ code: 'unauthorized', message: expect.stringContaining('cancelled') });
    expect(server.seen.filter((request) => request.path === '/oauth/device_authorization')).toEqual([]);
  });

  it('stops polling once the signal aborts', async () => {
    const server = await boot();
    server.deviceSteps = ['authorization_pending'];
    const controller = new AbortController();
    const { deps } = fakeDeps();
    const grant = await authorizeOnDevice({ apiUrl: server.origin, signal: controller.signal }, {
      ...deps,
      sleep: (ms, signal) => {
        if (server.tokenRequests().length === 2) controller.abort();
        return Promise.resolve(signal?.aborted !== true && ms >= 0);
      },
    });
    expect(grant.ok ? null : grant.error).toMatchObject({ code: 'unauthorized', message: expect.stringContaining('cancelled') });
    expect(server.tokenRequests()).toHaveLength(2);
  });

  it('refuses a verification page outside the issuer origin', async () => {
    const server = await boot();
    const phishing = rewriteJson('/oauth/device_authorization', (body) => ({ ...body, verification_uri: 'https://attacker.example/device' }));
    const { deps, notes } = fakeDeps(phishing);
    const grant = await authorizeOnDevice({ apiUrl: server.origin }, deps);
    expect(grant.ok ? null : grant.error.code).toBe('unavailable');
    expect(notes).toEqual([]);
    expect(server.tokenRequests()).toEqual([]);
  });

  it('reports a refused or malformed device authorization', async () => {
    const server = await boot();
    const refused = await authorizeOnDevice({ apiUrl: server.origin, scopes: ['nope'] }, fakeDeps().deps);
    expect(refused.ok ? null : refused.error.code).toBe('validation');
    const invalidScope = rewriteJson('/oauth/device_authorization', () => ({ error: 'invalid_scope', error_description: 'bad scope' }));
    const rejected = await authorizeOnDevice({ apiUrl: server.origin }, fakeDeps(async (input, init) => {
      const response = await invalidScope(input, init);
      return String(input).endsWith('/oauth/device_authorization') ? new Response(await response.text(), { status: 400 }) : response;
    }).deps);
    expect(rejected.ok ? null : rejected.error).toMatchObject({ code: 'unauthorized', message: expect.stringContaining('invalid_scope: bad scope') });
    const throttled: typeof fetch = async (input, init) => String(input).endsWith('/oauth/device_authorization')
      ? new Response(JSON.stringify({ error: 'slow_down' }), { status: 429 })
      : fetch(input, init);
    const limited = await authorizeOnDevice({ apiUrl: server.origin }, fakeDeps(throttled).deps);
    expect(limited.ok ? null : limited.error.code).toBe('rate_limited');
    const broken: typeof fetch = async (input, init) => String(input).endsWith('/oauth/device_authorization')
      ? new Response('oops', { status: 503 })
      : fetch(input, init);
    const failed = await authorizeOnDevice({ apiUrl: server.origin }, fakeDeps(broken).deps);
    expect(failed.ok ? null : failed.error).toMatchObject({ code: 'unavailable', message: expect.stringContaining('HTTP 503') });
    const malformed = rewriteJson('/oauth/device_authorization', (body) => ({ ...body, expires_in: 'soon' }));
    const invalid = await authorizeOnDevice({ apiUrl: server.origin }, fakeDeps(malformed).deps);
    expect(invalid.ok ? null : invalid.error.code).toBe('unavailable');
    const unreachable: typeof fetch = (input, init) => String(input).endsWith('/oauth/device_authorization') ? Promise.reject(new Error('offline')) : fetch(input, init);
    const offline = await authorizeOnDevice({ apiUrl: server.origin }, fakeDeps(unreachable).deps);
    expect(offline.ok ? null : offline.error.code).toBe('unavailable');
  });

  it('falls back to a 5 second interval when the server names none', async () => {
    const server = await boot();
    const { deps, sleeps } = fakeDeps(rewriteJson('/oauth/device_authorization', (body) => Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'interval'))));
    expect((await authorizeOnDevice({ apiUrl: server.origin }, deps)).ok).toBe(true);
    expect(sleeps).toEqual([5000]);
  });
});

describe('sleep', () => {
  it('resolves true after the delay and false when aborted before or during it', async () => {
    expect(await sleep(0)).toBe(true);
    const before = new AbortController();
    before.abort();
    expect(await sleep(10_000, before.signal)).toBe(false);
    const during = new AbortController();
    const pending = sleep(10_000, during.signal);
    during.abort();
    expect(await pending).toBe(false);
  });
});
