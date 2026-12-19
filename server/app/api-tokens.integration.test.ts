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

  it('redacts sensitive tasks in MCP tools and resources without sensitive:read', async () => {
    const owner = required(alice, 'alice');
    const project = await projectId(owner, 'MSN');
    const task = await addTask(owner, { title: 'Payroll', description: 'MCP IBAN body', projectId: project, externalRefs: [{ source: 'erp', id: 'mcp-inv-1' }] });
    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', project)]);
    const scopes = ['profile:read', 'projects:read', 'tasks:read', 'tasks:update'];
    const blind = await mint(owner, { name: 'MCP blind', scopes, projectAccess: { mode: 'all_including_future' } });
    const cleared = await mint(owner, { name: 'MCP cleared', scopes: [...scopes, 'sensitive:read'], projectAccess: { mode: 'all_including_future' } });
    const reads = [
      ['tools/call', { name: 'get_tasks', arguments: { ids: [task.ref], include: ['labels', 'relations'] } }],
      ['resources/read', { uri: `taskoid://task/${task.id}` }],
    ] as const;
    for (const [method, params] of reads) {
      const label = `${method} ${JSON.stringify(params)}`;
      const hidden = await mcp(owner, blind.secret, method, params);
      expect(hidden.status, label).toBe(200);
      const hiddenText = await hidden.text();
      expect(hiddenText, label).toContain(task.id);
      expect(hiddenText, label).toContain('[sensitive]');
      expect(hiddenText, label).not.toContain('MCP IBAN body');
      expect(hiddenText, label).not.toContain('mcp-inv-1');
      expect(await (await mcp(owner, cleared.secret, method, params)).text(), label).toContain('MCP IBAN body');
    }
    for (const [method, params] of [
      ['tools/call', { name: 'find_tasks', arguments: { projectId: project } }],
      ['resources/read', { uri: `taskoid://project/${project}/agent-context` }],
    ] as const) {
      const listed = await (await mcp(owner, blind.secret, method, params)).text();
      expect(listed, method).toContain(task.id);
      expect(listed, method).not.toContain('MCP IBAN body');
      expect(listed, method).not.toContain('mcp-inv-1');
    }
    const renamed = await mcp(owner, blind.secret, 'tools/call', {
      name: 'update_tasks', arguments: { commandId: 'mcp-sensitive-rename', mode: 'apply', items: [{ id: task.id, set: { title: 'Payroll renamed' } }] },
    });
    const renamedText = await renamed.text();
    expect(toolResult.parse(JSON.parse(renamedText)).result.structuredContent.ok).toBe(true);
    expect(renamedText).not.toContain('MCP IBAN body');
    expect(renamedText).not.toContain('mcp-inv-1');
  });

  it('redacts a replayed MCP update_epic detach receipt once its project turns sensitive, without writing again', async () => {
    const owner = required(alice, 'alice');
    const project = await projectId(owner, 'EDS');
    const created = await call(owner, '/api/v1/epics', { method: 'POST', body: { name: 'Detach replay' } });
    const epic = z.object({ data: z.object({ epic: z.object({ id: z.string() }).loose() }) }).parse(await created.json()).data.epic;
    const task = await addTask(owner, { title: 'Detached payroll', projectId: project, epicId: epic.id, blocked: true, blockedReason: 'Epic blocker reason', externalRefs: [{ source: 'erp', id: 'epc-inv-1' }] });
    const writer = await mint(owner, { name: 'MCP epic writer', scopes: ['profile:read', 'epics:read', 'epics:write', 'tasks:read', 'tasks:update'], projectAccess: { mode: 'all_including_future' } });
    const complete = { name: 'update_epic', arguments: { commandId: 'mcp-epic-detach', mode: 'apply', id: epic.id, action: 'complete', openTasks: 'detach' } };
    const first = await (await mcp(owner, writer.secret, 'tools/call', complete)).text();
    expect(toolResult.parse(JSON.parse(first)).result.structuredContent.ok).toBe(true);
    expect(first).toContain(task.id);
    expect(first).toContain('Epic blocker reason');
    expect(first).toContain('epc-inv-1');

    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', project)]);
    const written = async () => (await pool.query(
      'SELECT (SELECT version FROM epics WHERE id = $1) AS epic, (SELECT version FROM tasks WHERE id = $2) AS task, (SELECT count(*)::int FROM audit_events) AS audit',
      [decodePublicId('epc', epic.id), decodePublicId('tsk', task.id)],
    )).rows[0];
    const before = await written();
    const replayed = await (await mcp(owner, writer.secret, 'tools/call', complete)).text();
    expect(toolResult.parse(JSON.parse(replayed)).result.structuredContent.ok).toBe(true);
    expect(replayed).toContain(task.id);
    expect(replayed).toContain('[sensitive]');
    expect(replayed).not.toContain('Epic blocker reason');
    expect(replayed).not.toContain('epc-inv-1');
    expect(await written()).toEqual(before);
  });

  it('refuses MCP update_tasks terminal moves and reopens without tasks:complete', async () => {
    const owner = required(alice, 'alice');
    const project = await projectId(owner, 'MCO');
    const done = await statusOf(owner, project, 'completed');
    const cancelled = await statusOf(owner, project, 'cancelled');
    const open = await statusOf(owner, project, 'unstarted');
    const task = await addTask(owner, { title: 'MCP guarded', projectId: project });
    const finished = await addTask(owner, { title: 'MCP finished', projectId: project });
    expect((await call(owner, `/api/v1/tasks/${finished.ref}`, { method: 'PATCH', body: { statusId: done } })).status).toBe(200);
    const updater = await mint(owner, { name: 'MCP updater', scopes: ['profile:read', 'tasks:read', 'tasks:update'], projectAccess: { mode: 'all_including_future' } });
    const update = (commandId: string, id: string, set: Record<string, unknown>, mode = 'apply') =>
      mcp(owner, updater.secret, 'tools/call', { name: 'update_tasks', arguments: { commandId, mode, items: [{ id, set }] } });

    for (const [commandId, id, statusId, mode] of [
      ['mcp-complete', task.id, done, 'apply'], ['mcp-complete-dry', task.id, done, 'dry_run'],
      ['mcp-cancel', task.id, cancelled, 'apply'], ['mcp-reopen', finished.id, open, 'apply'],
    ] as const) {
      const denied = toolResult.parse(await (await update(commandId, id, { statusId }, mode)).json());
      expect(denied.result.isError, commandId).toBe(true);
      expect(denied.result.structuredContent.error?.code, commandId).toBe('insufficient_scope');
    }
    expect(toolResult.parse(await (await update('mcp-rename', task.id, { title: 'MCP renamed' })).json()).result.structuredContent.ok).toBe(true);
    expect(await taskOf(await call(owner, `/api/v1/tasks/${task.ref}`))).toMatchObject({ title: 'MCP renamed', statusId: task.statusId });
    expect(await taskOf(await call(owner, `/api/v1/tasks/${finished.ref}`))).toMatchObject({ statusId: done });
  });
});

