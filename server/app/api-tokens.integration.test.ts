import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiTokenIssuedSchema, apiTokensListSchema, envelopeSchema, pageSchema, projectWireSchema } from '@taskoid/contract';
import { decodePublicId, parseApiToken } from '@taskoid/domain';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps, LIVE_STREAM_DEFAULTS } from './composition.js';
import { parseEnv } from './env.js';
import { BETTER_AUTH_API_PATH_PATTERN } from '#adapters/auth/create-auth.js';

const database = `taskoid_api_tokens_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('API token integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });
const APP = 'http://localhost:46317';

type App = ReturnType<typeof buildApp>;
interface Account { session: string; slug: string; userId: string }

let app: App | undefined;
let alice: Account | undefined;
let bob: Account | undefined;
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const required = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} is not ready`);
  return value;
};

const call = (account: Account, path: string, init: { method?: string; body?: unknown; bearer?: string; tenant?: string } = {}) =>
  required(app, 'app').request(`${APP}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${init.bearer ?? account.session}`,
      'x-tenant': init.tenant ?? account.slug,
      origin: APP,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });

const signUp = async (name: string): Promise<Account> => {
  const response = await required(app, 'app').request(emailAuthRequest(APP, 'signUp', {
    email: `${randomUUID()}@example.test`, name, password: 'api-token-test-password',
  }));
  const parsed = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await response.json());
  const workspace = z.object({ slug: z.string() }).parse(
    (await pool.query('SELECT slug FROM tenants WHERE id = $1', [`personal-${parsed.user.id}`])).rows[0],
  );
  return { session: parsed.token, slug: workspace.slug, userId: parsed.user.id };
};

const projectId = async (account: Account, key: string) => {
  const response = await call(account, '/api/v1/projects', { method: 'POST', body: { key, name: key } });
  const parsed = envelopeSchema(projectWireSchema).parse(await response.json());
  if (!parsed.ok) throw new Error(`Project ${key} was not created`);
  return parsed.data.id;
};

const issuedSchema = envelopeSchema(apiTokenIssuedSchema);
const mint = async (account: Account, body: Record<string, unknown>) => {
  const response = await call(account, '/api/v1/tokens', { method: 'POST', body });
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const parsed = issuedSchema.parse(await response.json());
  if (!parsed.ok) throw new Error('The token was not issued');
  return parsed.data;
};

const tokenRow = async (publicId: string) => {
  const result = await pool.query('SELECT * FROM api_tokens WHERE id = $1', [decodePublicId('tok', publicId)]);
  return z.record(z.string(), z.unknown()).parse(result.rows[0]);
};

const projectIds = async (account: Account, bearer: string) => {
  const parsed = envelopeSchema(pageSchema(projectWireSchema)).parse(await (await call(account, '/api/v1/projects', { bearer })).json());
  return parsed.ok ? parsed.data.items.map((item) => item.id) : null;
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const parsed = parseEnv({
    DATABASE_URL: base.href, DB_DRIVER: 'node-postgres', APP_BASE_URL: APP, APP_BASE_DOMAIN: 'localhost', AUTH_RATE_LIMIT: 'off',
    BETTER_AUTH_SECRET: 'api-token-integration-secret-at-least-32-characters',
    TOKEN_PEPPERS: '1:integration-pepper-one-at-least-32-chars,2:integration-pepper-two-at-least-32-chars',
    TOKEN_MAX_DAYS: '120',
  });
  if (!parsed.success) throw parsed.error;
  const deps = createDeps({ ...parsed.data, APP_BASE_URL: APP }, { db, email: { sendMail: async () => {} } });
  app = buildApp({ ...deps, liveStream: { ...LIVE_STREAM_DEFAULTS, pollMs: 50, recheckMs: 50 } });
  alice = await signUp('Alice');
  bob = await signUp('Bob');
}, 60_000);

afterAll(async () => {
  try {
    closing = true;
    await pool.end();
    if (databaseCreated) await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
});

describe('migration 0033', () => {
  it('stores a digest column and no column able to hold the raw secret', async () => {
    const columns = await pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'api_tokens' ORDER BY column_name");
    const names = columns.rows.map((row: unknown) => z.object({ column_name: z.string() }).parse(row).column_name);
    expect(names).toContain('secret_digest');
    expect(names.filter((name) => name.includes('secret') || name.includes('token'))).toEqual(['secret_digest']);
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'Probe', scopes: ['tasks:read'], projectAccess: { mode: 'all_including_future' } });
    const row = await tokenRow(issued.token.id);
    await expect(pool.query('UPDATE api_tokens SET secret_digest = $1 WHERE id = $2', ['not-a-digest', row['id']])).rejects.toThrow();
    await expect(pool.query("UPDATE api_tokens SET scopes = '{}' WHERE id = $1", [row['id']])).rejects.toThrow();
    await expect(pool.query('UPDATE api_tokens SET expires_at = created_at WHERE id = $1', [row['id']])).rejects.toThrow();
  });
});

