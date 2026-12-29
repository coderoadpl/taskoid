import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, type ServerType } from '@hono/node-server';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z } from 'zod';
import { API_ROUTES, TENANT_HEADER, currentMeSchema, envelopeSchema, looseEnvelopeSchema, quickAddPreviewSchema } from '@taskoid/contract';
import * as schema from '#adapters/db/schema.js';
import { emailAuthRequest } from '#adapters/auth/testing.js';
import { createGoldenNormalizer } from '../../scripts/cli-goldens.js';
import { integrationTimeout } from '../../scripts/runner-speed.js';
import { startSeededServer, type SeededServer } from '../../scripts/seeded-stack.js';
import { buildApp } from './app.js';
import { createDeps } from './composition.js';
import { parseEnv } from './env.js';
import { trustedProxyMatcher } from './auth-network.js';
import { nativePublicFetch } from './native-ingress.js';

const fixtures = new URL('../../apple/TaskoidKit/Tests/TaskoidAPITests/Fixtures/', import.meta.url);
const updating = process.env['TASKOID_APPLE_FIXTURES'] === 'update';
const recorded = new Set<string>();
let recordedNativeSurface = false;
let recordedTailnetSurface = false;
const email = 'demo@taskoid.test';
const workspaceSlug = 'acme';
const tailnetOrigin = 'https://service.example-tailnet.ts.net';
const tailnetHostname = new URL(tailnetOrigin).host;
const tailnetLogin = 'fixture@example.test';
const instant = '2026-12-01T10:00:00.000Z';

type Operation = keyof typeof API_ROUTES;
type Call = { params?: Record<string, string>; query?: Record<string, string>; body?: unknown; headers?: Record<string, string> };
type WireResponse = { status: number; body: unknown; etag?: string; replayed?: string };
type Send = (operation: Operation, options?: Call) => Promise<WireResponse>;

const target = (operation: Operation, options: Call) => {
  const { method, path } = API_ROUTES[operation];
  const pathname = path.replace(/:([a-zA-Z]+)/g, (_match, name: string) => encodeURIComponent(z.string().parse(options.params?.[name])));
  return { method, path: pathname + (options.query === undefined ? '' : `?${new URLSearchParams(options.query)}`) };
};

const wireTimestamp = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})/gi;
const canonicalTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const assertCanonicalTimestamps = (value: unknown, path = '$'): void => {
  if (typeof value === 'string') {
    for (const [timestamp] of value.matchAll(wireTimestamp)) {
      if (!canonicalTimestamp.test(timestamp)) throw new Error(`Non-canonical fixture timestamp: ${timestamp} at ${path}`);
    }
  } else if (Array.isArray(value)) {
    value.forEach((entry, index) => assertCanonicalTimestamps(entry, `${path}[${String(index)}]`));
  } else if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      assertCanonicalTimestamps(key, `${path} key`);
      assertCanonicalTimestamps(entry, `${path}.${key}`);
    }
  }
};

const normalizeFixture = (origin: string, value: unknown, preserveTimestamps = false): unknown => {
  assertCanonicalTimestamps(value);
  const aliases = new Map<string, string>([['0', '0']]);
  const normalize = (entry: unknown, key?: string): unknown => {
    if (typeof entry === 'string') {
      if ((key === 'seq' || key === 'nextSeq') && /^\d+$/.test(entry)) {
        const alias = aliases.get(entry) ?? String(aliases.size);
        aliases.set(entry, alias);
        return alias;
      }
      return entry.replaceAll('<timestamp>', instant).replaceAll('<today>', '2026-12-01');
    }
    if (Array.isArray(entry)) return entry.map((item) => normalize(item));
    if (entry !== null && typeof entry === 'object') {
      return Object.fromEntries(Object.keys(entry).sort().map((name) => [name, normalize(Object.getOwnPropertyDescriptor(entry, name)?.value, name)]));
    }
    return entry;
  };
  return normalize(createGoldenNormalizer(origin, [], { preserveTimestamps })(value));
};

const snapshotForFixture = z.looseObject({ body: z.looseObject({ data: z.looseObject({
  snapshot: z.looseObject({ statuses: z.array(z.looseObject({ rank: z.string() })) }),
}) }) });

const stabilizeSnapshot = (response: WireResponse): WireResponse => {
  const body = snapshotForFixture.parse(response).body;
  const snapshot = body.data.snapshot;
  const statuses = snapshot.statuses.toSorted((left, right) => left.rank < right.rank ? -1 : left.rank > right.rank ? 1 : 0);
  return { ...response, body: { ...body, data: { ...body.data, snapshot: { ...snapshot, statuses } } } };
};