const taskWire = z.object({
  id: z.string(), ref: z.string(), projectId: z.string(), statusId: z.string(), description: z.string(),
  externalRefs: z.array(z.unknown()), blockedReason: z.string().nullable(),
}).loose();
const taskOf = async (response: Response) => z.object({ data: z.object({ task: taskWire }) }).parse(await response.json()).data.task;
const problemOf = async (response: Response) => z.object({ ok: z.literal(false), code: z.string(), details: z.unknown().optional() }).loose().parse(await response.json());
const statusOf = async (account: Account, project: string, category: string) => {
  const page = z.object({ data: z.object({ items: z.array(z.object({ id: z.string(), category: z.string() }).loose()) }) })
    .parse(await (await call(account, `/api/v1/statuses?projectId=${project}`)).json());
  return required(page.data.items.find((status) => status.category === category), `${category} status`).id;
};
const addTask = async (account: Account, body: Record<string, unknown>) => taskOf(await call(account, '/api/v1/tasks', { method: 'POST', body }));
const auditEvents = async (account: Account, bearer: string) => {
  const events: { entityId: string; action: string; changes: string }[] = [];
  let cursor: string | null = null;
  do {
    const response = await call(account, `/api/v1/audit?limit=100${cursor === null ? '' : `&cursor=${cursor}`}`, { bearer });
    expect(response.status).toBe(200);
    const page = z.object({ data: z.object({ items: z.array(z.object({ entityId: z.string(), action: z.string(), changes: z.unknown() }).loose()), nextCursor: z.string().nullable() }) })
      .parse(await response.json());
    events.push(...page.data.items.map((item) => ({ entityId: item.entityId, action: item.action, changes: JSON.stringify(item.changes) })));
    cursor = page.data.nextCursor;
  } while (cursor !== null);
  return events;
};
const auditEntityIds = async (account: Account, bearer: string) => (await auditEvents(account, bearer)).map((event) => event.entityId);

