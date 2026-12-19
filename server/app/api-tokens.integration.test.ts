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
    const auditor = await mint(owner, { name: 'Auditor', scopes: ['audit:read'], projectAccess: { mode: 'listed', projectIds: [inside] } });
    const events = await auditEvents(owner, auditor.secret);
    const visible = events.map((event) => event.entityId);
    expect(visible).toContain(inside);
    expect(visible).toContain(insideTask.id);
    expect(visible).not.toContain(outside);
    expect(visible).not.toContain(outsideTask.id);
    expect(visible).not.toContain(relation.id);
    expect(events.filter((event) => event.changes.includes(outside))).toEqual([]);
    expect(events.filter((event) => event.changes.includes('Renamed outside'))).toEqual([]);
    expect(events.filter((event) => event.entityId === moved.id).map((event) => event.action)).toEqual(['task.create']);
    expect(events.filter((event) => event.entityId === arrived.id).map((event) => event.changes)).toEqual([expect.stringContaining('Settled inside')]);
    const wide = await mint(owner, { name: 'Wide auditor', scopes: ['audit:read'], projectAccess: { mode: 'all_including_future' } });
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
});
