import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve, type ServerType } from '@hono/node-server';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { API_PATHS, apiTokenIssuedSchema, authConfigOutputSchema, currentMeSchema, envelopeSchema } from '@taskoid/contract';
import { authRequest, cookieHeader } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';

import { liveAuthRouteProbe, livePasswordProbe, runVerify } from '../../scripts/prod1-verify.js';
import { runAttest } from '../../scripts/smoke-attest.js';
import { run } from '../../scripts/smoke-cli.js';
import { testDatabase } from '../../scripts/test-database.js';
import { buildApp } from './app.js';
import { trustedProxyMatcher } from './auth-network.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { MCP_PATH } from './mcp-path.js';
import { nativePublicFetch } from './native-ingress.js';

const APP = 'https://taskoid.example';
const HOST = new URL(APP).hostname;
const EMAIL = 'owner@taskoid.example';
const PASSWORD = 'correct horse battery';
const APPLE_REDIRECT = 'taskoid://oauth/callback';
const VERIFIER = `verifier-${'x'.repeat(40)}`;

const database = testDatabase('taskoid_closed_ingress_itest');
const pool = database.guard(new pg.Pool({ connectionString: database.url }));
const db = drizzle(pool, { schema });
const home = mkdtempSync(join(tmpdir(), 'taskoid-closed-'));
const servers: ServerType[] = [];

const serverEnv = {
  DATABASE_URL: database.url,
  DB_DRIVER: 'node-postgres',
  APP_BASE_URL: APP,
  SECURE_COOKIES: 'true',
  SESSION_COOKIE_SCOPE: 'host',
  BETTER_AUTH_SECRET: 'fixture-secret-of-at-least-thirty-two-characters',
  TOKEN_PEPPERS: '1:fixture-pepper-of-at-least-thirty-two-characters',
  AUTH_RATE_LIMIT: 'on',
  SIGN_IN_POLICY: 'closed-registration',
  TENANT_CREATION: 'closed',
  EMAIL_TRANSPORT: 'none',
  OAUTH_SERVER: 'on',
};

const listen = async (trustedProxies: string): Promise<string> => {
  const env = parseEnv({ ...serverEnv, AUTH_TRUSTED_PROXIES: trustedProxies });
  if (!env.success) throw env.error;
  const app = buildApp(createDeps({ ...env.data, APP_BASE_URL: APP }, { db }));
  const server = serve({ fetch: nativePublicFetch(app.fetch, false, trustedProxyMatcher(env.data.AUTH_TRUSTED_PROXIES)), port: 0, hostname: '127.0.0.1' });
  servers.push(server);
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The listener has no port');
  return `http://127.0.0.1:${address.port}`;
};

let behindIngress = '';
let direct = '';

/** What the ingress passes on: plain HTTP to the pod with the public Host, which `fetch` cannot set. */
const forward = async (request: Request): Promise<Response> => {
  const body = Buffer.from(await request.arrayBuffer());
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(request.url, {
      method: request.method,
      headers: { ...Object.fromEntries(request.headers), host: new URL(APP).host, 'content-length': body.length, connection: 'close' },
    }, (incoming) => {
      const chunks: Buffer[] = [];
      incoming.on('data', (chunk: Buffer) => { chunks.push(chunk); });
      incoming.on('error', reject);
      incoming.on('end', () => {
        const headers = new Headers();
        for (const [name, values] of Object.entries(incoming.headersDistinct)) for (const value of values ?? []) headers.append(name, value);
        const status = incoming.statusCode ?? 0;
        resolve(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, headers }));
      });
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
};

const page = (path: string, init: RequestInit = {}) => forward(new Request(`${behindIngress}${path}`, init));