const secretOf = (raw: string): string => {
  const parts = parseApiToken(raw);
  if (!parts) throw new Error('The issued token does not parse');
  expect(parts.secret).toHaveLength(43);
  return parts.secret;
};

describe('personal API tokens over HTTP and Postgres', () => {
  it('returns the secret once, stores only a peppered digest and never lists either', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'Laptop CLI', scopes: ['tasks:read', 'projects:read'], projectAccess: { mode: 'all_including_future' } });
    const secretPart = secretOf(issued.secret);
    const row = await tokenRow(issued.token.id);
    expect(row['pepper_version']).toBe(2);
    expect(row['secret_digest']).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(secretPart);
    const listed = await (await call(owner, '/api/v1/tokens')).text();
    expect(apiTokensListSchema.parse(z.object({ data: z.unknown() }).parse(JSON.parse(listed)).data).items.map((item) => item.id)).toContain(issued.token.id);
    expect(listed).not.toContain(secretPart);
    expect(listed).not.toContain(String(row['secret_digest']));
    expect((await call(owner, '/api/me', { bearer: issued.secret })).status).toBe(200);
  });

  it('ignores an Idempotency-Key on create and rotate so no secret reaches the idempotency store', async () => {
    const owner = required(alice, 'alice');
    const key = randomUUID();
    const issue = async (path: string, body: Record<string, unknown>) => {
      const response = await required(app, 'app').request(`${APP}${path}`, {
        method: 'POST', body: JSON.stringify(body),
        headers: { authorization: `Bearer ${owner.session}`, 'x-tenant': owner.slug, origin: APP, 'content-type': 'application/json', 'Idempotency-Key': key },
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('Idempotent-Replayed')).toBeNull();
      const parsed = issuedSchema.parse(await response.json());
      if (!parsed.ok) throw new Error('The token was not issued');
      return parsed.data;
    };
    const body = { name: 'Keyed', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } };
    const first = await issue('/api/v1/tokens', body);
    const second = await issue('/api/v1/tokens', body);
    const rotated = await issue(`/api/v1/tokens/${first.token.id}/rotate`, {});
    expect(new Set([first.token.id, second.token.id, rotated.token.id]).size).toBe(3);
    const stored = JSON.stringify((await pool.query('SELECT * FROM idempotency_records')).rows);
    for (const { secret } of [first, second, rotated]) {
      expect(stored).not.toContain(secret);
      expect(stored).not.toContain(secretOf(secret));
    }
    expect((await pool.query('SELECT count(*)::int AS n FROM idempotency_records WHERE key = $1', [key])).rows).toEqual([{ n: 0 }]);
  });

  it('keeps a token inside its scopes and refuses to mint or manage tokens with it', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'Reader', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } });
    expect((await call(owner, '/api/v1/projects', { bearer: issued.secret })).status).toBe(200);
    expect((await call(owner, '/api/v1/projects', { method: 'POST', body: { key: 'ESC', name: 'Escalate' }, bearer: issued.secret })).status).toBe(403);
    expect((await call(owner, '/api/v1/tasks', { bearer: issued.secret })).status).toBe(403);
    const minted = await call(owner, '/api/v1/tokens', {
      method: 'POST', bearer: issued.secret,
      body: { name: 'Child', scopes: ['projects:create'], projectAccess: { mode: 'all_including_future' } },
    });
    expect(minted.status).toBe(403);
    expect((await call(owner, '/api/v1/tokens', { bearer: issued.secret })).status).toBe(403);
    expect((await call(owner, `/api/v1/tokens/${issued.token.id}/revoke`, { method: 'POST', body: {}, bearer: issued.secret })).status).toBe(403);
    expect((await call(owner, '/api/tenants', { bearer: issued.secret })).status).toBe(403);
    expect((await call(owner, `/api/v1/tokens/${issued.token.id}/rotate`, { method: 'POST', body: { scopes: ['projects:read', 'projects:create'] } })).status).toBe(403);
    expect((await call(owner, BETTER_AUTH_API_PATH_PATTERN.replace('*', 'get-session'), { bearer: issued.secret })).status).toBe(403);
  });

  it('confines a listed token to its projects', async () => {
    const owner = required(alice, 'alice');
    const inside = await projectId(owner, 'INS');
    const outside = await projectId(owner, 'OUT');
    const issued = await mint(owner, { name: 'Scoped', scopes: ['projects:read', 'tasks:read', 'tasks:create'], projectAccess: { mode: 'listed', projectIds: [inside] } });
    const visible = await projectIds(owner, issued.secret);
    expect(visible).toContain(inside);
    expect(visible).not.toContain(outside);
    expect((await call(owner, `/api/v1/projects/${outside}`, { bearer: issued.secret })).status).not.toBe(200);
    expect((await call(owner, `/api/v1/projects/${inside}`, { bearer: issued.secret })).status).toBe(200);
    expect((await call(owner, '/api/v1/tasks', { method: 'POST', body: { title: 'Allowed', projectId: inside }, bearer: issued.secret })).status).toBe(200);
    expect((await call(owner, '/api/v1/tasks', { method: 'POST', body: { title: 'Smuggled', projectId: outside }, bearer: issued.secret })).status).toBe(404);
    const created = z.object({ data: z.object({ task: z.object({ ref: z.string() }) }) })
      .parse(await (await call(owner, '/api/v1/tasks', { method: 'POST', body: { title: 'Elsewhere', projectId: outside } })).json());
    expect((await call(owner, `/api/v1/tasks/${created.data.task.ref}`, { bearer: issued.secret })).status).toBe(404);
    expect((await call(owner, `/api/v1/tasks/${created.data.task.ref}`, { method: 'PATCH', body: { title: 'Hijacked' }, bearer: issued.secret })).status).toBe(403);
    expect((await call(owner, `/api/v1/statuses?projectId=${outside}`, { bearer: issued.secret })).status).toBe(403);
    expect(await projectIds(owner, owner.session)).toEqual(expect.arrayContaining([inside, outside]));
  });

  it('never crosses into another workspace or another user', async () => {
    const owner = required(alice, 'alice');
    const stranger = required(bob, 'bob');
    const issued = await mint(owner, { name: 'Mine', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } });
    const foreign = await call(owner, '/api/v1/projects', { bearer: issued.secret, tenant: stranger.slug });
    expect([403, 404]).toContain(foreign.status);
    expect((await call(stranger, '/api/v1/tokens')).status).toBe(200);
    expect(await (await call(stranger, '/api/v1/tokens')).text()).not.toContain(issued.token.id);
    expect((await call(stranger, `/api/v1/tokens/${issued.token.id}/revoke`, { method: 'POST', body: {} })).status).toBe(404);
    expect((await call(stranger, `/api/v1/tokens/${issued.token.id}/rotate`, { method: 'POST', body: {} })).status).toBe(404);
    expect((await call(owner, '/api/v1/projects', { bearer: issued.secret })).status).toBe(200);
  });

  it('rejects a revoked or an expired token, and revokes idempotently', async () => {
    const owner = required(alice, 'alice');
    const revoked = await mint(owner, { name: 'Revoked', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } });
    const first = await call(owner, `/api/v1/tokens/${revoked.token.id}/revoke`, { method: 'POST', body: { reason: 'lost laptop' } });
    const second = await call(owner, `/api/v1/tokens/${revoked.token.id}/revoke`, { method: 'POST' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    const revokedAt = (response: unknown) => z.object({ data: z.object({ token: z.object({ revokedAt: z.string() }) }) }).parse(response).data.token.revokedAt;
    expect(revokedAt(await second.json())).toBe(revokedAt(await first.json()));
    expect((await call(owner, '/api/v1/projects', { bearer: revoked.secret })).status).toBe(401);

    const expired = await mint(owner, { name: 'Expired', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } });
    await pool.query("UPDATE api_tokens SET created_at = now() - interval '2 days', expires_at = now() - interval '1 second' WHERE id = $1", [decodePublicId('tok', expired.token.id)]);
    expect((await call(owner, '/api/v1/projects', { bearer: expired.secret })).status).toBe(401);
    const tampered = expired.secret.replace(/_v1_[0-9a-f]{6}/, '_v1_ffffff');
    expect((await call(owner, '/api/v1/projects', { bearer: tampered })).status).toBe(401);
  });

  it('lets exactly one of many concurrent rotations win and keeps the overlap', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'Rotating', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } });
    const attempts = await Promise.all(Array.from({ length: 6 }, () =>
      call(owner, `/api/v1/tokens/${issued.token.id}/rotate`, { method: 'POST', body: { overlapSeconds: 600 } })));
    expect(attempts.map((response) => response.status).sort()).toEqual([200, 409, 409, 409, 409, 409]);
    const winner = attempts.find((response) => response.status === 200);
    const parsed = issuedSchema.parse(await required(winner, 'winner').json());
    if (!parsed.ok) throw new Error('The rotation did not issue a token');
    expect(parsed.data.token.rotatedFromId).toBe(issued.token.id);
    const successors = await pool.query('SELECT count(*)::int AS n FROM api_tokens WHERE rotated_from_id = $1', [decodePublicId('tok', issued.token.id)]);
    expect(successors.rows[0]).toEqual({ n: 1 });
    expect((await call(owner, '/api/v1/projects', { bearer: issued.secret })).status).toBe(200);
    expect((await call(owner, '/api/v1/projects', { bearer: parsed.data.secret })).status).toBe(200);
  });

  it('revokes a compromised token at once on rotation', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'Leaked', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } });
    const rotated = await call(owner, `/api/v1/tokens/${issued.token.id}/rotate`, { method: 'POST', body: { compromised: true } });
    expect(rotated.status).toBe(200);
    expect((await call(owner, '/api/v1/projects', { bearer: issued.secret })).status).toBe(401);
  });

  it('records the last use without failing the request', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'Touch', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } });
    expect((await tokenRow(issued.token.id))['last_used_at']).toBeNull();
    await call(owner, '/api/v1/projects', { bearer: issued.secret });
    expect((await tokenRow(issued.token.id))['last_used_at']).not.toBeNull();
  });

  it('ends a live stream once its token is revoked', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'Live', scopes: ['changes:read'], projectAccess: { mode: 'all_including_future' } });
    const controller = new AbortController();
    const stream = await required(app, 'app').request(`${APP}/api/v1/events/stream`, {
      headers: { authorization: `Bearer ${issued.secret}`, 'x-tenant': owner.slug, accept: 'text/event-stream' },
      signal: controller.signal,
    });
    expect(stream.status).toBe(200);
    const reader = required(stream.body ?? undefined, 'stream body').getReader();
    expect((await call(owner, `/api/v1/tokens/${issued.token.id}/revoke`, { method: 'POST' })).status).toBe(200);
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 5000;
    while (!text.includes('event: revoked') && Date.now() < deadline) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    controller.abort();
    expect(text).toContain('event: revoked');
    expect(text).toContain('unauthorized');
  });

  const mcp = (account: Account, bearer: string, method: string, params?: Record<string, unknown>) =>
    required(app, 'app').request(`${APP}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'x-tenant': account.slug, origin: APP, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }),
    });
  const toolResult = z.object({ result: z.object({ isError: z.boolean().optional(), structuredContent: z.object({ ok: z.boolean(), error: z.object({ code: z.string() }).optional() }) }) });

  it('lets a read-only token use the MCP read tools and denies every write tool', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, {
      name: 'MCP reader', scopes: ['profile:read', 'projects:read', 'tasks:read', 'epics:read', 'changes:read'], projectAccess: { mode: 'all_including_future' },
    });
    const listed = await mcp(owner, issued.secret, 'tools/list');
    expect(listed.status).toBe(200);
    const names = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) }).parse(await listed.json()).result.tools.map((tool) => tool.name);
    expect(names).toContain('find_tasks');
    expect(names).not.toContain('create_tasks');
    expect(names).not.toContain('update_epic');

    const read = toolResult.parse(await (await mcp(owner, issued.secret, 'tools/call', { name: 'find_tasks', arguments: {} })).json());
    expect(read.result.structuredContent.ok).toBe(true);

    const before = await pool.query('SELECT count(*)::int AS n FROM tasks');
    for (const [name, args] of [
      ['create_tasks', { commandId: 'mcp-read-only', items: [{ clientItemId: 'a', title: 'Should not exist' }] }],
      ['create_epic', { title: 'Should not exist' }],
      ['complete_tasks', { commandId: 'mcp-read-only-complete', items: [] }],
    ] as const) {
      const denied = toolResult.parse(await (await mcp(owner, issued.secret, 'tools/call', { name, arguments: args })).json());
      expect(denied.result.isError, name).toBe(true);
      expect(denied.result.structuredContent.error?.code, name).toBe('forbidden');
    }
    expect((await pool.query('SELECT count(*)::int AS n FROM tasks')).rows[0]).toEqual(before.rows[0]);
  });

  it('rejects a revoked token on the MCP endpoint at once', async () => {
    const owner = required(alice, 'alice');
    const issued = await mint(owner, { name: 'MCP revoked', scopes: ['profile:read', 'tasks:read', 'tasks:create'], projectAccess: { mode: 'all_including_future' } });
    expect((await mcp(owner, issued.secret, 'tools/list')).status).toBe(200);
    expect((await call(owner, `/api/v1/tokens/${issued.token.id}/revoke`, { method: 'POST' })).status).toBe(200);
    const rejected = await mcp(owner, issued.secret, 'tools/call', { name: 'find_tasks', arguments: {} });
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get('www-authenticate')).toContain('Bearer');
    expect(z.object({ code: z.string() }).parse(await rejected.json()).code).toBe('auth_required');
  });
});