const record = (origin: string) => async (send: Send, operation: Operation, options?: Call, variant?: string, status = 200) => {
  const name = `${operation}${variant === undefined ? '' : `--${variant}`}.json`;
  const response = await send(operation, options);
  expect(response.status, `${name}: ${JSON.stringify(response.body)}`).toBe(status);
  const envelope = looseEnvelopeSchema.parse(response.body);
  expect(envelope.ok).toBe(status < 400);
  if (!envelope.ok) expect(envelope.status).toBe(status);
  const path = new URL(name, fixtures);
  const fixture = operation === 'syncSnapshot' && envelope.ok ? stabilizeSnapshot(response) : response;
  const preserveTimestamps = name === 'tasksQuick.json';
  const json = `${JSON.stringify(normalizeFixture(origin, fixture, preserveTimestamps), null, 2)}\n`;
  recorded.add(name);
  if (updating) {
    mkdirSync(fixtures, { recursive: true });
    writeFileSync(path, json);
  } else {
    expect(readFileSync(path, 'utf8'), `Drift in ${name}; run pnpm run apple:fixtures:update`).toBe(json);
  }
  return envelope.ok ? envelope.data : envelope;
};

const devSender = (origin: string, authorization?: string): Send => async (operation, options = {}) => {
  const { method, path } = target(operation, options);
  const response = await fetch(new URL(path, origin), {
    method, headers: { 'content-type': 'application/json', [TENANT_HEADER]: workspaceSlug,
      ...(authorization === undefined ? {} : { authorization }), ...options.headers },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
  const etag = response.headers.get('etag');
  const replayed = response.headers.get('idempotent-replayed');
  return { status: response.status, body: await response.json(),
    ...(etag === null ? {} : { etag }), ...(replayed === null ? {} : { replayed }) };
};

const tailnetSender = (port: number, authenticated: boolean): Send => (operation, options = {}) => new Promise((resolve, reject) => {
  const { method, path } = target(operation, options);
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const req = request({ hostname: '127.0.0.1', port, path, method, headers: {
    Host: tailnetHostname, [TENANT_HEADER]: workspaceSlug,
    ...(authenticated ? { 'Tailscale-User-Login': tailnetLogin } : { 'X-Forwarded-For': '100.100.1.2' }),
    ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }), ...options.headers,
  } }, (response) => {
    let data = '';
    response.setEncoding('utf8');
    response.on('data', (text: string) => { data += text; });
    response.on('error', reject);
    response.on('end', () => {
      try {
        const headers = z.object({ etag: z.string().optional(), 'idempotent-replayed': z.string().optional() }).parse(response.headers);
        resolve({ status: z.number().parse(response.statusCode), body: JSON.parse(data),
          ...(headers.etag === undefined ? {} : { etag: headers.etag }),
          ...(headers['idempotent-replayed'] === undefined ? {} : { replayed: headers['idempotent-replayed'] }) });
      } catch (error) { reject(error); }
    });
  });
  req.on('error', reject);
  req.end(body);
});

let seeded: SeededServer;
let tailnet: ServerType | undefined;
let pool: pg.Pool | undefined;
let authorization: string;

beforeAll(async () => {
  seeded = await startSeededServer('taskoid_apple_fixtures', { TASKOID_AUTH_MODE: 'better-auth', AUTH_RATE_LIMIT: 'off' });
  const response = await fetch(emailAuthRequest(seeded.baseUrl, 'signIn', { email, password: 'demo-taskoid-1234' }));
  expect(response.status).toBe(200);
  authorization = `Bearer ${z.object({ token: z.string() }).parse(await response.json()).token}`;
}, integrationTimeout(40_000));

afterAll(async () => {
  const listener = tailnet;
  if (listener !== undefined) await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  await pool?.end();
  await seeded?.stop();
});

const ids = (key: string) => z.object({ [key]: z.object({ id: z.string() }) });
const entityId = (value: unknown, key: string): string => z.object({ id: z.string() }).parse(ids(key).parse(value)[key]).id;
const setup = async (send: Send, operation: Operation, options: Call) => {
  const response = await send(operation, options);
  expect(response.status, `${operation}: ${JSON.stringify(response.body)}`).toBe(200);
  const envelope = looseEnvelopeSchema.parse(response.body);
  if (!envelope.ok) throw new Error(envelope.detail);
  return envelope.data;
};