const send = (origin: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  forward(authRequest(origin, path, body, { origin: APP, ...headers }));

const signIn = (origin: string, forwardedFor: string, password = PASSWORD, email = EMAIL) =>
  send(origin, '/sign-in/email', { email, password }, { 'x-forwarded-for': forwardedFor });

const script = (name: string, args: readonly string[] = [], extra: NodeJS.ProcessEnv = {}) =>
  run(join(process.cwd(), 'node_modules/.bin/tsx'), [`server/adapters/db/${name}.ts`, ...args], { ...serverEnv, ...extra });

const firstAccount = (host: string) => script('first-account', [], { FIRST_ACCOUNT_EMAIL: EMAIL, FIRST_ACCOUNT_NAME: 'Owner', FIRST_ACCOUNT_HOST: host });

const passwordLink = (args: readonly string[], extra: NodeJS.ProcessEnv = {}) => script('password-link', args, extra);

const SUBPROCESS_TEST_MS = 60_000;

const tokenOf = (stdout: string): string => new URLSearchParams(new URL(stdout.trim()).hash.slice(1)).get('token') ?? '';

beforeAll(async () => {
  await database.create();
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  [behindIngress, direct] = await Promise.all([listen('127.0.0.0/8'), listen('10.42.0.0/16')]);
  const created = await firstAccount(HOST);
  expect([created.code, created.stdout]).toEqual([0, expect.stringContaining(`host=${HOST}`)]);
  const link = await passwordLink([EMAIL]);
  expect(link.code).toBe(0);
  const set = await send(behindIngress, '/reset-password', { token: tokenOf(link.stdout), newPassword: PASSWORD });
  expect(set.status).toBe(200);
}, 60_000);

beforeEach(async () => {
  await pool.query('DELETE FROM rate_limit');
});

afterAll(async () => {
  await Promise.all(servers.map(async (server) => {
    server.close();
    await once(server, 'close');
  }));
  rmSync(home, { recursive: true, force: true });
  await pool.end();
  await database.drop();
});

describe('pnpm run db:password-link', () => {
  it('writes the link to stdout only and keeps the token out of the path and query', async () => {
    const { code, stdout, stderr } = await passwordLink(['--', EMAIL.toUpperCase()]);
    expect(code).toBe(0);
    const link = new URL(stdout.trim());
    expect([link.origin, link.pathname, link.search]).toEqual([APP, '/reset-password', '']);
    expect(tokenOf(stdout)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(stderr).toContain('within 15 minutes');
    expect(stderr).not.toContain(tokenOf(stdout));
    const { rows } = await pool.query("SELECT expires_at - now() < interval '15 minutes 1 second' AS short FROM verification");
    expect(rows).toEqual([{ short: true }]);
  }, SUBPROCESS_TEST_MS);

  it.concurrent.each([
    ['an unknown address', ['stranger@taskoid.example'], {}, 1, 'no account has this address'],
    ['no address', [], {}, 2, 'Usage: password-link'],
    ['together-only', [EMAIL], { SIGN_IN_POLICY: 'together-only' }, 1, 'SIGN_IN_POLICY has no password sign-in'],
    ['tailscale mode', [EMAIL], { TASKOID_AUTH_MODE: 'tailscale-single-owner' }, 1, 'TASKOID_AUTH_MODE has no password sign-in'],
    ['no public address', [EMAIL], { APP_BASE_URL: '' }, 1, 'APP_BASE_URL'],
  ])('refuses %s and prints no link', async (_label, args, extra, code, message) => {
    const result = await passwordLink(args, extra);
    expect([result.code, result.stdout]).toEqual([code, '']);
    expect(result.stderr).toContain(message);
  }, SUBPROCESS_TEST_MS);
});

describe('pnpm run db:first-account with a host', () => {
  it('keeps the host on a later run and refuses the host of another workspace', async () => {
    await pool.query("INSERT INTO tenants (id, public_id, slug, name, created_at) VALUES ('other', '019b0000-0000-7000-8000-000000000042', 'other', 'Other', now()::text)");
    await pool.query("INSERT INTO tenant_domains (id, tenant_id, domain, kind, verified) VALUES ('other-host', 'other', 'taken.example', 'custom', true)");
    try {
      const [again, taken] = await Promise.all([firstAccount(HOST), firstAccount('taken.example')]);
      expect([again.code, again.stdout]).toEqual([0, expect.stringContaining('First account unchanged')]);
      expect([taken.code, taken.stdout]).toEqual([1, '']);
      expect(taken.stderr).toContain('another workspace already serves taken.example');
      const { rows } = await pool.query("SELECT domain, tenant_id = 'other' AS other FROM tenant_domains ORDER BY domain");
      expect(rows).toEqual([{ domain: 'taken.example', other: true }, { domain: HOST, other: false }]);
    } finally {
      await pool.query("DELETE FROM tenants WHERE id = 'other'");
    }
  }, SUBPROCESS_TEST_MS);
});

describe('password guessing from the internet', () => {
  const guess = async (origin: string, addresses: readonly string[]) => {
    const statuses: number[] = [];
    for (const address of addresses) statuses.push((await signIn(origin, address, 'a wrong password')).status);
    return statuses;
  };

  it('stops one client after three attempts whatever prefix it writes, and leaves others alone', async () => {
    const spoofed = ['203.0.113.5', '198.51.100.1, 203.0.113.5', '198.51.100.2, 203.0.113.5', '198.51.100.3, 203.0.113.5', '127.0.0.1, 203.0.113.5'];
    expect(await guess(behindIngress, spoofed)).toEqual([401, 401, 401, 429, 429]);
    expect((await signIn(behindIngress, '203.0.113.5')).status).toBe(429);
    expect((await signIn(behindIngress, '203.0.113.6')).status).toBe(200);
  });

  it('counts a peer that is no trusted proxy as itself however it rotates X-Forwarded-For', async () => {
    expect(await guess(direct, ['203.0.113.5', '203.0.113.6', '203.0.113.7', '203.0.113.8', '10.42.0.7'])).toEqual([401, 401, 401, 429, 429]);
  });
});

describe('the checks a deploy runs from outside', () => {
  it('pass their sign-in part against this server', async () => {
    const live = { fetch: (input: string, init?: RequestInit) => fetch(input, init), probePassword: livePasswordProbe, probeAuthRoute: liveAuthRouteProbe };
    const checks = await runVerify({ baseUrl: direct, expectSha: undefined, authStage: 'own-accounts' }, live);
    expect(checks.filter(({ name }) => /^(auth|config|spoof)\./.test(name)).map(({ name, status }) => [name, status])).toEqual([
      'config.sign-in', 'spoof.api', 'spoof.mcp', 'auth.password', 'auth.sign-up', 'auth.magic-link', 'auth.password-reset', 'auth.rate-limit',
    ].map((name) => [name, 'ok']));
    const attested = await runAttest(direct, { expectSha: undefined }, live.fetch, 'closed-registration');
    expect(attested.find(({ name }) => name === 'config.sign-in')?.status).toBe('ok');
    expect((await pool.query('SELECT 1 FROM "user"')).rows).toHaveLength(1);
  });
});

describe('the clients of an owner with a password', () => {
  let cookie = '';
  let slug = '';

  const api = (path: string, headers: Record<string, string>, body?: unknown) =>
    page(path, {
      headers: { origin: APP, 'x-tenant': slug, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });

  const me = async (headers: Record<string, string>) => {
    const response = await api(API_PATHS.currentMe, headers);
    const parsed = envelopeSchema(currentMeSchema.omit({ scopes: true })).parse(await response.json());
    if (!parsed.ok) throw new Error(parsed.code);
    return parsed.data;
  };

  const issueAgentToken = async () => {
    const response = await api('/api/v1/tokens', { cookie }, {
      name: 'Codex on a laptop',
      scopes: ['profile:read', 'projects:read', 'tasks:read', 'tasks:create', 'tasks:update', 'tasks:complete', 'epics:write'],
      projectAccess: { mode: 'all_including_future' },
      agent: { kind: 'codex', host: 'laptop' },
    });
    const issued = envelopeSchema(apiTokenIssuedSchema).parse(await response.json());
    if (!issued.ok) throw new Error(issued.code);
    return issued.data;
  };

  const callMcp = (secret: string, params: unknown) =>
    api(MCP_PATH, { authorization: `Bearer ${secret}`, accept: 'application/json' }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params });

  beforeEach(async () => {
    const response = await signIn(behindIngress, '203.0.113.9');
    expect(response.status).toBe(200);
    expect(response.headers.getSetCookie().every((entry) => entry.startsWith('__Secure-'))).toBe(true);
    cookie = cookieHeader(response);
    slug = z.object({ slug: z.string() }).parse((await pool.query('SELECT slug FROM tenants')).rows[0]).slug;
  });

  it('are told that registration is closed and no mail is sent', async () => {
    const config = envelopeSchema(authConfigOutputSchema).parse(await (await page(API_PATHS.config)).json());
    expect(config).toEqual({ ok: true, data: { googleEnabled: false, emailEnabled: false, signIn: { policy: 'closed-registration', together: false } } });
  });

  it('open the workspace of the owner on the public host without naming it', async () => {
    const response = await page('/api/me', { headers: { cookie } });
    expect(z.object({ data: z.object({ tenant: z.object({ slug: z.string() }) }) }).parse(await response.json()).data.tenant.slug).toBe(slug);
  });

  it('give an agent its own token over REST and MCP, recorded as the agent', async () => {
    const { token, secret } = await issueAgentToken();
    expect(token).toMatchObject({ kind: 'agent', agent: { kind: 'codex', host: 'laptop' } });
    expect((await me({ cookie })).actor?.kind).toBe('human');
    const agent = await me({ authorization: `Bearer ${secret}` });
    expect(agent.actor?.kind).toBe('agent');

    const created = await callMcp(secret, { name: 'create_tasks', arguments: { commandId: 'closed-registration', items: [{ clientItemId: 'a', title: 'From the agent', projectId: agent.inboxProjectId }] } });
    expect(created.status).toBe(200);
    expect(await created.text()).toContain('From the agent');
    const { rows } = await pool.query(`SELECT a.kind, a.agent_kind, a.host_label FROM audit_events e JOIN actors a ON a.id = e.actor_id
      WHERE e.action = 'task.create' ORDER BY e.seq DESC LIMIT 1`);
    expect(rows).toEqual([{ kind: 'agent', agent_kind: 'codex', host_label: 'laptop' }]);
  });

  it('drive the CLI with a token', async () => {
    const { secret } = await issueAgentToken();
    const cli = (...args: string[]) => run(join(process.cwd(), 'node_modules/.bin/tsx'), ['packages/cli/src/main.ts', '--json', ...args], {
      HOME: home, XDG_CONFIG_HOME: home, TASKOID_ORIGIN: behindIngress, TASKOID_WORKSPACE: slug, OWNER_TOKEN: secret,
    });
    const login = await cli('login', '--token-env', 'OWNER_TOKEN');
    expect([login.code, login.stdout]).toEqual([0, expect.stringContaining(EMAIL)]);
    const { code, stdout } = await cli('project', 'list');
    expect([code, stdout]).toEqual([0, expect.stringContaining('"items"')]);
  }, SUBPROCESS_TEST_MS);

  it('sign the Apple app in through the OAuth server and refresh it', async () => {
    const params = new URLSearchParams({
      client_id: 'taskoid-apple', redirect_uri: APPLE_REDIRECT, response_type: 'code', state: 'state-1',
      code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'), code_challenge_method: 'S256',
      scope: 'profile:read projects:read tasks:read', resource: APP,
    });
    const visitor = await page(`/oauth/authorize?${params.toString()}`);
    expect([visitor.status, visitor.headers.get('location')]).toEqual([302, expect.stringMatching(/^\/login\?returnTo=/)]);

    params.set('decision', 'approve');
    params.set('workspace', slug);
    const approved = await page('/oauth/authorize', {
      method: 'POST', body: params,
      headers: { cookie, origin: APP, 'sec-fetch-site': 'same-origin' },
    });
    const callback = new URL(approved.headers.get('location') ?? '');
    expect(callback.href.startsWith(`${APPLE_REDIRECT}?`)).toBe(true);

    const exchange = async (fields: Record<string, string>) => {
      const response = await page('/oauth/token', { method: 'POST', body: new URLSearchParams({ client_id: 'taskoid-apple', ...fields }) });
      return z.object({ access_token: z.string(), refresh_token: z.string() }).parse(await response.json());
    };
    const first = await exchange({
      grant_type: 'authorization_code', code: callback.searchParams.get('code') ?? '', code_verifier: VERIFIER, redirect_uri: APPLE_REDIRECT,
    });
    expect((await me({ authorization: `Bearer ${first.access_token}` })).email).toBe(EMAIL);
    const next = await exchange({ grant_type: 'refresh_token', refresh_token: first.refresh_token });
    expect((await me({ authorization: `Bearer ${next.access_token}` })).email).toBe(EMAIL);
  });
});
