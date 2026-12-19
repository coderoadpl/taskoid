import { randomUUID } from 'node:crypto';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { apiTokenIssuedSchema, envelopeSchema, projectWireSchema } from '@taskoid/contract';
import { API_TOKEN_SCOPES, decodePublicId } from '@taskoid/domain';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import * as schema from '#adapters/db/schema.js';
import { buildApp } from './app.js';
import { createDeps, LIVE_STREAM_DEFAULTS } from './composition.js';
import { parseEnv } from './env.js';

const database = `taskoid_project_access_itest_${randomUUID().replaceAll('-', '')}`;
const base = new URL(process.env.DATABASE_URL ?? 'postgresql://taskoid:taskoid@127.0.0.1:46354/taskoid');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.searchParams.has('host')) {
  throw new Error('Project access integration requires a localhost database');
}
const admin = new pg.Client({ connectionString: base.href });
base.pathname = `/${database}`;
const pool = new pg.Pool({ connectionString: base.href });
const db = drizzle(pool, { schema });
const APP = 'http://localhost:46317';

type App = ReturnType<typeof buildApp>;
interface Account { session: string; slug: string }
interface TaskRef { id: string; ref: string }
interface World { owner: Account; inside: string; outside: string; token: string }

let app: App | undefined;
let world: World | undefined;
let databaseCreated = false;
let closing = false;
pool.on('error', (error: unknown) => {
  if (!closing || !(typeof error === 'object' && error !== null && 'code' in error && error.code === '57P01')) throw error;
});

const required = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new Error(`${what} is not ready`);
  return value;
};