it.each(['2026-12-01T10:00Z', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00.123456Z', '2026-12-01T11:00:00.000+01:00'])(
  'rejects a non-canonical timestamp before normalizing: %s', (at) => {
    expect(() => normalizeFixture(tailnetOrigin, { events: [{ detail: `Started at ${at}.` }] }))
      .toThrow(`Non-canonical fixture timestamp: ${at}`);
  },
);

const recordProjectWrites = async (capture: ReturnType<typeof record>, send: Send) => {
  const body = { key: 'NAT', name: 'Native apps', description: 'Apple clients', color: 'blue' };
  const id = entityId({ project: await capture(send, 'projectCreate', { body }) }, 'project');
  await capture(send, 'projectCreate', { body: { ...body, name: 'Taken key' } }, 'taken-key', 409);
  const update = { params: { id }, headers: { 'If-Match': '"1"' } };
  await capture(send, 'projectUpdate', { ...update, body: { name: 'Native clients', icon: null, parentId: null } });
  await capture(send, 'projectUpdate', { ...update, body: { name: 'Stale' } }, 'stale', 412);
};

const recordEpicWrites = async (capture: ReturnType<typeof record>, send: Send) => {
  const body = { name: 'Native launch', description: 'Ship both apps', startOn: '2026-12-01', targetOn: '2026-12-31', color: 'violet' };
  const params = { id: entityId(await capture(send, 'epicCreate', { body }), 'epic') };
  await capture(send, 'epicUpdate', { params, headers: { 'If-Match': '"1"' }, body: { targetOn: null } });
  await capture(send, 'epicStart', { params, headers: { 'If-Match': '"2"' }, body: {} });
  await capture(send, 'epicComplete', { params, headers: { 'If-Match': '"3"' }, body: {} });
  await capture(send, 'epicReopen', { params, headers: { 'If-Match': '"4"' }, body: {} });
  await capture(send, 'epicCancel', { params, headers: { 'If-Match': '"5"' }, body: { openTasks: 'detach' } });
};

const recordCommentWrites = async (capture: ReturnType<typeof record>, send: Send, task: { readonly params: Record<string, string> }) => {
  const params = { id: entityId(await setup(send, 'commentCreate', { ...task, body: { kind: 'note', body: 'Draft wording.' } }), 'comment') };
  await capture(send, 'commentUpdate', { params, headers: { 'If-Match': '"1"' }, body: { body: 'Final wording.' } });
  await capture(send, 'commentUpdate', { params, headers: { 'If-Match': '"1"' }, body: { body: 'Stale' } }, 'stale', 412);
  await capture(send, 'commentDelete', { params, headers: { 'If-Match': '"2"' }, body: {} });
};

it('records the native API surface from a bounded seeded workspace', async () => {
  const send = devSender(seeded.baseUrl, authorization);
  const capture = record(seeded.baseUrl);
  const me = currentMeSchema.parse(await capture(send, 'currentMe'));
  await capture(send, 'workspace');
  const epicId = entityId(await setup(send, 'epicCreate', { body: { name: 'Native release', startOn: '2026-12-01', targetOn: '2026-12-31' } }), 'epic');
  const write = { body: { title: 'Release notes', epicId, due: { kind: 'date', date: '2026-12-12' } }, headers: { 'Idempotency-Key': 'fixture-create' } };
  const id = entityId(await capture(send, 'tasksCreate', write), 'task');
  await capture(send, 'tasksCreate', write, 'replayed');
  const task = { params: { id } };
  await capture(send, 'taskUpdate', { ...task, body: { due: null, blockedReason: null, title: 'Prepare release notes' }, headers: { 'If-Match': '"1"' } });
  await capture(send, 'taskUpdate', { ...task, body: { title: 'Stale' }, headers: { 'If-Match': '"1"' } }, 'stale', 412);
  await capture(send, 'taskComplete', { ...task, body: {} });
  await capture(send, 'taskReopen', { ...task, body: {} });
  await capture(send, 'commentCreate', { ...task, body: { kind: 'note', body: 'Ready to review.' } });
  await capture(send, 'taskComments', { ...task, query: { limit: '5' } });
  await capture(send, 'taskGet', task);
  await capture(send, 'taskGet', { params: { id: 'INB-999' } }, 'not-found', 404);
  await capture(send, 'tasks', { query: { limit: '5' } });
  const quick = await capture(send, 'tasksQuick', { body: { text: 'Write changelog tomorrow at 10 p2', mode: 'preview', referenceInstant: instant, timezone: 'UTC', locale: 'en' } });
  const { preview } = z.object({ mode: z.literal('preview'), preview: quickAddPreviewSchema }).parse(quick);
  expect(preview.task.due).toEqual({ kind: 'instant', at: '2026-12-02T10:00:00.000Z', tz: 'UTC' });
  await capture(send, 'tasksQuick', { body: { text: '' } }, 'validation', 400);
  await capture(devSender(seeded.baseUrl), 'currentMe', undefined, 'unauthorized', 401);
  await capture(send, 'epics', { query: { limit: '5' } });
  await capture(send, 'epicGet', { params: { id: epicId } });

  const workLogId = entityId(await setup(send, 'workLogUpsert', { params: { agentKind: 'codex', id: 'fixture-session' }, body: {
    host: 'fixture-host', title: 'Drafting release notes', projectId: me.inboxProjectId, state: 'ended', startedAt: instant, endedAt: instant, lastActivityAt: instant,
  } }), 'workLog');
  const workLog = { params: { id: workLogId } };
  await setup(send, 'workLogLinkTask', { params: { id: workLogId, taskId: id }, body: { relation: 'primary' } });
  await capture(send, 'workLogs', { query: { limit: '5' } });
  const epicWorkLogs = await capture(send, 'workLogs', { query: { epicId, limit: '5' } }, 'epic');
  expect(z.object({ items: z.array(z.object({ id: z.string() })) }).parse(epicWorkLogs).items.map(({ id: itemId }) => itemId)).toEqual([workLogId]);
  await capture(send, 'workLogGet', workLog);
  await capture(send, 'agentFeed', { query: { limit: '5' } });
  await capture(send, 'portfolio', { query: { from: '2026-12-01', to: '2026-12-31' } });
  await capture(send, 'workLogRoute', { ...workLog, body: { projectId: null } });
  await capture(send, 'overview');
  await capture(send, 'syncSnapshot');
  await capture(send, 'changes', { query: { since: '0', limit: '5' } });
  await recordProjectWrites(capture, send);
  await recordEpicWrites(capture, send);
  await recordCommentWrites(capture, send, task);
  recordedNativeSurface = true;
}, integrationTimeout(30_000));

it('records native ingress owner attribution and the unavailable identity problem', async () => {
  const dev = devSender(seeded.baseUrl, authorization);
  const signedIn = envelopeSchema(currentMeSchema).parse((await dev('currentMe')).body);
  if (!signedIn.ok) throw new Error(signedIn.detail);
  const env = parseEnv({
    APP_BASE_URL: tailnetOrigin, TASKOID_AUTH_MODE: 'tailscale-single-owner', TASKOID_TAILSCALE_OWNER_LOGIN: tailnetLogin,
    TASKOID_TAILSCALE_OWNER_USER_ID: signedIn.data.user.id, TASKOID_TAILSCALE_WORKSPACE_ID: signedIn.data.workspace.id,
    TASKOID_TAILSCALE_TAGGED_AGENTS: 'tag:fixture-codex=fixture-host',
  });
  if (!env.success) throw env.error;
  pool = new pg.Pool({ connectionString: seeded.databaseUrl });
  const db = drizzle(pool, { schema });
  const deps = createDeps({ ...env.data, APP_BASE_URL: tailnetOrigin }, { db, peers: { lookup: async () => ({ kind: 'unavailable', reason: 'down' }) } });
  const fetch = nativePublicFetch(buildApp(deps).fetch, true, trustedProxyMatcher(env.data.AUTH_TRUSTED_PROXIES));
  const port = await new Promise<number>((resolve, reject) => {
    tailnet = serve({ hostname: '127.0.0.1', port: 0, fetch }, (address) => resolve(address.port));
    tailnet.once('error', reject);
  });
  const capture = record(tailnetOrigin);
  const owner = tailnetSender(port, true);
  const audience = await capture(owner, 'currentMe', undefined, 'tailnet');
  expect(currentMeSchema.parse(audience).actor?.kind).toBe('human');
  await capture(owner, 'workspace', undefined, 'tailnet');
  const body = { title: 'Native tailnet task' };
  await capture(owner, 'tasksCreate', { body }, 'tailnet-attribution-required', 400);
  await capture(owner, 'tasksCreate', { body, headers: { 'Taskoid-Actor': 'human', 'Taskoid-Session': 'fixture-session', 'Taskoid-Host': 'taskoid-mac-fixture' } }, 'tailnet');
  const unavailable = await capture(tailnetSender(port, false), 'currentMe', undefined, 'tailnet-unavailable', 503);
  expect(unavailable).toMatchObject({ code: 'unavailable', details: { reason: 'tailnet_identity_unavailable' } });
  recordedTailnetSurface = true;
});

it('has no fixture files without a recorded request', (context) => {
  if (!recordedNativeSurface || !recordedTailnetSurface) context.skip();
  const stale = readdirSync(fixtures).filter((name) => name.endsWith('.json') && name !== 'error-codes.json' && !recorded.has(name)).sort();
  if (updating) stale.forEach((name) => rmSync(join(fileURLToPath(fixtures), name)));
  else expect(stale, 'Stale fixtures; run pnpm run apple:fixtures:update').toEqual([]);
});