describe('API token authorization boundaries', () => {
  it('mints and rotates only from a session signed in within the last five minutes', async () => {
    const email = `${randomUUID()}@example.test`;
    const password = 'api-token-test-password';
    const signedUp = z.object({ token: z.string(), user: z.object({ id: z.string() }) })
      .parse(await (await required(app, 'app').request(emailAuthRequest(APP, 'signUp', { email, name: 'Carol', password }))).json());
    const slug = z.object({ slug: z.string() }).parse((await pool.query('SELECT slug FROM tenants WHERE id = $1', [`personal-${signedUp.user.id}`])).rows[0]).slug;
    const carol: Account = { session: signedUp.token, slug, userId: signedUp.user.id };
    const body = { name: 'Fresh', scopes: ['projects:read'], projectAccess: { mode: 'all_including_future' } };
    const fresh = await call(carol, '/api/v1/tokens', { method: 'POST', body });
    expect(fresh.status).toBe(200);
    const issued = issuedSchema.parse(await fresh.json());
    if (!issued.ok) throw new Error('The token was not issued');

    await pool.query('UPDATE session SET created_at = $2 WHERE user_id = $1', [carol.userId, new Date(Date.now() - 6 * 60_000).toISOString()]);
    const stale = await call(carol, '/api/v1/tokens', { method: 'POST', body });
    expect(stale.status).toBe(403);
    expect(await problemOf(stale)).toMatchObject({ code: 'recent_auth_required', details: { maxAgeSeconds: 300 } });
    const staleRotate = await call(carol, `/api/v1/tokens/${issued.data.token.id}/rotate`, { method: 'POST', body: {} });
    expect(staleRotate.status).toBe(403);
    expect(await problemOf(staleRotate)).toMatchObject({ code: 'recent_auth_required' });
    expect((await call(carol, '/api/v1/tokens')).status).toBe(200);

    const signedIn = z.object({ token: z.string() }).parse(await (await required(app, 'app').request(emailAuthRequest(APP, 'signIn', { email, password }))).json());
    const again = { ...carol, session: signedIn.token };
    expect((await call(again, '/api/v1/tokens', { method: 'POST', body })).status).toBe(200);
    expect((await call(again, `/api/v1/tokens/${issued.data.token.id}/rotate`, { method: 'POST', body: {} })).status).toBe(200);
  });

  it('requires tasks:complete for terminal moves and each bulk operation its own scope', async () => {
    const owner = required(alice, 'alice');
    const project = await projectId(owner, 'SCP');
    const done = await statusOf(owner, project, 'completed');
    const open = await statusOf(owner, project, 'unstarted');
    const task = await addTask(owner, { title: 'Guarded', projectId: project });
    const finished = await addTask(owner, { title: 'Finished', projectId: project });
    expect((await call(owner, `/api/v1/tasks/${finished.ref}`, { method: 'PATCH', body: { statusId: done } })).status).toBe(200);
    const updater = await mint(owner, { name: 'Updater', scopes: ['tasks:read', 'tasks:update'], projectAccess: { mode: 'all_including_future' } });

    const patched = await call(owner, `/api/v1/tasks/${task.ref}`, { method: 'PATCH', body: { statusId: done }, bearer: updater.secret });
    expect(patched.status).toBe(403);
    expect(await problemOf(patched)).toMatchObject({ code: 'insufficient_scope', details: { required: 'tasks:complete' } });
    const reopened = await call(owner, `/api/v1/tasks/${finished.ref}`, { method: 'PATCH', body: { statusId: open }, bearer: updater.secret });
    expect(reopened.status).toBe(403);
    expect((await call(owner, `/api/v1/tasks/${task.ref}`, { method: 'PATCH', body: { title: 'Renamed' }, bearer: updater.secret })).status).toBe(200);

    for (const mode of ['atomic', 'partial'] as const) {
      const ops = [
        { clientItemId: 'rename', op: 'update', id: task.ref, input: { title: `Bulk ${mode}` } },
        { clientItemId: 'complete', op: 'complete', id: task.ref },
        { clientItemId: 'delete', op: 'delete', id: finished.ref },
        { clientItemId: 'create', op: 'create', input: { title: 'Smuggled', projectId: project } },
      ];
      for (const dryRun of ['', '?dryRun=true']) {
        const bulk = await call(owner, `/api/v1/tasks/bulk${dryRun}`, { method: 'POST', body: { mode, ops }, bearer: updater.secret });
        expect(bulk.status).toBe(403);
        const problem = await problemOf(bulk);
        expect(problem).toMatchObject({ code: 'insufficient_scope', details: { required: expect.arrayContaining(['tasks:complete', 'tasks:delete', 'tasks:create']) } });
      }
      const moved = await call(owner, '/api/v1/tasks/bulk', {
        method: 'POST', bearer: updater.secret,
        body: { mode, ops: [{ clientItemId: 'rename', op: 'update', id: task.ref, input: { title: 'Kept' } }, { clientItemId: 'move', op: 'update', id: task.ref, input: { statusId: done } }] },
      });
      expect(moved.status).toBe(403);
      expect(await problemOf(moved)).toMatchObject({ code: 'insufficient_scope' });
    }
    const after = await taskOf(await call(owner, `/api/v1/tasks/${task.ref}`));
    expect(after).toMatchObject({ title: 'Renamed', statusId: task.statusId });
    expect((await call(owner, `/api/v1/tasks/${finished.ref}`)).status).toBe(200);
    expect((await pool.query("SELECT count(*)::int AS n FROM tasks WHERE title = 'Smuggled'")).rows).toEqual([{ n: 0 }]);
  });

  it('never discloses an external-reference match outside the token projects or without tasks:read', async () => {
    const owner = required(alice, 'alice');
    const inside = await projectId(owner, 'XIN');
    const outside = await projectId(owner, 'XOU');
    const hidden = await addTask(owner, { title: 'Hidden', description: 'secret body', projectId: outside, externalRefs: [{ source: 'gh', id: 'outside-1' }] });
    const local = await addTask(owner, { title: 'Local', description: 'local body', projectId: inside, externalRefs: [{ source: 'gh', id: 'inside-1' }] });
    const capture = await mint(owner, { name: 'Capture', scopes: ['tasks:create'], projectAccess: { mode: 'listed', projectIds: [inside] } });
    const reader = await mint(owner, { name: 'Capture reader', scopes: ['tasks:create', 'tasks:read'], projectAccess: { mode: 'listed', projectIds: [inside] } });

    for (const query of ['', '?dryRun=true']) {
      for (const token of [capture, reader]) {
        const crossed = await call(owner, `/api/v1/tasks${query}`, {
          method: 'POST', bearer: token.secret, body: { title: 'Probe', projectId: inside, externalRefs: [{ source: 'gh', id: 'outside-1' }] },
        });
        expect(crossed.status).toBe(404);
        expect(await crossed.text()).not.toContain('secret body');
        const bulk = await call(owner, `/api/v1/tasks/bulk${query}`, {
          method: 'POST', bearer: token.secret,
          body: { mode: 'partial', ops: [{ clientItemId: 'probe', op: 'create', input: { title: 'Probe', projectId: inside, externalRefs: [{ source: 'gh', id: 'outside-1' }] } }] },
        });
        const text = await bulk.text();
        expect(text).not.toContain('secret body');
        expect(text).not.toContain(hidden.id);
      }
      const blind = await call(owner, `/api/v1/tasks${query}`, {
        method: 'POST', bearer: capture.secret, body: { title: 'Probe', projectId: inside, externalRefs: [{ source: 'gh', id: 'inside-1' }] },
      });
      expect(blind.status).toBe(409);
      const blindText = await blind.text();
      expect(blindText).not.toContain('local body');
      expect(blindText).not.toContain(local.id);
    }
    const seen = await call(owner, '/api/v1/tasks', {
      method: 'POST', bearer: reader.secret, body: { title: 'Probe', projectId: inside, externalRefs: [{ source: 'gh', id: 'inside-1' }] },
    });
    expect(seen.status).toBe(200);
    expect(await taskOf(seen)).toMatchObject({ id: local.id, description: 'local body' });
  });

  it('keeps idempotency receipts apart between a session and its tokens', async () => {
    const owner = required(alice, 'alice');
    const project = await projectId(owner, 'IDM');
    const capture = await mint(owner, { name: 'Keyed capture', scopes: ['tasks:create'], projectAccess: { mode: 'listed', projectIds: [project] } });
    const key = randomUUID();
    const post = (bearer: string) => required(app, 'app').request(`${APP}/api/v1/tasks`, {
      method: 'POST', body: JSON.stringify({ title: 'Keyed', description: 'session body', projectId: project }),
      headers: { authorization: `Bearer ${bearer}`, 'x-tenant': owner.slug, origin: APP, 'content-type': 'application/json', 'Idempotency-Key': key },
    });
    const first = await post(owner.session);
    expect(first.status).toBe(200);
    const created = await taskOf(first);
    const replay = await post(capture.secret);
    expect(replay.headers.get('Idempotent-Replayed')).toBeNull();
    expect(await replay.text()).not.toContain(created.id);
  });

  it('filters audit events to the listed projects of a token', async () => {
    const owner = required(alice, 'alice');
    const inside = await projectId(owner, 'AIN');
    const outside = await projectId(owner, 'AOU');
    const insideTask = await addTask(owner, { title: 'Audited inside', projectId: inside });
    const outsideTask = await addTask(owner, { title: 'Audited outside', projectId: outside });
    const moved = await addTask(owner, { title: 'Moved out', projectId: inside });
    expect((await call(owner, `/api/v1/tasks/${moved.id}`, { method: 'PATCH', body: { projectId: outside } })).status).toBe(200);
    expect((await call(owner, `/api/v1/tasks/${moved.id}`, { method: 'PATCH', body: { title: 'Renamed outside' } })).status).toBe(200);
    const arrived = await addTask(owner, { title: 'Born outside', projectId: outside });
    expect((await call(owner, `/api/v1/tasks/${arrived.id}`, { method: 'PATCH', body: { projectId: inside } })).status).toBe(200);
    expect((await call(owner, `/api/v1/tasks/${arrived.id}`, { method: 'PATCH', body: { title: 'Settled inside' } })).status).toBe(200);
    const linked = await call(owner, `/api/v1/tasks/${insideTask.ref}/relations`, { method: 'POST', body: { kind: 'relates_to', taskId: outsideTask.id } });
    expect(linked.status).toBe(200);
    const relation = z.object({ data: z.object({ relation: z.object({ id: z.string() }).loose() }) }).parse(await linked.json()).data.relation;
    const auditor = await mint(owner, { name: 'Auditor', scopes: ['audit:read', 'tasks:read'], projectAccess: { mode: 'listed', projectIds: [inside] } });
    const events = await auditEvents(owner, auditor.secret);
    const visible = events.map((event) => event.entityId);
    expect(visible).toContain(inside);
    expect(visible).toContain(insideTask.id);
    expect(visible).not.toContain(outside);
    expect(visible).not.toContain(outsideTask.id);
    expect(visible).not.toContain(relation.id);
    expect(events.filter((event) => event.changes.includes(outside))).toEqual([]);
    expect(events.filter((event) => event.changes.includes('Renamed outside'))).toEqual([]);
    expect(visible).not.toContain(moved.id);
    expect(events.filter((event) => event.entityId === arrived.id).map((event) => event.changes)).toEqual([expect.stringContaining('Settled inside')]);
    const wide = await mint(owner, { name: 'Wide auditor', scopes: ['audit:read', 'tasks:read'], projectAccess: { mode: 'all_including_future' } });
    const everything = await auditEntityIds(owner, wide.secret);
    expect(everything).toEqual(expect.arrayContaining([inside, outside, insideTask.id, outsideTask.id, moved.id, relation.id]));
    expect(await auditEntityIds(owner, owner.session)).toEqual(expect.arrayContaining([inside, outside, outsideTask.id, moved.id]));
  });

  it('redacts sensitive task bodies and refuses sensitive comments without sensitive:read', async () => {
    const owner = required(alice, 'alice');
    const project = await projectId(owner, 'SNS');
    const task = await addTask(owner, { title: 'Invoice', description: 'IBAN body', projectId: project, externalRefs: [{ source: 'erp', id: 'inv-1' }] });
    expect((await call(owner, `/api/v1/tasks/${task.ref}/comments`, { method: 'POST', body: { body: 'sensitive comment' } })).status).toBe(200);
    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', project)]);
    const blind = await mint(owner, { name: 'Blind', scopes: ['tasks:read', 'comments:read'], projectAccess: { mode: 'all_including_future' } });
    const cleared = await mint(owner, { name: 'Cleared', scopes: ['tasks:read', 'comments:read', 'sensitive:read'], projectAccess: { mode: 'all_including_future' } });

    const redacted = await call(owner, `/api/v1/tasks/${task.ref}`, { bearer: blind.secret });
    expect(redacted.status).toBe(200);
    expect(await taskOf(redacted)).toMatchObject({ description: '[sensitive]', externalRefs: [] });
    const listed = await (await call(owner, `/api/v1/tasks?projectId=${project}`, { bearer: blind.secret })).text();
    expect(listed).toContain(task.id);
    expect(listed).not.toContain('IBAN body');
    expect(listed).not.toContain('inv-1');
    const comments = await call(owner, `/api/v1/tasks/${task.ref}/comments`, { bearer: blind.secret });
    expect(comments.status).toBe(403);
    expect(await comments.text()).not.toContain('sensitive comment');

    expect(await taskOf(await call(owner, `/api/v1/tasks/${task.ref}`, { bearer: cleared.secret }))).toMatchObject({ description: 'IBAN body' });
    expect(await (await call(owner, `/api/v1/tasks/${task.ref}/comments`, { bearer: cleared.secret })).text()).toContain('sensitive comment');
    expect(await taskOf(await call(owner, `/api/v1/tasks/${task.ref}`))).toMatchObject({ description: 'IBAN body' });
  });

  it('redacts sensitive previews and audit changes and refuses sensitive comment writes without sensitive:read', async () => {
    const owner = required(alice, 'alice');
    const project = await projectId(owner, 'SPV');
    const task = await addTask(owner, { title: 'Payroll', description: 'Salary body', blocked: true, blockedReason: 'Bank reason', projectId: project, externalRefs: [{ source: 'erp', id: 'pay-1' }] });
    const commented = await call(owner, `/api/v1/tasks/${task.ref}/comments`, { method: 'POST', body: { body: 'payroll comment' } });
    expect(commented.status).toBe(200);
    const comment = z.object({ data: z.object({ comment: z.object({ id: z.string() }).loose() }) }).parse(await commented.json()).data.comment;
    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', project)]);
    const blind = await mint(owner, { name: 'Blind writer', projectAccess: { mode: 'all_including_future' },
      scopes: ['tasks:read', 'tasks:update', 'audit:read', 'comments:read', 'comments:create', 'comments:update', 'comments:delete'] });
    const cleared = await mint(owner, { name: 'Cleared writer', scopes: ['tasks:read', 'tasks:update', 'audit:read', 'sensitive:read'], projectAccess: { mode: 'all_including_future' } });
    const edit = { description: 'New salary', blockedReason: 'New reason', externalRefs: [{ source: 'erp', id: 'pay-2' }] };
    const secrets = ['Salary body', 'Bank reason', 'pay-1', 'New salary', 'New reason', 'pay-2'];
    const patchPreview = (bearer: string) => call(owner, `/api/v1/tasks/${task.ref}?dryRun=true`, { method: 'PATCH', bearer, body: edit });
    const bulkPreview = (bearer: string) => call(owner, '/api/v1/tasks/bulk?dryRun=true', { method: 'POST', bearer, body: { ops: [{ clientItemId: 'edit', op: 'update', id: task.ref, input: edit }] } });

    for (const preview of [patchPreview, bulkPreview]) {
      const hidden = await preview(blind.secret);
      expect(hidden.status).toBe(200);
      const text = await hidden.text();
      expect(text).toContain('[sensitive]');
      for (const secret of secrets) expect(text).not.toContain(secret);
      for (const bearer of [cleared.secret, owner.session]) {
        const seen = await (await preview(bearer)).text();
        for (const secret of secrets) expect(seen).toContain(secret);
      }
    }

    expect((await call(owner, `/api/v1/tasks/${task.ref}`, { method: 'PATCH', body: edit })).status).toBe(200);
    const blindAudit = await auditEvents(owner, blind.secret);
    expect(blindAudit.filter((event) => event.entityId === task.id)).toEqual([]);
    for (const secret of [...secrets, 'payroll comment']) expect(JSON.stringify(blindAudit)).not.toContain(secret);
    for (const bearer of [cleared.secret, owner.session]) {
      const seen = (await auditEvents(owner, bearer)).filter((event) => event.entityId === task.id).map((event) => event.changes).join();
      for (const secret of secrets) expect(seen).toContain(secret);
    }
    const stored = await pool.query('SELECT changes::text AS changes FROM audit_events WHERE entity_id = $1', [task.id]);
    const raw = stored.rows.map((row: unknown) => z.object({ changes: z.string() }).parse(row).changes).join();
    for (const secret of secrets) expect(raw).toContain(secret);

    const writes: [string, string, Record<string, unknown>][] = [
      ['POST', `/api/v1/tasks/${task.ref}/comments`, { body: 'probe comment' }],
      ['PATCH', `/api/v1/comments/${comment.id}`, { body: 'probe edit' }],
      ['DELETE', `/api/v1/comments/${comment.id}`, {}],
    ];
    for (const query of ['', '?dryRun=true']) {
      for (const [method, path, body] of writes) {
        const refused = await call(owner, `${path}${query}`, { method, bearer: blind.secret, body });
        expect(refused.status).toBe(403);
        expect(await refused.text()).not.toContain('payroll comment');
      }
    }
    const kept = await (await call(owner, `/api/v1/tasks/${task.ref}/comments`)).text();
    expect(kept).toContain('payroll comment');
    expect(kept).not.toContain('probe');

    expect((await call(owner, `/api/v1/tasks/${task.ref}`, { method: 'PATCH', body: { projectId: await projectId(owner, 'SPN') } })).status).toBe(200);
    const blindTask = (await auditEvents(owner, blind.secret)).filter((event) => event.entityId === task.id).map((event) => event.changes).join();
    expect(blindTask).toContain('[sensitive]');
    expect(blindTask).toContain('Payroll');
    for (const secret of secrets) expect(blindTask).not.toContain(secret);
  });

  it('refuses to move a sensitive task and its subtasks to a normal project without sensitive:read, keeping both in place', async () => {
    const owner = required(alice, 'alice');
    const vault = await projectId(owner, 'DCV');
    const open = await projectId(owner, 'DCO');
    const parent = await addTask(owner, { title: 'Vault parent', description: 'Vault body', blocked: true, blockedReason: 'Vault reason', projectId: vault, externalRefs: [{ source: 'erp', id: 'vault-1' }] });
    const child = await addTask(owner, { title: 'Vault child', description: 'Child body', projectId: vault, parentId: parent.id });
    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', vault)]);
    const blind = await mint(owner, { name: 'Blind mover', scopes: ['tasks:read', 'tasks:update'], projectAccess: { mode: 'all_including_future' } });
    const cleared = await mint(owner, { name: 'Cleared mover', scopes: ['tasks:read', 'tasks:update', 'sensitive:read'], projectAccess: { mode: 'all_including_future' } });
    const secrets = ['Vault body', 'Vault reason', 'vault-1', 'Child body'];
    const rows = async () => (await pool.query('SELECT id, project_id, ref, version, description FROM tasks WHERE id = ANY($1) ORDER BY title',
      [[parent.id, child.id].map((id) => decodePublicId('tsk', id))])).rows;
    type Move = [string, string, unknown];
    const patchTo = (target: string, query: string): Move => ['PATCH', `/api/v1/tasks/${parent.id}${query}`, { projectId: target }];
    const bulkTo = (target: string, query: string): Move => ['POST', `/api/v1/tasks/bulk${query}`, { ops: [{ clientItemId: 'move', op: 'update', id: parent.id, input: { projectId: target } }] }];
    const moves = (target: string, query: string) => [patchTo(target, query), bulkTo(target, query)];
    const before = await rows();
    for (const query of ['', '?dryRun=true']) {
      for (const [method, path, body] of moves(open, query)) {
        const refused = await call(owner, path, { method, bearer: blind.secret, body });
        expect(refused.status).toBe(403);
        const text = await refused.text();
        expect(text).toContain('insufficient_scope');
        expect(text).toContain('sensitive:read');
        for (const secret of secrets) expect(text).not.toContain(secret);
      }
    }
    expect(await rows()).toEqual(before);
    expect(await taskOf(await call(owner, `/api/v1/tasks/${parent.id}`, { bearer: blind.secret }))).toMatchObject({ description: '[sensitive]', externalRefs: [] });

    for (const bearer of [cleared.secret, owner.session]) {
      for (const [method, path, body] of moves(open, '?dryRun=true')) {
        const preview = await call(owner, path, { method, bearer, body });
        expect(preview.status).toBe(200);
        expect(await preview.text()).toContain('Vault body');
      }
    }
    expect(await rows()).toEqual(before);
    const applied: [string, Move][] = [[cleared.secret, patchTo(open, '')], [blind.secret, patchTo(vault, '')], [owner.session, bulkTo(open, '')]];
    for (const [bearer, [method, path, body]] of applied) {
      expect((await call(owner, path, { method, bearer, body })).status).toBe(200);
    }
    const moved = await rows();
    expect(moved.map((row: unknown) => z.object({ project_id: z.string(), description: z.string() }).parse(row)))
      .toEqual([{ project_id: decodePublicId('prj', open), description: 'Child body' }, { project_id: decodePublicId('prj', open), description: 'Vault body' }]);
  });

  it('re-checks an idempotent replay against the current token projects and sensitivity without writing again', async () => {
    const owner = required(alice, 'alice');
    const inside = await projectId(owner, 'RIN');
    const away = await projectId(owner, 'ROU');
    const capture = await mint(owner, { name: 'Replay capture', scopes: ['tasks:create', 'tasks:read'], projectAccess: { mode: 'listed', projectIds: [inside] } });
    const bulker = await mint(owner, { name: 'Replay bulk', scopes: ['tasks:create', 'tasks:read', 'tasks:update'], projectAccess: { mode: 'all_including_future' } });
    const keyed = (bearer: string, key: string, path: string, body: unknown) => required(app, 'app').request(`${APP}${path}`, {
      method: 'POST', body: JSON.stringify(body),
      headers: { authorization: `Bearer ${bearer}`, 'x-tenant': owner.slug, origin: APP, 'content-type': 'application/json', 'Idempotency-Key': key },
    });
    const single = { title: 'Replayed single', description: 'replay body', projectId: inside, externalRefs: [{ source: 'erp', id: 'rep-1' }] };
    const singleKey = randomUUID();
    const first = await keyed(capture.secret, singleKey, '/api/v1/tasks', single);
    expect(first.status).toBe(200);
    const created = await taskOf(first);
    const bulk = { ops: [{ clientItemId: 'a', op: 'create', input: { title: 'Replayed bulk', description: 'bulk body', projectId: inside } }] };
    const bulkKey = randomUUID();
    expect((await keyed(bulker.secret, bulkKey, '/api/v1/tasks/bulk', bulk)).status).toBe(200);
    expect(await (await keyed(bulker.secret, bulkKey, '/api/v1/tasks/bulk', bulk)).text()).toContain('bulk body');

    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', inside)]);
    const redacted = await keyed(capture.secret, singleKey, '/api/v1/tasks', single);
    expect(redacted.status).toBe(200);
    expect(redacted.headers.get('Idempotent-Replayed')).toBe('true');
    expect(await taskOf(redacted)).toMatchObject({ id: created.id, title: 'Replayed single', description: '[sensitive]', externalRefs: [] });
    const bulkRedacted = await keyed(bulker.secret, bulkKey, '/api/v1/tasks/bulk', bulk);
    expect(bulkRedacted.status).toBe(200);
    expect(bulkRedacted.headers.get('Idempotent-Replayed')).toBe('true');
    const bulkText = await bulkRedacted.text();
    expect(bulkText).toContain('Replayed bulk');
    expect(bulkText).toContain('[sensitive]');
    expect(bulkText).not.toContain('bulk body');

    expect((await call(owner, `/api/v1/tasks/${created.id}`, { method: 'PATCH', body: { projectId: away } })).status).toBe(200);
    const gone = await keyed(capture.secret, singleKey, '/api/v1/tasks', single);
    expect(gone.status).toBe(404);
    expect(gone.headers.get('Idempotent-Replayed')).toBeNull();
    expect(await gone.text()).not.toContain('replay body');
    const count = await pool.query('SELECT count(*)::int AS n FROM tasks WHERE title = ANY($1)', [['Replayed single', 'Replayed bulk']]);
    expect(count.rows).toEqual([{ n: 2 }]);
  });

  it('refuses a stored replay the token can no longer read, for a blind capture and a comment edit after its task moved, without writing again', async () => {
    const owner = required(alice, 'alice');
    const home = await projectId(owner, 'BRH');
    const away = await projectId(owner, 'BRA');
    const capture = await mint(owner, { name: 'Blind replay', scopes: ['tasks:create'], projectAccess: { mode: 'all_including_future' } });
    const editor = await mint(owner, { name: 'Listed editor', scopes: ['tasks:read', 'comments:update'], projectAccess: { mode: 'listed', projectIds: [home] } });
    const keyed = (method: string, bearer: string, key: string, path: string, body: unknown) => required(app, 'app').request(`${APP}${path}`, {
      method, body: JSON.stringify(body),
      headers: { authorization: `Bearer ${bearer}`, 'x-tenant': owner.slug, origin: APP, 'content-type': 'application/json', 'Idempotency-Key': key },
    });
    const captured = { title: 'Blind replay', description: 'blind body', projectId: home };
    const captureKey = randomUUID();
    expect((await keyed('POST', capture.secret, captureKey, '/api/v1/tasks', captured)).status).toBe(200);
    const again = await keyed('POST', capture.secret, captureKey, '/api/v1/tasks', captured);
    expect(again.status).toBe(409);
    expect(again.headers.get('Idempotent-Replayed')).toBeNull();
    const refused = await again.text();
    expect(refused).toContain('already_applied');
    expect(refused).not.toContain('blind body');

    const task = await addTask(owner, { title: 'Commented', projectId: home });
    const commented = await call(owner, `/api/v1/tasks/${task.ref}/comments`, { method: 'POST', body: { body: 'first note' } });
    const comment = z.object({ data: z.object({ comment: z.object({ id: z.string() }).loose() }) }).parse(await commented.json()).data.comment;
    const editKey = randomUUID();
    const edit = { body: 'edited note' };
    expect((await keyed('PATCH', editor.secret, editKey, `/api/v1/comments/${comment.id}`, edit)).status).toBe(200);
    expect((await keyed('PATCH', editor.secret, editKey, `/api/v1/comments/${comment.id}`, edit)).headers.get('Idempotent-Replayed')).toBe('true');
    expect((await call(owner, `/api/v1/tasks/${task.id}`, { method: 'PATCH', body: { projectId: away } })).status).toBe(200);
    const gone = await keyed('PATCH', editor.secret, editKey, `/api/v1/comments/${comment.id}`, edit);
    expect(gone.status).toBe(404);
    expect(await gone.text()).not.toContain('edited note');
    const count = await pool.query('SELECT count(*)::int AS n FROM tasks WHERE title = $1', ['Blind replay']);
    expect(count.rows).toEqual([{ n: 1 }]);
  });

  it('answers not found for a trashed external reference outside the token projects', async () => {
    const owner = required(alice, 'alice');
    const inside = await projectId(owner, 'TIN');
    const outside = await projectId(owner, 'TOU');
    const gone = await addTask(owner, { title: 'Trashed owner', projectId: outside, externalRefs: [{ source: 'erp', id: 'gone-1' }] });
    expect((await call(owner, `/api/v1/tasks/${gone.id}`, { method: 'DELETE', body: {} })).status).toBe(200);
    const capture = await mint(owner, { name: 'Trash probe', scopes: ['tasks:create', 'tasks:read'], projectAccess: { mode: 'listed', projectIds: [inside] } });
    const probe = { title: 'Probe', projectId: inside, externalRefs: [{ source: 'erp', id: 'gone-1' }] };
    for (const query of ['', '?dryRun=true']) {
      const refused = await call(owner, `/api/v1/tasks${query}`, { method: 'POST', bearer: capture.secret, body: probe });
      expect(refused.status).toBe(404);
      expect(await refused.text()).not.toMatch(/external_ref_trashed|trash/u);
    }
    const ownerProbe = await call(owner, '/api/v1/tasks', { method: 'POST', body: probe });
    expect(ownerProbe.status).toBe(409);
    expect(await problemOf(ownerProbe)).toMatchObject({ code: 'conflict', details: { reason: 'external_ref_trashed' } });
    expect((await pool.query("SELECT count(*)::int AS n FROM tasks WHERE title = 'Probe' AND project_id = $1", [decodePublicId('prj', inside)])).rows).toEqual([{ n: 0 }]);
  });
});