const call = (account: Account, path: string, init: { method?: string; body?: unknown; bearer?: string; signal?: AbortSignal; headers?: Record<string, string> } = {}) =>
  required(app, 'app').request(`${APP}${path}`, {
    method: init.method ?? 'GET',
    headers: {
      authorization: `Bearer ${init.bearer ?? account.session}`, 'x-tenant': account.slug, origin: APP,
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  });

const dataOf = async <T extends z.ZodType>(response: Response, shape: T): Promise<z.output<T>> => {
  const text = await response.text();
  if (response.status !== 200) throw new Error(`Expected 200, got ${response.status}: ${text}`);
  return shape.parse(z.object({ data: z.unknown() }).parse(JSON.parse(text)).data);
};

const as = (path: string, init: { method?: string; body?: unknown } = {}) => {
  const w = required(world, 'world');
  return call(w.owner, path, { ...init, bearer: w.token });
};
const asOwner = (path: string, init: { method?: string; body?: unknown } = {}) => call(required(world, 'world').owner, path, init);

const taskShape = z.object({ task: z.object({ id: z.string(), ref: z.string() }) });
const addTask = async (title: string, projectId: string, by = asOwner): Promise<TaskRef> =>
  (await dataOf(await by('/api/v1/tasks', { method: 'POST', body: { title, projectId } }), taskShape)).task;

const project = async (account: Account, key: string, parentId: string | null = null) => {
  const parsed = envelopeSchema(projectWireSchema).parse(await (await call(account, '/api/v1/projects', { method: 'POST', body: { key, name: key, parentId } })).json());
  if (!parsed.ok) throw new Error(`Project ${key} was not created`);
  return parsed.data.id;
};

const rowOf = async (sql: string, values: unknown[]) => z.record(z.string(), z.unknown()).parse((await pool.query(sql, values)).rows[0]);

const mintListed = async (name: string, scopes: readonly string[], projectIds: string[]) => {
  const issued = envelopeSchema(apiTokenIssuedSchema).parse(await (await asOwner('/api/v1/tokens', { method: 'POST', body: { name, scopes, projectAccess: { mode: 'listed', projectIds } } })).json());
  if (!issued.ok) throw new Error(`Token ${name} was not issued`);
  return issued.data.secret;
};

const auditEventsOf = async (entityId: string, bearer?: string) => {
  const page = z.object({ data: z.object({ items: z.array(z.object({ entityId: z.string(), changes: z.array(z.object({ field: z.string(), before: z.unknown(), after: z.unknown() })) })), nextCursor: z.string().nullable() }) });
  const texts: string[] = [];
  const events: z.output<typeof page>['data']['items'] = [];
  let cursor: string | null = null;
  do {
    const response = await call(required(world, 'world').owner, `/api/v1/audit?limit=100${cursor === null ? '' : `&cursor=${cursor}`}`, bearer === undefined ? {} : { bearer });
    expect(response.status).toBe(200);
    const text = await response.text();
    texts.push(text);
    const parsed = page.parse(JSON.parse(text)).data;
    events.push(...parsed.items.filter((event) => event.entityId === entityId));
    cursor = parsed.nextCursor;
  } while (cursor !== null);
  return { text: texts.join(), events };
};

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${database}`);
  databaseCreated = true;
  await migrate(db, { migrationsFolder: 'server/drizzle' });
  const parsed = parseEnv({
    DATABASE_URL: base.href, DB_DRIVER: 'node-postgres', APP_BASE_URL: APP, APP_BASE_DOMAIN: 'localhost', AUTH_RATE_LIMIT: 'off',
    BETTER_AUTH_SECRET: 'project-access-integration-secret-at-least-32-chars',
    TOKEN_PEPPERS: '1:integration-pepper-one-at-least-32-chars', TOKEN_MAX_DAYS: '120',
  });
  if (!parsed.success) throw parsed.error;
  const deps = createDeps({ ...parsed.data, APP_BASE_URL: APP }, { db, email: { sendMail: async () => {} } });
  app = buildApp({ ...deps, liveStream: { ...LIVE_STREAM_DEFAULTS, pollMs: 50, recheckMs: 50 } });
  const signedUp = await app.request(emailAuthRequest(APP, 'signUp', { email: `${randomUUID()}@example.test`, name: 'Owner', password: 'project-access-test-password' }));
  const user = z.object({ token: z.string(), user: z.object({ id: z.string() }) }).parse(await signedUp.json());
  const slug = z.object({ slug: z.string() }).parse((await pool.query('SELECT slug FROM tenants WHERE id = $1', [`personal-${user.user.id}`])).rows[0]).slug;
  const owner = { session: user.token, slug };
  const inside = await project(owner, 'INS');
  const outside = await project(owner, 'OUT');
  const minted = await call(owner, '/api/v1/tokens', { method: 'POST', body: { name: 'Listed', scopes: [...API_TOKEN_SCOPES], projectAccess: { mode: 'listed', projectIds: [inside] } } });
  const issued = envelopeSchema(apiTokenIssuedSchema).parse(await minted.json());
  if (!issued.ok) throw new Error('The token was not issued');
  world = { owner, inside, outside, token: issued.data.secret };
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

describe('a listed-project API token over PostgreSQL', () => {
  it('lists, reads and changes tasks only inside its projects', async () => {
    const { inside, outside } = required(world, 'world');
    const mine = await addTask('Mine', inside, as);
    const theirs = await addTask('Theirs', outside);
    expect((await as('/api/v1/tasks', { method: 'POST', body: { title: 'Smuggled', projectId: outside } })).status).toBe(404);
    for (const path of ['/api/v1/tasks', `/api/v1/tasks?projectId=${outside}`, '/api/v1/tasks?open=true']) {
      const text = await (await as(path)).text();
      expect(text, path).not.toContain(theirs.id);
      expect(text, path).not.toContain(theirs.ref);
    }
    expect(await (await as('/api/v1/tasks')).text()).toContain(mine.id);
    expect((await as(`/api/v1/tasks/${theirs.ref}`)).status).toBe(404);
    const before = await rowOf('SELECT title, status_id, project_id, version, deleted_at FROM tasks WHERE ref = $1', [theirs.ref]);
    expect((await as(`/api/v1/tasks/${theirs.ref}`, { method: 'PATCH', body: { title: 'Hijacked' } })).status).toBe(404);
    for (const verb of ['complete', 'cancel', 'reopen', 'restore']) {
      expect((await as(`/api/v1/tasks/${theirs.ref}/${verb}`, { method: 'POST', body: {} })).status, verb).toBe(404);
    }
    expect((await as(`/api/v1/tasks/${theirs.ref}`, { method: 'DELETE' })).status).toBe(404);
    expect((await as(`/api/v1/tasks/${mine.ref}`, { method: 'PATCH', body: { projectId: outside } })).status).toBe(404);
    expect(await rowOf('SELECT title, status_id, project_id, version, deleted_at FROM tasks WHERE ref = $1', [theirs.ref])).toEqual(before);
    expect((await as(`/api/v1/tasks/${mine.ref}`, { method: 'PATCH', body: { title: 'Renamed' } })).status).toBe(200);
    for (const verb of ['complete', 'reopen', 'cancel']) {
      expect((await as(`/api/v1/tasks/${mine.ref}/${verb}`, { method: 'POST', body: {} })).status, verb).toBe(200);
    }
    expect((await as(`/api/v1/tasks/${mine.ref}`, { method: 'DELETE' })).status).toBe(200);
    expect((await as(`/api/v1/tasks/${mine.ref}/restore`, { method: 'POST', body: {} })).status).toBe(200);
    expect((await asOwner(`/api/v1/tasks/${theirs.ref}`, { method: 'DELETE' })).status).toBe(200);
    expect((await as(`/api/v1/tasks/${theirs.ref}/restore`, { method: 'POST', body: {} })).status).toBe(404);
    expect((await asOwner(`/api/v1/tasks/${theirs.ref}/restore`, { method: 'POST', body: {} })).status).toBe(200);
  });

  it('rejects a bulk that reaches an unlisted task and writes nothing', async () => {
    const { inside, outside } = required(world, 'world');
    const mine = await addTask('Bulk mine', inside, as);
    const theirs = await addTask('Bulk theirs', outside);
    const rejected = await as('/api/v1/tasks/bulk', { method: 'POST', body: { ops: [
      { clientItemId: 'mine', op: 'update', id: mine.id, input: { title: 'Bulk renamed' } },
      { clientItemId: 'theirs', op: 'complete', id: theirs.id },
    ] } });
    expect(rejected.status).toBe(404);
    expect(await rejected.text()).not.toContain('Bulk theirs');
    expect(await rowOf('SELECT title FROM tasks WHERE ref = $1', [mine.ref])).toEqual({ title: 'Bulk mine' });
    expect(await rowOf('SELECT status_category FROM tasks WHERE ref = $1', [theirs.ref])).toEqual({ status_category: 'unstarted' });
    expect((await as('/api/v1/tasks/bulk', { method: 'POST', body: { ops: [
      { clientItemId: 'mine', op: 'update', id: mine.id, input: { title: 'Bulk renamed' } },
    ] } })).status).toBe(200);
  });

  it('answers not found for an unlisted external ref in a bulk create before planning or disclosing it', async () => {
    const { inside, outside } = required(world, 'world');
    const hidden = await dataOf(await asOwner('/api/v1/tasks', { method: 'POST', body: { title: 'Bulk hidden', description: 'hidden body', projectId: outside, externalRefs: [{ source: 'gh', id: 'bulk-outside' }] } }), taskShape);
    await dataOf(await as('/api/v1/tasks', { method: 'POST', body: { title: 'Bulk local', projectId: inside, externalRefs: [{ source: 'gh', id: 'bulk-inside' }] } }), taskShape);
    const probes = [[{ source: 'gh', id: 'bulk-outside' }], [{ source: 'gh', id: 'bulk-inside' }, { source: 'gh', id: 'bulk-outside' }]];
    for (const externalRefs of probes) {
      for (const query of ['', '?dryRun=true']) {
        for (const mode of ['atomic', 'partial'] as const) {
          const response = await as(`/api/v1/tasks/bulk${query}`, { method: 'POST', body: { mode, ops: [{ clientItemId: 'probe', op: 'create', input: { title: 'Bulk probe', projectId: inside, externalRefs } }] } });
          const text = await response.text();
          if (mode === 'atomic') expect(response.status).toBe(404);
          expect(text).toContain('not_found');
          for (const leak of [hidden.task.id, hidden.task.ref, 'hidden body', 'Bulk hidden']) expect(text).not.toContain(leak);
        }
      }
    }
    expect((await pool.query("SELECT count(*)::int AS n FROM tasks WHERE title = 'Bulk probe'")).rows).toEqual([{ n: 0 }]);
  });

  it('answers 404, never 409, for an unlisted external ref on PATCH, dry run and bulk update and writes nothing', async () => {
    const { inside, outside } = required(world, 'world');
    const hiddenOwner = await dataOf(await asOwner('/api/v1/tasks', { method: 'POST', body: { title: 'Ref hidden', description: 'ref hidden body', projectId: outside, externalRefs: [{ source: 'gh', id: 'update-outside' }] } }), taskShape);
    await dataOf(await as('/api/v1/tasks', { method: 'POST', body: { title: 'Ref local', projectId: inside, externalRefs: [{ source: 'gh', id: 'update-inside' }] } }), taskShape);
    const mine = await addTask('Ref mine', inside, as);
    const hidden = { source: 'gh', id: 'update-outside' };
    const visible = { source: 'gh', id: 'update-inside' };
    const state = async () => ({
      task: await rowOf('SELECT to_jsonb(t) AS row FROM tasks t WHERE ref = $1', [mine.ref]),
      refs: (await pool.query('SELECT task_id, source, external_id FROM task_external_refs ORDER BY source, external_id')).rows,
      audit: await rowOf('SELECT count(*)::int AS n FROM audit_events', []),
    });
    const before = await state();
    const leaks = [hiddenOwner.task.id, hiddenOwner.task.ref,'Ref hidden', 'ref hidden body', 'External reference belongs to another task'];
    for (const externalRefs of [[hidden], [visible, hidden], [hidden, visible]]) {
      for (const query of ['', '?dryRun=true']) {
        const patched = await as(`/api/v1/tasks/${mine.ref}${query}`, { method: 'PATCH', body: { externalRefs } });
        expect(patched.status).toBe(404);
        const patchText = await patched.text();
        for (const leak of leaks) expect(patchText).not.toContain(leak);
        for (const mode of ['atomic', 'partial'] as const) {
          const response = await as(`/api/v1/tasks/bulk${query}`, { method: 'POST', body: { mode, ops: [{ clientItemId: 'probe', op: 'update', id: mine.id, input: { externalRefs } }] } });
          const text = await response.text();
          expect(response.status).not.toBe(409);
          if (mode === 'atomic') expect(response.status).toBe(404);
          expect(text).toContain('not_found');
          for (const leak of leaks) expect(text).not.toContain(leak);
        }
      }
    }
    expect(await state()).toEqual(before);
    expect((await as(`/api/v1/tasks/${mine.ref}`, { method: 'PATCH', body: { externalRefs: [visible] } })).status).toBe(409);
    expect((await asOwner(`/api/v1/tasks/${mine.ref}`, { method: 'PATCH', body: { externalRefs: [hidden] } })).status).toBe(409);
    expect(await state()).toEqual(before);
  });

  it('re-checks both endpoints when a stored relation write is replayed after one leaves its projects', async () => {
    const { owner, inside, outside } = required(world, 'world');
    const second = await project(owner, 'SEC');
    const bearer = await mintListed('Listed pair', API_TOKEN_SCOPES, [inside, second]);
    for (const moved of ['from', 'to'] as const) {
      const from = await addTask(`Replay ${moved} source`, inside);
      const to = await addTask(`Replay ${moved} target`, second);
      const relate = () => call(owner, `/api/v1/tasks/${from.id}/relations`, { method: 'POST', bearer, body: { kind: 'blocks', taskId: to.id }, headers: { 'Idempotency-Key': `relation-replay-${moved}` } });
      expect((await relate()).status).toBe(200);
      expect((await relate()).status).toBe(200);
      const leaving = moved === 'from' ? from : to;
      expect((await asOwner(`/api/v1/tasks/${leaving.ref}`, { method: 'PATCH', body: { projectId: outside } })).status).toBe(200);
      const relations = async () => (await pool.query('SELECT id, from_task_id, to_task_id, kind FROM task_relations ORDER BY id')).rows;
      const before = await relations();
      const replayed = await relate();
      expect(replayed.status).toBe(404);
      const text = await replayed.text();
      for (const leak of [to.id, leaving.ref, `Replay ${moved}`, 'rel_']) expect(text).not.toContain(leak);
      expect(await relations()).toEqual(before);
    }
  });

  it('keeps a comment body written in a sensitive project out of the audit once its task moves to a listed normal project', async () => {
    const { owner, inside } = required(world, 'world');
    const vault = await project(owner, 'CVT');
    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', vault)]);
    const task = await addTask('Comment vault task', vault);
    const created = await dataOf(await asOwner(`/api/v1/tasks/${task.id}/comments`, { method: 'POST', body: { body: 'Comment vault secret' } }), z.object({ comment: z.object({ id: z.string() }) }));
    const commentId = created.comment.id;
    expect((await asOwner(`/api/v1/comments/${commentId}`, { method: 'PATCH', body: { body: 'Generic note' } })).status).toBe(200);
    expect((await asOwner(`/api/v1/tasks/${task.ref}`, { method: 'PATCH', body: { projectId: inside } })).status).toBe(200);
    const blind = await auditEventsOf(commentId, await mintListed('Comment auditor', ['tasks:read', 'comments:read', 'audit:read'], [inside]));
    expect(blind.events.length).toBeGreaterThanOrEqual(2);
    expect(blind.text).not.toContain('Comment vault secret');
    const bodies = blind.events.flatMap((event) => event.changes).filter((c) => c.field === 'body');
    expect(bodies.length).toBeGreaterThanOrEqual(2);
    expect(new Set(bodies.flatMap((change) => [change.before, change.after]).filter((value) => value !== null))).toEqual(new Set(['[sensitive]']));
    const cleared = await auditEventsOf(commentId, await mintListed('Comment cleared auditor', ['tasks:read', 'comments:read', 'audit:read', 'sensitive:read'], [inside]));
    expect(JSON.stringify(cleared.events)).toContain('Comment vault secret');
    expect(JSON.stringify(cleared.events)).toContain('Generic note');
    expect(JSON.stringify((await auditEventsOf(commentId)).events)).toContain('Comment vault secret');
  });

  it('enforces every bulk operation scope and sensitive:read for a listed token and rejects the whole bulk', async () => {
    const { owner, inside, outside } = required(world, 'world');
    const vault = await project(owner, 'VLT');
    const statusShape = z.object({ items: z.array(z.object({ id: z.string(), category: z.string() })) });
    const statuses = (await dataOf(await asOwner(`/api/v1/statuses?projectId=${inside}`), statusShape)).items;
    const done = required(statuses.find((s) => s.category === 'completed'), 'completed status').id;
    const open = required(statuses.find((s) => s.category === 'unstarted'), 'unstarted status').id;
    const mine = await addTask('Scoped mine', inside);
    const finished = await addTask('Scoped finished', inside);
    expect((await asOwner(`/api/v1/tasks/${finished.ref}`, { method: 'PATCH', body: { statusId: done } })).status).toBe(200);
    const theirs = await addTask('Scoped theirs', outside);
    const secret = await dataOf(await asOwner('/api/v1/tasks', { method: 'POST', body: { title: 'Vault task', description: 'Vault body', projectId: vault, externalRefs: [{ source: 'erp', id: 'vault-ref' }] } }), taskShape);
    await pool.query("UPDATE projects SET sensitivity = 'sensitive' WHERE id = $1", [decodePublicId('prj', vault)]);
    const mint = async (name: string, scopes: string[]) => {
      const issued = envelopeSchema(apiTokenIssuedSchema).parse(await (await asOwner('/api/v1/tokens', { method: 'POST', body: { name, scopes, projectAccess: { mode: 'listed', projectIds: [inside, vault] } } })).json());
      if (!issued.ok) throw new Error(`Token ${name} was not issued`);
      return issued.data.secret;
    };
    const updater = await mint('Listed updater', ['tasks:read', 'tasks:update']);
    const auditor = await mint('Listed auditor', ['tasks:read', 'audit:read']);
    const bulk = (bearer: string, query: string, mode: 'atomic' | 'partial', ops: unknown[]) =>
      call(owner, `/api/v1/tasks/bulk${query}`, { method: 'POST', bearer, body: { mode, ops } });
    const rows = async () => (await pool.query('SELECT ref, title, status_category, project_id, version, description FROM tasks WHERE ref = ANY($1) ORDER BY ref',
      [[mine.ref, finished.ref, theirs.ref, secret.task.ref]])).rows;
    const before = await rows();
    const cases: [unknown[], string][] = [
      [[{ clientItemId: 'rename', op: 'update', id: mine.id, input: { title: 'Scoped renamed' } }, { clientItemId: 'finish', op: 'update', id: mine.id, input: { statusId: done } }], 'tasks:complete'],
      [[{ clientItemId: 'rename', op: 'update', id: mine.id, input: { title: 'Scoped renamed' } }, { clientItemId: 'reopen', op: 'update', id: finished.id, input: { statusId: open } }], 'tasks:complete'],
      [[{ clientItemId: 'rename', op: 'update', id: mine.id, input: { title: 'Scoped renamed' } }, { clientItemId: 'reopen', op: 'reopen', id: finished.id }], 'tasks:complete'],
      [[{ clientItemId: 'rename', op: 'update', id: mine.id, input: { title: 'Scoped renamed' } }, { clientItemId: 'theirs', op: 'complete', id: theirs.id }], 'tasks:complete'],
      [[{ clientItemId: 'rename', op: 'update', id: mine.id, input: { title: 'Scoped renamed' } }, { clientItemId: 'declassify', op: 'update', id: secret.task.id, input: { projectId: inside } }], 'sensitive:read'],
    ];
    for (const [ops, required] of cases) {
      for (const query of ['', '?dryRun=true']) {
        for (const mode of ['atomic', 'partial'] as const) {
          const refused = await bulk(updater, query, mode, ops);
          expect(refused.status).toBe(403);
          const text = await refused.text();
          expect(text).toContain('insufficient_scope');
          expect(text).toContain(required);
          for (const leak of ['Vault body', 'vault-ref', 'Scoped theirs']) expect(text).not.toContain(leak);
        }
      }
    }
    expect(await rows()).toEqual(before);
    expect((await bulk(updater, '', 'atomic', [{ clientItemId: 'rename', op: 'update', id: mine.id, input: { title: 'Scoped renamed' } }])).status).toBe(200);

    expect((await asOwner(`/api/v1/tasks/${secret.task.ref}`, { method: 'PATCH', body: { description: 'Vault edit' } })).status).toBe(200);
    const pages: string[] = [];
    let cursor: string | null = null;
    do {
      const audit = await call(owner, `/api/v1/audit?limit=100${cursor === null ? '' : `&cursor=${cursor}`}`, { bearer: auditor });
      expect(audit.status).toBe(200);
      const text = await audit.text();
      pages.push(text);
      cursor = z.object({ data: z.object({ nextCursor: z.string().nullable() }) }).parse(JSON.parse(text)).data.nextCursor;
    } while (cursor !== null);
    const events = pages.join();
    expect(events).toContain(mine.id);
    for (const leak of ['Vault body', 'Vault edit', 'vault-ref', theirs.id, 'Scoped theirs', outside]) expect(events).not.toContain(leak);
  });

  it('keeps statuses and sections of an unlisted project out of reach', async () => {
    const { inside, outside } = required(world, 'world');
    const statusShape = z.object({ items: z.array(z.object({ id: z.string() })) });
    const theirs = (await dataOf(await asOwner(`/api/v1/statuses?projectId=${outside}`), statusShape)).items[0];
    const mine = (await dataOf(await as(`/api/v1/statuses?projectId=${inside}`), statusShape)).items[0];
    expect((await as(`/api/v1/statuses?projectId=${outside}`)).status).toBe(404);
    expect((await as(`/api/v1/sections?projectId=${outside}`)).status).toBe(404);
    expect((await as(`/api/v1/statuses/${required(theirs, 'status').id}`)).status).toBe(404);
    expect((await as(`/api/v1/statuses/${required(theirs, 'status').id}`, { method: 'PATCH', body: { name: 'Hijacked' } })).status).toBe(404);
    expect((await as('/api/v1/statuses', { method: 'POST', body: { projectId: outside, name: 'Smuggled', category: 'started' } })).status).toBe(404);
    expect((await as('/api/v1/sections', { method: 'POST', body: { projectId: outside, name: 'Smuggled' } })).status).toBe(404);
    const section = z.object({ section: z.object({ id: z.string() }) }).or(z.object({ id: z.string() }));
    const ownerSection = await dataOf(await asOwner('/api/v1/sections', { method: 'POST', body: { projectId: outside, name: 'Theirs' } }), section);
    const sectionId = 'id' in ownerSection ? ownerSection.id : ownerSection.section.id;
    expect((await as(`/api/v1/sections/${sectionId}`)).status).toBe(404);
    expect((await as(`/api/v1/sections/${sectionId}`, { method: 'DELETE' })).status).toBe(404);
    expect(await rowOf("SELECT count(*)::int AS n FROM statuses WHERE name IN ('Smuggled', 'Hijacked')", [])).toEqual({ n: 0 });
    expect((await as('/api/v1/sections', { method: 'POST', body: { projectId: inside, name: 'Mine' } })).status).toBe(200);
    expect((await as(`/api/v1/statuses/${required(mine, 'status').id}`, { method: 'PATCH', body: { name: 'Queued' } })).status).toBe(200);
  });

  it('edits listed projects but never creates, reparents across or archives over the boundary', async () => {
    const { owner, inside, outside } = required(world, 'world');
    const denied = await as('/api/v1/projects', { method: 'POST', body: { key: 'NEW', name: 'New' } });
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain('a new project would fall outside the token project list');
    expect((await as(`/api/v1/projects/${outside}`, { method: 'PATCH', body: { name: 'Hijacked' } })).status).toBe(404);
    expect((await as(`/api/v1/projects/${outside}/archive`, { method: 'POST', body: {} })).status).toBe(404);
    expect((await as(`/api/v1/projects/${inside}`, { method: 'PATCH', body: { parentId: outside } })).status).toBe(404);
    const hidden = await project(owner, 'HID', inside);
    expect((await as(`/api/v1/projects/${inside}/archive`, { method: 'POST', body: {} })).status).toBe(403);
    expect(await (await as('/api/v1/projects')).text()).not.toContain(hidden);
    expect(await rowOf('SELECT name, archived_at FROM projects WHERE key = $1', ['OUT'])).toEqual({ name: 'OUT', archived_at: null });
    expect((await as(`/api/v1/projects/${inside}`, { method: 'PATCH', body: { description: 'Edited by token' } })).status).toBe(200);
  });

  it('reads the workspace label set and the T3 mappings but changes neither', async () => {
    expect((await as('/api/v1/labels')).status).toBe(200);
    expect((await as('/api/v1/t3-host-mappings')).status).toBe(200);
    for (const [method, path, reason] of [
      ['POST', '/api/v1/labels', 'labels are workspace-wide'],
      ['PUT', '/api/v1/t3-host-mappings/elitedesk', 'T3 host mappings'],
    ] as const) {
      const refused = await as(path, { method, body: { name: 'Shared' } });
      expect(refused.status, path).toBe(403);
      expect(await refused.text()).toContain(reason);
    }
    expect(await rowOf('SELECT count(*)::int AS n FROM labels', [])).toEqual({ n: 0 });
  });

  it('never reaches comments or relations of an unlisted task', async () => {
    const { inside, outside } = required(world, 'world');
    const mine = await addTask('Related mine', inside, as);
    const theirs = await addTask('Related theirs', outside);
    const comment = await dataOf(await asOwner(`/api/v1/tasks/${theirs.id}/comments`, { method: 'POST', body: { body: 'Private note' } }), z.object({ comment: z.object({ id: z.string() }) }));
    expect((await as(`/api/v1/tasks/${theirs.id}/comments`)).status).toBe(404);
    expect((await as(`/api/v1/tasks/${theirs.id}/comments`, { method: 'POST', body: { body: 'Smuggled' } })).status).toBe(404);
    expect((await as(`/api/v1/comments/${comment.comment.id}`, { method: 'PATCH', body: { body: 'Hijacked' } })).status).toBe(404);
    expect((await as(`/api/v1/tasks/${mine.id}/comments`, { method: 'POST', body: { body: 'Mine' } })).status).toBe(200);
    expect((await as(`/api/v1/tasks/${mine.id}/relations`, { method: 'POST', body: { kind: 'blocks', taskId: theirs.id } })).status).toBe(404);
    expect((await asOwner(`/api/v1/tasks/${mine.id}/relations`, { method: 'POST', body: { kind: 'blocks', taskId: theirs.id } })).status).toBe(200);
    const relations = await as(`/api/v1/tasks/${mine.id}/relations`);
    expect(relations.status).toBe(200);
    const text = await relations.text();
    expect(text).not.toContain(theirs.id);
    expect(text).not.toContain('Related theirs');
    expect((await as(`/api/v1/tasks/${theirs.id}/relations`)).status).toBe(404);
    expect(await rowOf("SELECT count(*)::int AS n FROM comments WHERE body IN ('Smuggled', 'Hijacked')", [])).toEqual({ n: 0 });
  });

  it('hides work logs of an unlisted project and refuses to link one to an unlisted task', async () => {
    const { inside, outside } = required(world, 'world');
    const theirs = await addTask('Logged theirs', outside);
    const logShape = z.object({ workLog: z.object({ id: z.string() }) });
    const hidden = await dataOf(await asOwner('/api/v1/worklogs/by-session/codex/hidden-session', { method: 'PUT', body: { host: 'macbook', title: 'Hidden log', projectId: outside } }), logShape);
    const mine = await dataOf(await as('/api/v1/worklogs/by-session/codex/visible-session', { method: 'PUT', body: { host: 'macbook', title: 'Visible log', projectId: inside } }), logShape);
    const listed = await (await as('/api/v1/worklogs')).text();
    expect(listed).toContain(mine.workLog.id);
    expect(listed).not.toContain(hidden.workLog.id);
    expect((await as(`/api/v1/worklogs/${hidden.workLog.id}`)).status).toBe(404);
    expect((await as(`/api/v1/worklogs/${mine.workLog.id}/tasks/${theirs.id}`, { method: 'PUT', body: {} })).status).toBe(404);
  });

  it('closes epics only over its own tasks and refuses to delete one that spans projects', async () => {
    const { inside, outside } = required(world, 'world');
    const epic = await dataOf(await as('/api/v1/epics', { method: 'POST', body: { name: 'Spanning' } }), z.object({ epic: z.object({ id: z.string() }) }));
    const mine = await addTask('Epic mine', inside, as);
    const theirs = await addTask('Epic theirs', outside);
    expect((await as(`/api/v1/tasks/${mine.id}`, { method: 'PATCH', body: { epicId: epic.epic.id } })).status).toBe(200);
    expect((await asOwner(`/api/v1/tasks/${theirs.id}`, { method: 'PATCH', body: { epicId: epic.epic.id } })).status).toBe(200);
    const progress = z.object({ epic: z.object({ progress: z.object({ total: z.number() }) }) }).or(z.object({ progress: z.object({ total: z.number() }) }));
    const seen = await dataOf(await as(`/api/v1/epics/${epic.epic.id}`), progress);
    expect('epic' in seen ? seen.epic.progress.total : seen.progress.total).toBe(1);
    expect((await as(`/api/v1/epics/${epic.epic.id}`, { method: 'DELETE', body: {} })).status).toBe(403);
    expect((await as(`/api/v1/epics/${epic.epic.id}/complete`, { method: 'POST', body: { openTasks: 'detach' } })).status).toBe(200);
    expect(await rowOf('SELECT epic_id IS NOT NULL AS linked FROM tasks WHERE ref = $1', [theirs.ref])).toEqual({ linked: true });
    expect(await rowOf('SELECT epic_id IS NOT NULL AS linked FROM tasks WHERE ref = $1', [mine.ref])).toEqual({ linked: false });
  });

  it('leaves unlisted changes out of the feed, the snapshot, the overview and the live stream', async () => {
    const { owner, inside, outside, token } = required(world, 'world');
    const stop = new AbortController();
    const stream = await call(owner, '/api/v1/events/stream', { bearer: token, signal: stop.signal });
    expect(stream.status).toBe(200);
    const reader = required(stream.body ?? undefined, 'stream body').getReader();
    const theirs = await addTask('Streamed theirs', outside);
    const mine = await addTask('Streamed mine', inside);
    const decoder = new TextDecoder();
    let text = '';
    const deadline = Date.now() + 10_000;
    while (!text.includes(mine.id) && Date.now() < deadline) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value);
    }
    stop.abort();
    expect(text).toContain(mine.id);
    expect(text).not.toContain(theirs.id);
    for (const path of ['/api/v1/changes', '/api/v1/sync/snapshot', '/api/v1/overview', '/api/v1/audit', '/api/v1/agent-feed']) {
      const response = await as(path);
      expect(response.status, path).toBe(200);
      const body = await response.text();
      expect(body, path).not.toContain(theirs.id);
      expect(body, path).not.toContain('Streamed theirs');
    }
  });
});
