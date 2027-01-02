import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmodSync, fstatSync, fsyncSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { toProblem, workLogEventToWire, workLogToWire } from '@taskoid/contract';
import {
  decodePublicId, emptyHookSessionState, encodePublicId, hookLogKey, hookPayloadDigest, legacyHookDedupeKey, type HookEvent, type WorkLog,
} from '@taskoid/domain';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import type { CliConfig } from './config.js';
import { flushHookQueue, runHook, readProcessStdin, type HookDeps } from './hook.js';
import { diskRecord, inspectOutbox } from './hook-inventory.js';
import { defaultOutboxDir, hookDestination, hookDigest, openHookOutbox, type HookStateScope } from './hook-outbox.js';

vi.mock(import('node:fs'), async (load) => {
  const fs = await load();
  return { ...fs, fsyncSync: vi.fn(fs.fsyncSync) };
});

const ORIGIN = 'http://taskoid.test';
const PROJECT = encodePublicId('prj', '0193a5c2-7b1e-7000-8000-000000000001') ?? '';

interface Recorded { method: string; origin: string; path: string; headers: Record<string, string>; body: Record<string, unknown> }

const bodySchema = z.record(z.string(), z.unknown());

const sampleLog = (id: string, agentKind: WorkLog['agentKind'], nativeSessionId: string, agentId: string | null, parent: string | null): WorkLog => ({
  id, tenantId: 'acme', projectId: null, actorId: null, tokenId: null, installationId: null, agentKind, provider: null,
  nativeSessionId, nativeThreadId: null, rootSessionId: null, forkedFromThreadId: null, agentId, agentType: null, parentWorkLogId: parent,
  t3EnvironmentId: null, t3ThreadId: null, threadUrl: null, host: 'test-host', cwd: null, repoRoot: null, repositoryUrl: null, gitBranch: null,
  commitSha: null, worktreePath: null, resume: null, modelRequested: null, modelServed: null, title: null, summary: null, artifacts: [],
  state: 'active', evidenceLevel: 'client-reported', startedAt: '2026-12-07T10:00:00.000Z', lastActivityAt: '2026-12-07T10:00:00.000Z',
  endedAt: null, localSequence: 0, version: 1,
});

const json = (status: number, value: unknown, contentType = 'application/json') =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': contentType } });

const fakeServer = (userId = 'owner') => {
  const requests: Recorded[] = [];
  const logs = new Map<string, string>();
  const savedLogs = new Map<string, WorkLog>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const text = typeof init?.body === 'string' ? init.body : '{}';
    const body = bodySchema.parse(JSON.parse(text));
    if (url.pathname === '/api/me') {
      const slug = headers['x-tenant'] ?? 'acme';
      return json(200, { ok: true, data: { userId, email: 'owner@example.test', name: 'Owner', emailVerified: true,
        tenant: { id: slug, slug, name: slug, memberId: null, staffRole: null } } });
    }
    requests.push({ method: init?.method ?? 'GET', origin: url.origin, path: url.pathname, headers, body });
    const upsert = /^\/api\/v1\/worklogs\/by-session\/([^/]+)\/([^/]+)$/u.exec(url.pathname);
    if (upsert !== null) {
      const agentKind = z.enum(['claude-code', 'codex', 'antigravity']).parse(upsert[1]);
      const nativeSessionId = decodeURIComponent(upsert[2] ?? '');
      const agentId = typeof body['agentId'] === 'string' ? body['agentId'] : null;
      const key = `${headers['x-tenant'] ?? ''}|${agentKind}|${nativeSessionId}|${agentId ?? ''}`;
      const id = logs.get(key) ?? randomUUID();
      logs.set(key, id);
      const parent = typeof body['parentWorkLogId'] === 'string' ? body['parentWorkLogId'] : null;
      const parentUuid = parent === null ? null : [...logs.entries()].find(([, uuid]) => encodePublicId('wl', uuid) === parent)?.[1] ?? null;
      const log = { ...sampleLog(id, agentKind, nativeSessionId, agentId, parentUuid),
        installationId: decodePublicId('ins', z.string().parse(body['installationId'])),
        nativeThreadId: z.string().nullish().parse(body['nativeThreadId']) ?? null,
        localSequence: z.number().optional().parse(body['localSequence']) ?? 0 };
      savedLogs.set(encodePublicId('wl', id) ?? '', log);
      return json(200, { ok: true, data: { workLog: workLogToWire(log) } });
    }
    const detail = savedLogs.get(url.pathname.split('/').at(-1) ?? '');
    if (detail !== undefined) return json(200, { ok: true, data: { ...workLogToWire(detail), tasks: [], events: [], latestEventReceivedAt: null } });
    const event = /^\/api\/v1\/worklogs\/([^/]+)\/events$/u.exec(url.pathname);
    if (event !== null) {
      const uuid = savedLogs.get(event[1] ?? '')?.id ?? randomUUID();
      const now = '2026-12-07T10:00:00.000Z';
      return json(200, { ok: true, data: {
        workLog: workLogToWire(sampleLog(uuid, 'claude-code', 's', null, null)),
        event: workLogEventToWire({
          id: randomUUID(), workLogId: uuid, eventName: z.string().parse(body['eventName']), sourceEventId: z.string().parse(body['sourceEventId']),
          occurredAt: z.string().parse(body['occurredAt']), receivedAt: now, data: bodySchema.parse(body['data'] ?? {}),
        }),
        duplicate: false,
      } });
    }
    return json(404, { ok: false });
  };
  return { requests, fetchImpl, logs };
};

const downFetch: typeof fetch = () => Promise.reject(new TypeError('fetch failed'));
const hangingFetch: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
  const fail = (): void => { reject(new Error('aborted')); };
  if (init?.signal?.aborted === true) fail();
  else init?.signal?.addEventListener('abort', fail);
});

const config: CliConfig = { version: 2, currentOrigin: ORIGIN, profiles: { [ORIGIN]: { token: 'tok', tenant: 'acme' } } };
const problem = (code: 'unauthorized' | 'forbidden' | 'not_found' | 'rate_limited' | 'conflict', status?: number) => {
  const body = toProblem({ code, message: 'no' }, { instance: '/x', requestId: 'r' });
  return json(status ?? body.status, body, 'application/problem+json');
};

let root: string;

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=taskoid', '-c', 'user.email=taskoid@example.test', '-c', 'init.defaultBranch=main', ...args], { cwd, stdio: 'ignore' });
};

const initRepo = (path: string, taskoidJson?: unknown): string => {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q');
  if (taskoidJson !== undefined) writeFileSync(join(path, '.taskoid.json'), `${JSON.stringify(taskoidJson)}\n`);
  git(path, 'commit', '-q', '--allow-empty', '-m', 'init');
  return path;
};

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-hook-')));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const requestTimeoutsExpiringAtOnce = () => vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort());

const fresh = (name: string): string => {
  const path = join(root, `${name}-${randomUUID().slice(0, 8)}`);
  mkdirSync(path, { recursive: true });
  return path;
};

interface Harness { outboxDir: string; cwd: string; clock: { now: number; monotonic: number; monotonicStep: number } }

const setup = (cwd?: string): Harness => ({
  outboxDir: join(fresh('outbox'), 'outbox'), cwd: cwd ?? fresh('plain'),
  clock: { now: Date.parse('2026-12-07T10:00:00.000Z'), monotonic: 0, monotonicStep: 0 },
});

interface Extra { env?: Record<string, string>; config?: CliConfig; loadConfig?: () => CliConfig; origin?: string; workspace?: string }

const deps = (harness: Harness, payload: Record<string, unknown>, fetchImpl: typeof fetch, extra: Extra = {}): HookDeps => ({
  env: extra.env ?? {}, cwd: harness.cwd, hostname: 'test-host',
  now: () => harness.clock.now,
  monotonic: () => {
    harness.clock.monotonic += harness.clock.monotonicStep;
    return harness.clock.monotonic;
  },
  loadConfig: extra.loadConfig ?? (() => extra.config ?? config),
  readStdin: () => Promise.resolve(JSON.stringify(payload)),
  fetchImpl,
});

const hook = (harness: Harness, name: string, event: string, payload: Record<string, unknown>, fetchImpl: typeof fetch, extra: Extra = {}) =>
  runHook(
    { harness: name, event, outboxDir: harness.outboxDir, budgetMs: 1200, origin: extra.origin, workspace: extra.workspace },
    deps(harness, { cwd: harness.cwd, ...payload }, fetchImpl, extra),
  );

const entryTexts = (harness: Harness): string[] =>
  readdirSync(join(harness.outboxDir, 'entries')).map((name) => readFileSync(join(harness.outboxDir, 'entries', name), 'utf8'));
const scope = (nativeSessionId: string, workspace: string | null = 'acme', harness = 'claude-code'): HookStateScope => ({ origin: ORIGIN, workspace, harness, nativeSessionId });

describe('a profile that sends through a broker', () => {
  const brokerConfig: CliConfig = { ...config, profiles: { [ORIGIN]: { token: null, tenant: 'acme', transport: 'ztab:example-pool/taskoid' } } };

  it.each([
    ['the profile', { config: brokerConfig }],
    ['the environment', { env: { TASKOID_TRANSPORT: 'ztab:example-pool/taskoid' } }],
    ['an unreadable setting', { env: { TASKOID_TRANSPORT: 'typo' } }],
  ])('records nothing and sends nothing directly when %s selects it', async (_name, extra) => {
    const harness = setup();
    const server = fakeServer();
    expect(await hook(harness, 'claude-code', 'SessionStart', { session_id: 'br-1', source: 'startup' }, server.fetchImpl, extra))
      .toMatchObject({ action: 'skipped', reason: 'transport', queued: false, output: null });
    expect(server.requests).toEqual([]);
  });

  it('keeps entries queued earlier instead of flushing them directly', async () => {
    const harness = setup();
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'br-2', source: 'startup' }, downFetch);
    harness.clock.now += 60_000;
    const server = fakeServer();
    const flush = (extra: Extra) => flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, {}, server.fetchImpl, extra));
    expect(await flush({ config: brokerConfig })).toEqual({ flushed: 0, dropped: 0, skippedBroker: 1 });
    expect(server.requests).toEqual([]);
    expect(entryTexts(harness)).toHaveLength(1);
    expect(await flush({})).toEqual({ flushed: 1, dropped: 0 });
  });
});

describe('manual hook sync', { timeout: 30_000 }, () => {
  const setupSync = async (mode: boolean | 'anonymous', recipient = 'owner', subagent = false) => {
    vi.useRealTimers();
    const h = setup(join(root, 'absent'));
    const api = fakeServer(recipient);
    const home = fresh('sync');
    let rotations = 0;
    const http = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (b: Buffer) => { chunks.push(b); });
      req.on('end', () => {
        const path = req.url ?? '/';
        const answer = async () => {
          if (path === '/oauth/token') {
            rotations++;
            return json(200, { access_token: 'tkat_rotated', refresh_token: 'tkrt_rotated', token_type: 'Bearer', expires_in: 600 });
          }
          if (req.headers.authorization !== 'Bearer tkat_rotated') return problem('unauthorized');
          return api.fetchImpl(`${origin}${path}`, { method: req.method ?? 'GET', body: Buffer.concat(chunks).toString() || '{}',
            headers: { 'x-tenant': String(req.headers['x-tenant'] ?? '') } });
        };
        void answer().then(async (reply) => {
          res.writeHead(reply.status, Object.fromEntries(reply.headers.entries())).end(await reply.text());
        });
      });
    });
    await new Promise<void>((ready) => { http.listen(0, '127.0.0.1', ready); });
    const origin = `http://127.0.0.1:${String(z.object({ port: z.number() }).parse(http.address()).port)}`;
    const profile = mode === true ? { token: null, tenant: 'acme', oauth: {
      accessToken: 'tkat_expired', refreshToken: 'tkrt_valid', expiresAt: '2020-01-01T00:00:00.000Z', clientId: 'taskoid-cli',
      issuer: origin, resource: origin, scopes: ['worklogs:write' as const], tokenEndpoint: `${origin}/oauth/token`, revocationEndpoint: null,
    } } : { token: mode === 'anonymous' ? null : 'unavailable', tenant: 'acme' };
    const cfg: CliConfig = { ...config, currentOrigin: origin, profiles: { [origin]: profile } };
    const dir = join(home, '.config', 'taskoid');
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify(cfg), { mode: 0o600 });
    const request = { outboxDir: h.outboxDir, budgetMs: 1200, harness: 'claude-code', event: subagent ? 'SubagentStart' : 'SessionStart', flush: false };
    await runHook(request, deps(h, { session_id: 'sync', ...(subagent ? { agent_id: 'child' } : { source: 'startup' }) }, downFetch, { config: cfg }));
    const cli = (...args: string[]) => new Promise<{ code: number | null; body: unknown }>((done, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', 'packages/cli/src/main.ts', '--json', ...args, '--outbox-dir', h.outboxDir], {
        env: { HOME: home, PATH: process.env['PATH'] }, stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      let err = '';
      child.stdout.on('data', (b: Buffer) => { out += b.toString(); });
      child.stderr.on('data', (b: Buffer) => { err += b.toString(); });
      child.on('error', reject);
      child.on('close', (code) => {
        try {
          expect(err).toBe('');
          const body: unknown = JSON.parse(out);
          expect(body).toMatchObject({ ok: code === 0 });
          done({ code, body });
        } catch (error) { reject(error); }
      });
    });
    const sync = async () => (await cli('sync')).code;
    const replay = (id: string, ...args: string[]) => cli('--origin', origin, '--workspace', 'acme', 'sync', '--replay', id, ...args);
    const replace = (broker = false) => {
      const next = mode === true && profile.oauth ? { ...profile, oauth: { ...profile.oauth, refreshToken: 'tkrt_other' } }
        : { token: 'tkat_rotated', tenant: 'acme', ...(broker ? { transport: 'ztab:example-pool/taskoid' } : {}) };
      const updated = { ...cfg, profiles: { [origin]: next } };
      writeFileSync(file, JSON.stringify(updated));
      return updated;
    };
    const follow = (updated: CliConfig) => runHook({ ...request, event: 'SessionEnd' },
      deps(h, { session_id: 'sync', reason: 'exit' }, downFetch, { config: updated }));
    const losePut = () => {
      h.clock.now = Date.now() - 10_000;
      const lose: typeof fetch = (input, init) => init?.method === 'PUT' ? downFetch(input, init) : api.fetchImpl(input, init);
      return flushHookQueue(request, deps(h, {}, lose, { config: cfg }));
    };
    const close = () => { http.closeAllConnections(); http.close(); };
    return { cli, sync, replay, replace, follow, dir: h.outboxDir, losePut, close, origin, rotations: () => rotations, file, outbox: openHookOutbox(h.outboxDir), api };
  };

  describe('plan release', () => {
    it.each([false, true])('confirms a replacement sign-in before releasing later events in order (OAuth: %s)', async (oauth) => {
      const task = await setupSync(oauth);
      try {
        const next = task.replace();
        expect(await task.sync()).toBe(6);
        const id = task.outbox.list()[0]?.id ?? '';
        await task.follow(next);
        expect(await task.sync()).toBe(6);
        expect((await task.replay(id)).code).toBe(6);
        expect(task.api.requests).toEqual([]);
        expect(await task.replay(id, '--confirm-user', 'owner')).toMatchObject({ code: 0, body: { data: { flushed: 1, pending: 1 } } });
        expect(await task.sync()).toBe(0);
        expect(task.api.requests.filter((r) => r.method === 'POST').map((r) => r.body['eventName'])).toEqual(['session.started', 'session.ended']);
        expect(task.outbox.list()).toHaveLength(0);
      } finally { task.close(); }
    });

    it('binds a signed-out admission to the first sign-in at its destination', async () => {
      const task = await setupSync('anonymous');
      try {
        expect(await task.sync()).toBe(3);
        task.replace();
        expect(await task.sync()).toBe(0);
        expect(task.api.requests.map((r) => r.method)).toEqual(['PUT', 'POST']);
        expect(task.outbox.list()).toHaveLength(0);
      } finally { task.close(); }
    });

    it('leaves the plan untouched without the exact confirmed recipient and rejects unscoped confirmation', async () => {
      const task = await setupSync(false, 'different-account');
      try {
        task.replace();
        expect(await task.sync()).toBe(6);
        const id = task.outbox.list()[0]?.id ?? '';
        const record = () => readFileSync(join(task.dir, 'entries', `${id}.v3`));
        const original = record();
        expect((await task.replay(id)).code).toBe(6);
        expect(await task.replay(id, '--confirm-user', 'owner')).toMatchObject({ code: 6, body: { code: 'conflict' } });
        expect((await task.cli('sync', '--confirm-user', 'owner')).code).toBe(2);
        expect((await task.cli('sync', '--replay', id, '--confirm-user', 'owner')).code).toBe(2);
        expect(record()).toEqual(original);
        expect(task.api.requests).toEqual([]);
      } finally { task.close(); }
    });

    it('shows the scoped release command in the list and doctor without storing a recipient', async () => {
      const task = await setupSync(false);
      try {
        task.replace();
        expect(await task.sync()).toBe(6);
        const id = task.outbox.list()[0]?.id ?? '';
        const list = await task.cli('sync', '--list');
        expect(list.code).toBe(0);
        const next = z.object({ data: z.object({ items: z.tuple([z.object({ next: z.string() })]) }) }).parse(list.body).data.items[0].next;
        expect(next).toContain(`taskoid --origin ${task.origin} --workspace acme`);
        expect(next).toContain('--json whoami');
        expect(next).toContain(`sync --replay ${id} --confirm-user`);
        expect(next).toContain(task.dir);
        const doctor = await task.cli('doctor');
        expect(doctor.body).toMatchObject({ details: { checks: expect.arrayContaining([expect.objectContaining({ id: 'outbox', fix: next })]) } });
        expect(task.api.requests).toEqual([]);
      } finally { task.close(); }
    });

    it.each(['parent', 'upsert'])('rejects recipient confirmation for a possibly dispatched %s PUT', async (stage) => {
      const task = await setupSync(false, 'owner', stage === 'parent');
      try {
        await task.losePut();
        task.replace();
        const [before] = task.outbox.list();
        expect(before?.delivery.stage.kind).toBe(stage);
        expect(await task.replay(before?.id ?? '', '--confirm-user', 'owner')).toMatchObject({
          code: 2, body: { code: 'validation', detail: expect.stringContaining('Hook delivery incomplete') },
        });
        expect(task.outbox.list()).toEqual([before]);
        expect(task.api.requests).toEqual([]);
      } finally { task.close(); }
    });

    it('explains skipped ztab destinations while keeping the success code and pending record', async () => {
      const task = await setupSync(false);
      try {
        task.replace(true);
        expect(await task.cli('sync')).toMatchObject({ code: 0, body: { data: {
          flushed: 0, pending: 1, skipped: { count: 1, reason: 'broker', action: expect.stringMatching(/ztab.*direct/u) },
        } } });
        expect(task.api.requests).toEqual([]);
      } finally { task.close(); }
    });
  });

  it('refreshes an expired grant under the config lock before delivering', async () => {
    const task = await setupSync(true);
    try {
      expect(await task.sync()).toBe(0);
      expect(task.rotations()).toBe(1);
      expect(readFileSync(task.file, 'utf8').includes('tkrt_rotated')).toBe(true);
      expect(task.api.requests.map(({ method }) => method)).toEqual(['PUT', 'POST']);
      expect(task.outbox.list()).toHaveLength(0);
    } finally { task.close(); }
  });

  it('does not repeat an ambiguous PUT with a rotated access token from the same grant', async () => {
    const task = await setupSync(true);
    try {
      await task.losePut();
      expect(task.outbox.list()[0]?.delivery.stage.kind).toBe('upsert');
      expect(task.rotations()).toBe(0);
      expect(await task.sync()).toBe(6);
      expect(task.rotations()).toBe(1);
      expect(task.api.requests).toEqual([]);
      expect(task.outbox.list()[0]?.delivery.parked).toBe('uncertain');
    } finally { task.close(); }
  });

  it('does not refresh or send an admitted plan under a replacement grant', async () => {
    const task = await setupSync(true);
    try {
      writeFileSync(task.file, readFileSync(task.file, 'utf8').replace('tkrt_valid', 'tkrt_replacement'));
      expect(await task.sync()).toBe(6);
      expect(task.rotations()).toBe(0);
      expect(task.api.requests).toEqual([]);
      expect(task.outbox.list()[0]?.delivery.parked).toBe('scope');
    } finally { task.close(); }
  });

  it('keeps exit 3 on repeated auth deferral', async () => {
    const task = await setupSync(false);
    try {
      expect(await task.sync()).toBe(3);
      expect(await task.sync()).toBe(3);
      expect(task.outbox.list()).toHaveLength(1);
    } finally { task.close(); }
  });

  it('returns exit 8 while the delivery stripe is held', async () => {
    const task = await setupSync(false);
    const release = task.outbox.tryLock(hookDestination(task.origin, 'acme'));
    try {
      expect(release).not.toBeNull();
      expect(await task.sync()).toBe(8);
      expect(task.outbox.list()).toHaveLength(1);
    } finally { release?.(); task.close(); }
  });
});

describe('independent hook deliveries', () => {
  const admit = (h: Harness, session: string, extra: Extra = {}) => runHook({
    outboxDir: h.outboxDir, budgetMs: 1200, harness: 'claude-code', event: 'SessionStart', flush: false, origin: extra.origin,
  }, deps(h, { session_id: session, source: 'startup' }, downFetch, extra));

  it('repeats the sessions directory barrier before clearing a visible pending admission', async () => {
    const h = setup(join(root, 'absent'));
    await admit(h, 'visible');
    const outbox = openHookOutbox(h.outboxDir);
    const [queued] = outbox.list();
    if (!queued) throw new Error('Missing admission');
    const after = outbox.readState(queued.entry);
    outbox.checkpoint(queued, { ...queued.delivery, pending: { before: hookDigest(JSON.stringify(emptyHookSessionState())), after } });
    const sessions = statSync(join(h.outboxDir, 'sessions')).ino;
    const { fsyncSync: sync } = await vi.importActual<{ fsyncSync: typeof fsyncSync }>('node:fs');
    const barriers: string[] = [];
    let failing = true;
    vi.mocked(fsyncSync).mockImplementation((fd) => {
      const stat = fstatSync(fd);
      if (stat.isDirectory()) barriers.push(stat.ino === sessions ? 'sessions' : 'entries');
      if (stat.ino === sessions && failing) throw new Error('session sync failed');
      sync(fd);
    });
    try {
      expect.soft(() => outbox.writeState(queued.entry, after)).toThrow('session sync failed');
      outbox.recover();
      expect.soft(outbox.list()[0]?.delivery.pending).toMatchObject({ after });
      failing = false;
      outbox.recover();
      expect(outbox.list()[0]?.delivery.pending).toBeNull();
      expect(barriers).toEqual(['sessions', 'sessions', 'sessions', 'entries']);
    } finally { vi.mocked(fsyncSync).mockReset(); }
  });

  it.each(['unreadable', 'diverged'])('isolates a %s pending session during recovery, admission and inspection', async (failure) => {
    const h = setup(join(root, 'absent'));
    await admit(h, 'damaged');
    const o = openHookOutbox(h.outboxDir);
    const [item] = o.list();
    if (!item) throw new Error('Missing admission');
    const after = o.readState(item.entry);
    const other = 'http://other.test';
    const cfg = { ...config, profiles: { ...config.profiles, [other]: { tenant: 'acme', token: 'other' } } };
    const sessions = join(h.outboxDir, 'sessions');
    const path = join(sessions, readdirSync(sessions)[0] ?? '');
    await admit(h, 'healthy', { origin: other, config: cfg });
    o.checkpoint(item, { ...item.delivery, pending: { before: hookDigest(JSON.stringify(emptyHookSessionState())), after } });
    const damage = failure === 'unreadable' ? '{' : JSON.stringify({ ...after, lastSequence: after.lastSequence + 1 });
    writeFileSync(path, damage);
    const original = readFileSync(join(h.outboxDir, 'entries', `${item.id}.v3`));
    const server = fakeServer();
    const result = await flushHookQueue({ outboxDir: h.outboxDir, budgetMs: 1200 }, deps(h, {}, server.fetchImpl, { config: cfg }));
    expect(result).toMatchObject({ flushed: 1, failure: 'internal' });
    expect(server.requests.map(({ origin }) => origin)).toEqual([other, other]);
    expect(inspectOutbox(h.outboxDir)).toMatchObject({ total: 1, blocked: 1, pending: 0, items: [{ reason: 'session' }] });
    expect(await admit(h, 'unrelated')).toMatchObject({ queued: true });
    expect(await admit(h, 'damaged')).toMatchObject({ action: 'skipped', queued: false });
    expect(readFileSync(path, 'utf8')).toBe(damage);
    expect(readFileSync(join(h.outboxDir, 'entries', `${item.id}.v3`))).toEqual(original);
  });

  it('uses the replacement WorkLog and never rolls it back on late acknowledgement', async () => {
    const h = setup(join(root, 'absent'));
    const server = fakeServer();
    const o = openHookOutbox(h.outboxDir);
    const session = scope('recreated');
    const binding = () => o.readState(session).logs[hookLogKey(null, null)];
    const payload = { session_id: 'recreated' };
    await hook(h, 'claude-code', 'SessionStart', { ...payload, source: 'startup' }, server.fetchImpl);
    const old = binding()?.workLogId;
    const deny: typeof fetch = (input, init) => init?.method === 'POST' ? Promise.resolve(problem('forbidden')) : server.fetchImpl(input, init);
    await hook(h, 'claude-code', 'PostToolUse', { ...payload, tool_name: 'mcp__taskoid__task_get', tool_use_id: 'call' }, deny);
    const [delayed] = o.list();
    if (!delayed) throw new Error('Missing delayed event');
    server.logs.clear();
    h.clock.now += 100;
    await hook(h, 'claude-code', 'Interrupt', payload, server.fetchImpl);
    const current = encodePublicId('wl', server.logs.get('acme|claude-code|recreated|') ?? '');
    expect(current).not.toBe(old);
    expect(binding()).toMatchObject({ workLogId: current, workLogSequence: h.clock.now });
    const replay = { id: delayed.id, origin: ORIGIN, workspace: 'acme' };
    expect(await flushHookQueue({ outboxDir: h.outboxDir, budgetMs: 1200, replay }, deps(h, {}, server.fetchImpl))).toMatchObject({ flushed: 1 });
    expect(binding()?.workLogId).toBe(current);
    await hook(h, 'claude-code', 'SubagentStart', { ...payload, agent_id: 'child' }, server.fetchImpl);
    expect(server.requests.filter((r) => r.method === 'PUT').at(-1)?.body['parentWorkLogId']).toBe(current);
  });

  it('publishes the confirmed parent before its event is accepted', async () => {
    const h = setup(join(root, 'absent'));
    const server = fakeServer();
    const deny: typeof fetch = (input, init) => init?.method === 'POST' ? Promise.resolve(problem('forbidden')) : server.fetchImpl(input, init);
    await hook(h, 'claude-code', 'SessionStart', { session_id: 'parent', source: 'startup' }, deny);
    const parent = encodePublicId('wl', server.logs.get('acme|claude-code|parent|') ?? '');
    await hook(h, 'claude-code', 'SubagentStart', { session_id: 'parent', agent_id: 'child' }, server.fetchImpl);
    expect(server.requests.filter((r) => r.method === 'PUT').map((r) => r.body['parentWorkLogId'])).toEqual([undefined, parent]);
    expect(inspectOutbox(h.outboxDir)).toMatchObject({ total: 1, parked: 1 });
  });

  it('keeps unsent work on its admitted profile', async () => {
    const h = setup(join(root, 'absent'));
    await admit(h, 'bound');
    const server = fakeServer();
    const next = { ...config, profiles: { [ORIGIN]: { token: 'other', tenant: 'acme' } } };
    const request = { outboxDir: h.outboxDir, budgetMs: 1200 };
    expect(await flushHookQueue(request, deps(h, {}, server.fetchImpl, { config: next }))).toMatchObject({ flushed: 0, failure: 'conflict' });
    const [item] = inspectOutbox(h.outboxDir).items;
    expect(item).toMatchObject({ stage: 'plan', reason: 'scope' });
    const replay = { id: item?.id ?? '', origin: ORIGIN, workspace: 'acme' };
    await flushHookQueue({ ...request, replay }, deps(h, {}, server.fetchImpl, { config: next }));
    expect(server.requests).toEqual([]);
    expect(await flushHookQueue({ ...request, replay }, deps(h, {}, server.fetchImpl))).toMatchObject({ flushed: 1 });
  });

  it('retains older plans without admission evidence for explicit review', async () => {
    const h = setup(join(root, 'absent'));
    await admit(h, 'unbound');
    const o = openHookOutbox(h.outboxDir);
    const [queued] = o.list();
    if (!queued) throw new Error('Missing admission');
    o.checkpoint(queued, { ...queued.delivery, stage: { kind: 'plan' } });
    const server = fakeServer();
    await flushHookQueue({ outboxDir: h.outboxDir, budgetMs: 1200 }, deps(h, {}, server.fetchImpl));
    expect(inspectOutbox(h.outboxDir)).toMatchObject({ parked: 1, items: [{ reason: 'legacy' }] });
    expect(server.requests).toEqual([]);
  });

  it('starts HTTP before preparing every destination and rotates the first destination', async () => {
    const h = setup(join(root, 'absent'));
    await admit(h, 'fair');
    const [seed] = openHookOutbox(h.outboxDir).list();
    if (!seed) throw new Error('Missing seed');
    for (let i = 1; i < 32; i++) {
      const sequence = seed.entry.sequence + i;
      const entry = { ...seed.entry, key: `entry-${String(i)}`, workspace: `w-${String(i)}`, sequence, upsert: { ...seed.entry.upsert, localSequence: sequence } };
      const id = hookDigest(entry.key);
      writeFileSync(join(h.outboxDir, 'entries', `${id}.v3`), JSON.stringify(diskRecord({ ...seed, entry, id })));
    }
    const first = async () => {
      h.clock.monotonicStep = 40;
      h.clock.now += 10_000;
      const calls: (string | null)[] = [];
      const fetchImpl: typeof fetch = async (_input, init) => {
        calls.push(new Headers(init?.headers).get('x-tenant'));
        return new Response('busy', { status: 503 });
      };
      await flushHookQueue({ outboxDir: h.outboxDir, budgetMs: 1000 }, deps(h, {}, fetchImpl));
      expect(calls.length).toBeGreaterThan(0);
      return calls[0];
    };
    expect(await first()).not.toBe(await first());
  });
});

describe('delivery checkpoints', () => {
  it.each([23, 24, 25])('resumes a confirmed PUT after %i hours without repeating it', async (hours) => {
    const harness = setup();
    const server = fakeServer();
    let puts = 0;
    const resumed: typeof fetch = (input, init) => {
      if (init?.method === 'PUT' && ++puts > 1 && hours >= 24) return Promise.resolve(retained());
      return server.fetchImpl(input, init);
    };
    const interrupt: typeof fetch = (input, init) => init?.method === 'POST' ? downFetch(input, init) : resumed(input, init);
    const payload = { session_id: 'resume', source: 'startup' };
    expect(await hook(harness, 'claude-code', 'SessionStart', payload, interrupt)).toMatchObject({ pending: 1 });
    harness.clock.now += hours * 3_600_000;
    expect(await hook(harness, 'claude-code', 'SessionStart', payload, resumed)).toMatchObject({ queued: false, pending: 0, flushed: 1, dropped: 0 });
    expect(puts).toBe(1);
    expect(server.requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  const retained = () => json(409, toProblem({ code: 'conflict', message: 'no', details: { reason: 'idempotency_receipt_retained' } }, { instance: '/x', requestId: 'r' }), 'application/problem+json');

  it.each([23, 24, 25])('keeps an unconfirmed PUT recoverable after %i hours', async (hours) => {
    const harness = setup();
    const server = fakeServer();
    const lost: typeof fetch = async (input, init) => {
      const answer = await server.fetchImpl(input, init);
      if (init?.method === 'PUT') throw new TypeError('lost response');
      return answer;
    };
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'lost', source: 'startup' }, lost);
    harness.clock.now += hours * 3_600_000;
    const resumed: typeof fetch = (input, init) => init?.method === 'PUT' && hours >= 24 ? Promise.resolve(retained()) : server.fetchImpl(input, init);
    const result = await flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, {}, resumed));
    expect(result).toMatchObject({ flushed: hours < 24 ? 1 : 0, dropped: 0 });
    expect(openHookOutbox(harness.outboxDir).list()).toHaveLength(hours < 24 ? 0 : 1);
    expect(server.requests.filter(({ method }) => method === 'POST')).toHaveLength(hours < 24 ? 1 : 0);
    if (hours < 24) return;
    const inventory = inspectOutbox(harness.outboxDir);
    expect(inventory).toMatchObject({ parked: 1, pending: 0, items: [{ stage: 'upsert', reason: 'uncertain' }] });
    const id = inventory.items[0]?.id ?? '';
    const confirmLog = encodePublicId('wl', server.logs.get('acme|claude-code|lost|') ?? '') ?? '';
    const replay = (workspace: string) => flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200,
      replay: { id, origin: ORIGIN, workspace, confirmLog } }, deps(harness, {}, server.fetchImpl));
    expect(await replay('beta')).toMatchObject({ flushed: 0, failure: 'not_found' });
    expect(await replay('acme')).toMatchObject({ flushed: 1 });
    expect(await replay('acme')).toMatchObject({ flushed: 0, failure: 'not_found' });
    expect(server.requests.map(({ method }) => method)).toEqual(['PUT', 'GET', 'POST']);
    expect(server.requests.at(-1)?.headers['idempotency-key']).toBe(`${id}:event`);
    expect(inspectOutbox(harness.outboxDir).total).toBe(0);
  });

  it('retains the confirmed ID if the budget ends just after PUT', async () => {
    const harness = setup(join(root, 'absent'));
    const server = fakeServer();
    const stopAfterPut: typeof fetch = async (input, init) => {
      const answer = await server.fetchImpl(input, init);
      if (init?.method === 'PUT') harness.clock.monotonic += 1200;
      return answer;
    };
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'stop', source: 'startup' }, stopAfterPut);
    expect(inspectOutbox(harness.outboxDir)).toMatchObject({ pending: 1, items: [{ stage: 'event' }] });
    expect(server.requests.map(({ method }) => method)).toEqual(['PUT']);
    harness.clock.now += 25 * 3_600_000;
    await flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, {}, server.fetchImpl));
    expect(server.requests.map(({ method }) => method)).toEqual(['PUT', 'POST']);
    expect(inspectOutbox(harness.outboxDir).total).toBe(0);
  });

  it('refuses a preview or mismatched event response as proof of delivery', async () => {
    for (const preview of [true, false]) {
      const harness = setup(join(root, 'absent'));
      const server = fakeServer();
      const altered: typeof fetch = async (input, init) => {
        const answer = await server.fetchImpl(input, init);
        if (init?.method !== 'POST') return answer;
        const { data } = z.object({ data: bodySchema }).parse(await answer.json());
        const event = { ...bodySchema.parse(data['event']), sourceEventId: 'different' };
        return json(200, { ok: true, data: preview ? { dryRun: true, result: data } : { ...data, event } });
      };
      await hook(harness, 'codex', 'Interrupt', { session_id: 'not-acknowledged' }, altered);
      expect(inspectOutbox(harness.outboxDir)).toMatchObject({ total: 1, items: [{ stage: 'event' }] });
    }
  });

  it('replays a rejected event only, after the operator corrects access', async () => {
    const harness = setup();
    const server = fakeServer();
    const rejectEvent: typeof fetch = (input, init) => init?.method === 'POST' ? Promise.resolve(problem('forbidden')) : server.fetchImpl(input, init);
    const payload = { session_id: 'private-name', source: 'startup' };
    await hook(harness, 'claude-code', 'SessionStart', payload, rejectEvent);
    const inventory = inspectOutbox(harness.outboxDir);
    expect(JSON.stringify(inventory)).not.toContain('private-name');
    expect(inventory).toMatchObject({ parked: 1, items: [{ stage: 'event', reason: 'rejected', status: 403 }] });
    harness.clock.now += 35 * 86_400_000;
    expect(await hook(harness, 'claude-code', 'SessionStart', payload, server.fetchImpl)).toMatchObject({ queued: false, pending: 1 });
    const replay = { id: inventory.items[0]?.id ?? '', origin: ORIGIN, workspace: 'acme' };
    expect(await flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200, replay }, deps(harness, {}, server.fetchImpl))).toMatchObject({ flushed: 1 });
    expect(server.requests.map(({ method }) => method)).toEqual(['PUT', 'POST']);
    expect(await hook(harness, 'claude-code', 'SessionStart', payload, server.fetchImpl)).toMatchObject({ queued: false, pending: 0 });
  });

  it('parks an actual retained receipt without retrying the PUT, even before local expiry', async () => {
    const harness = setup();
    const server = fakeServer();
    const rejectPut: typeof fetch = (input, init) => init?.method === 'PUT' ? Promise.resolve(retained()) : server.fetchImpl(input, init);
    await hook(harness, 'codex', 'Interrupt', { session_id: 'late' }, rejectPut);
    const inventory = inspectOutbox(harness.outboxDir);
    expect(inventory).toMatchObject({ parked: 1, items: [{ stage: 'upsert', reason: 'retained', status: 409 }] });
    const replay = { id: inventory.items[0]?.id ?? '', origin: ORIGIN, workspace: 'acme' };
    expect(await flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200, replay }, deps(harness, {}, server.fetchImpl))).toMatchObject({ failure: 'conflict' });
    expect(server.requests).toEqual([]);
    expect(inspectOutbox(harness.outboxDir)).toEqual(inventory);
  });

  it('retries a lost POST response with the same event identity and accepts the matching duplicate', async () => {
    const harness = setup();
    const server = fakeServer();
    const events = new Map<string, Response>();
    const lost: typeof fetch = async (input, init) => {
      if (init?.method !== 'POST') return server.fetchImpl(input, init);
      const key = new Headers(init.headers).get('idempotency-key') ?? '';
      const prior = events.get(key);
      if (prior === undefined) {
        events.set(key, await server.fetchImpl(input, init));
        throw new TypeError('lost event receipt');
      }
      const { data } = z.object({ data: bodySchema }).parse(await prior.json());
      return json(200, { ok: true, data: { ...data, duplicate: true } });
    };
    const payload = { session_id: 'lost-event', source: 'startup' };
    expect(await hook(harness, 'claude-code', 'SessionStart', payload, lost)).toMatchObject({ pending: 1 });
    harness.clock.now += 25 * 3_600_000;
    expect(await hook(harness, 'claude-code', 'SessionStart', payload, lost)).toMatchObject({ queued: false, flushed: 1, pending: 0 });
    expect(events.size).toBe(1);
    expect(server.requests.map(({ method }) => method)).toEqual(['PUT', 'POST']);
  });

  it('does not silently send an ambiguous mutation with a new credential', async () => {
    const harness = setup();
    const server = fakeServer();
    const lost: typeof fetch = (input, init) => init?.method === 'PUT' ? downFetch(input, init) : server.fetchImpl(input, init);
    await hook(harness, 'codex', 'Interrupt', { session_id: 'binding' }, lost);
    harness.clock.now += 5000;
    const replacement = { ...config, profiles: { [ORIGIN]: { token: 'different', tenant: 'acme' } } };
    await flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, {}, server.fetchImpl, { config: replacement }));
    expect(inspectOutbox(harness.outboxDir)).toMatchObject({ parked: 1, items: [{ reason: 'uncertain' }] });
    expect(server.requests).toEqual([]);
  });

  it.each([400, 403, 404, 409, 410, 412, 413, 422])('parks HTTP %i without discarding the payload', async (status) => {
    const harness = setup();
    const rejected = () => Promise.resolve(status === 409 ? retained() : new Response('', { status }));
    const result = await hook(harness, 'codex', 'Interrupt', { session_id: 'park' }, rejected);
    expect(result).toMatchObject({ queued: true, dropped: 0, pending: 1 });
    const server = fakeServer();
    await flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, {}, server.fetchImpl));
    expect(server.requests).toEqual([]);
    expect(openHookOutbox(harness.outboxDir).list()).toHaveLength(1);
  });
});

describe('runHook offline', () => {
  it('exits within the budget when the server hangs, keeps the entry private, and the next hook flushes it', async () => {
    const harness = setup();
    const requestTimeouts = requestTimeoutsExpiringAtOnce();
    const offline = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'off-1', source: 'startup' }, hangingFetch);
    expect(requestTimeouts.mock.calls).toEqual([[800]]);
    requestTimeouts.mockRestore();
    expect(offline).toMatchObject({ action: 'recorded', queued: true, flushed: 0, pending: 1 });
    expect(offline.output?.hookSpecificOutput.additionalContext).toContain('Taskoid unreachable: 1 update(s) queued offline');
    expect(JSON.stringify(offline.output)).not.toContain('decision');
    const entries = join(harness.outboxDir, 'entries');
    const [file = ''] = readdirSync(entries);
    expect(statSync(join(entries, file)).mode & 0o777).toBe(0o600);
    expect(statSync(entries).mode & 0o777).toBe(0o700);
    expect(statSync(harness.outboxDir).mode & 0o777).toBe(0o700);

    const down = await hook(harness, 'claude-code', 'PostToolUse', { session_id: 'off-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1' }, downFetch);
    expect(down).toMatchObject({ queued: true, flushed: 0, pending: 2 });

    const server = fakeServer();
    harness.clock.now += 3_000;
    const online = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'off-1', source: 'resume' }, server.fetchImpl);
    expect(online).toMatchObject({ flushed: 3, dropped: 0, pending: 0 });
    expect(online.output?.hookSpecificOutput.additionalContext).toMatch(/^Taskoid WorkLog: wl_/u);
    expect(server.requests.filter((request) => request.path.endsWith('/events')).map((request) => request.body['eventName']))
      .toEqual(['session.started', 'tool.receipt', 'session.started']);
    const upserts = server.requests.filter((request) => request.method === 'PUT');
    expect(upserts[0]?.body).toMatchObject({ host: 'test-host', startedAt: expect.any(String), installationId: openHookOutbox(harness.outboxDir).installationId });
    expect(upserts[0]?.headers).toMatchObject({ authorization: 'Bearer tok', 'taskoid-source': 'hook', 'x-tenant': 'acme' });
    expect(readdirSync(entries)).toEqual([]);
  });

  it.each([
    { spentMs: 0, requestTimeoutMs: 800 },
    { spentMs: 399.5, requestTimeoutMs: 800 },
    { spentMs: 400.5, requestTimeoutMs: 799 },
    { spentMs: 900, requestTimeoutMs: 300 },
    { spentMs: 1199.5, requestTimeoutMs: 1 },
  ])('cuts a hanging request at $requestTimeoutMs ms when $spentMs ms of a 1200 ms budget are gone', async ({ spentMs, requestTimeoutMs }) => {
    const harness = setup();
    const requestTimeouts = requestTimeoutsExpiringAtOnce();
    const offline = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'cut-1', source: 'startup' }, hangingFetch, {
      loadConfig: () => {
        harness.clock.monotonic += spentMs;
        return config;
      },
    });
    expect(requestTimeouts.mock.calls).toEqual([[requestTimeoutMs]]);
    expect(offline).toMatchObject({ action: 'recorded', queued: true, flushed: 0, pending: 1 });
  });

  it('queues without sending once the whole budget is gone', async () => {
    const harness = setup();
    const server = fakeServer();
    const requestTimeouts = vi.spyOn(AbortSignal, 'timeout');
    const late = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'late-1', source: 'startup' }, server.fetchImpl, {
      loadConfig: () => {
        harness.clock.monotonic += 1200;
        return config;
      },
    });
    expect(late).toMatchObject({ action: 'recorded', queued: true, flushed: 0, pending: 1 });
    expect(requestTimeouts).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
  });

  it('keeps a rejected entry parked', async () => {
    for (const code of ['conflict', 'forbidden', 'not_found'] as const) {
      const harness = setup();
      const result = await hook(harness, 'codex', 'Interrupt', { session_id: `cx-${code}` }, () => Promise.resolve(problem(code)));
      expect(result).toMatchObject({ queued: true, flushed: 0, dropped: 0, pending: 1 });
    }
  });

  it('sends within a short budget measured by a fractional clock', async () => {
    const harness = setup();
    const server = fakeServer();
    const result = await runHook(
      { harness: 'codex', event: 'Interrupt', outboxDir: harness.outboxDir, budgetMs: 500.5 },
      { ...deps(harness, { cwd: harness.cwd, session_id: 'fr-1' }, server.fetchImpl), monotonic: () => 0.25 },
    );
    expect(result).toMatchObject({ flushed: 1, pending: 0 });
  });

  it('defers a destination on 401 until the credential changes', async () => {
    const harness = setup();
    const first = await hook(harness, 'codex', 'Interrupt', { session_id: 'au-1' }, () => Promise.resolve(problem('unauthorized')));
    expect(first).toMatchObject({ queued: true, flushed: 0, dropped: 0, pending: 1 });
    const server = fakeServer();
    harness.clock.now += 600_000;
    const same = await hook(harness, 'codex', 'Interrupt', { session_id: 'au-2' }, server.fetchImpl);
    expect(same).toMatchObject({ queued: true, flushed: 0, pending: 2 });
    expect(server.requests).toHaveLength(0);
    const rotated: CliConfig = { ...config, profiles: { [ORIGIN]: { token: 'tok-2', tenant: 'acme' } } };
    const after = await hook(harness, 'codex', 'Interrupt', { session_id: 'au-3' }, server.fetchImpl, { config: rotated });
    expect(after).toMatchObject({ flushed: 1, pending: 2 });
    expect(inspectOutbox(harness.outboxDir)).toMatchObject({ parked: 2, items: [{ reason: 'scope' }, { reason: 'scope' }] });
    expect(server.requests.every((request) => request.headers['authorization'] === 'Bearer tok-2')).toBe(true);
  });

  it('sends the OAuth access token and resumes a deferred destination once a CLI command has refreshed it', async () => {
    const harness = setup();
    const oauthProfile = (accessToken: string): CliConfig => ({ ...config, profiles: { [ORIGIN]: { token: null, tenant: 'acme', oauth: {
      accessToken, refreshToken: 'tkrt_refresh', expiresAt: '2026-12-07T10:10:00.000Z', clientId: 'taskoid-cli', issuer: ORIGIN, resource: ORIGIN,
      scopes: ['tasks:read'], tokenEndpoint: `${ORIGIN}/oauth/token`, revocationEndpoint: null,
    } } } });
    const stale = await hook(harness, 'codex', 'Interrupt', { session_id: 'oa-1' }, () => Promise.resolve(problem('unauthorized')), { config: oauthProfile('tkat_old') });
    expect(stale).toMatchObject({ queued: true, flushed: 0, pending: 1 });
    const server = fakeServer();
    const after = await hook(harness, 'codex', 'Interrupt', { session_id: 'oa-2' }, server.fetchImpl, { config: oauthProfile('tkat_new') });
    expect(after).toMatchObject({ flushed: 2, pending: 0 });
    expect(server.requests.every((request) => request.headers['authorization'] === 'Bearer tkat_new')).toBe(true);
  });

  it.each([
    ['a non-JSON 502', () => new Response('<html>bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })],
    ['a 429 problem', () => problem('rate_limited')],
    ['a plain-text 503', () => new Response('maintenance', { status: 503 })],
  ])('backs the destination off after %s and retries it later', async (_label, answer) => {
    const harness = setup();
    const failing: typeof fetch = () => Promise.resolve(answer());
    const first = await hook(harness, 'codex', 'Interrupt', { session_id: 'bo-1' }, failing);
    expect(first).toMatchObject({ queued: true, flushed: 0, dropped: 0, pending: 1 });
    expect(openHookOutbox(harness.outboxDir).readDestination(hookDestination(ORIGIN, 'acme'))).toEqual({ failures: 1, retryAt: harness.clock.now + 2_000 });
    const server = fakeServer();
    harness.clock.now += 1_000;
    expect(await hook(harness, 'codex', 'Interrupt', { session_id: 'bo-2' }, server.fetchImpl)).toMatchObject({ flushed: 0, pending: 2 });
    expect(server.requests).toHaveLength(0);
    harness.clock.now += 1_500;
    expect(await hook(harness, 'codex', 'Interrupt', { session_id: 'bo-3' }, server.fetchImpl)).toMatchObject({ flushed: 3, pending: 0 });
    expect(openHookOutbox(harness.outboxDir).readDestination(hookDestination(ORIGIN, 'acme'))).toEqual({ failures: 0 });
  });

  it('keeps an entry queued and backs off on a plain HTTP 408', async () => {
    const harness = setup(join(root, 'absent'));
    await vi.mocked(fsyncSync).withImplementation(() => undefined, async () => {
      const first = await hook(harness, 'codex', 'Interrupt', { session_id: 'rt-1' }, () => Promise.resolve(new Response('timeout', { status: 408 })));
      expect(first).toMatchObject({ queued: true, flushed: 0, dropped: 0, pending: 1 });
      expect(entryTexts(harness)).toHaveLength(1);
      expect(openHookOutbox(harness.outboxDir).readDestination(hookDestination(ORIGIN, 'acme'))).toEqual({ failures: 1, retryAt: harness.clock.now + 2_000 });
      const server = fakeServer();
      const flush = () => flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, {}, server.fetchImpl));
      harness.clock.now += 1_999;
      expect(await flush()).toMatchObject({ flushed: 0, failure: 'unavailable' });
      expect(server.requests).toEqual([]);
      harness.clock.now += 1;
      expect(await flush()).toMatchObject({ flushed: 1 });
      expect(entryTexts(harness)).toHaveLength(0);
    });
  });

  it('quarantines a queued entry with a lone surrogate and still flushes the next one for the same destination', async () => {
    const harness = setup();
    await hook(harness, 'codex', 'Interrupt', { session_id: 'ls-1' }, downFetch);
    const entries = join(harness.outboxDir, 'entries');
    const [healthy = ''] = readdirSync(entries);
    const template = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(entries, healthy), 'utf8')));
    writeFileSync(join(entries, 'corrupt.json'), JSON.stringify({ ...template, key: 'corrupt', sequence: 1, nativeSessionId: '\uD800' }));
    expect(readdirSync(entries)).toHaveLength(2);
    const server = fakeServer();
    harness.clock.now += 3_000;
    const result = await hook(harness, 'codex', 'Interrupt', { session_id: 'ls-2' }, server.fetchImpl);
    expect(result).toMatchObject({ flushed: 2, pending: 0 });
    expect(readdirSync(entries)).toEqual(['corrupt.json']);
    expect(server.requests.some((request) => request.path.includes('%ED') || request.path.includes('%EF%BF%BD'))).toBe(false);
  });

  it('flushes another destination without waiting for a busy destination', async () => {
    const harness = setup();
    await hook(harness, 'claude-code', 'PostToolUse', { session_id: 'fa-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1' }, downFetch);
    await hook(harness, 'claude-code', 'PostToolUse', { session_id: 'fa-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-2' }, downFetch);
    harness.clock.now += 3_000;
    const release = openHookOutbox(harness.outboxDir).tryLock(hookDestination(ORIGIN, 'acme'));
    expect(release).not.toBeNull();
    const server = fakeServer();
    const other = await hook(harness, 'claude-code', 'Interrupt', { session_id: 'fa-2' }, server.fetchImpl, { workspace: 'beta' });
    expect(other).toMatchObject({ flushed: 1, pending: 0 });
    expect(server.requests.every((request) => request.path.includes('fa-2') || !request.path.includes('fa-1'))).toBe(true);
    release?.();
    const owner = await hook(harness, 'claude-code', 'PostToolUse', { session_id: 'fa-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-3' }, server.fetchImpl);
    expect(owner).toMatchObject({ flushed: 3, pending: 0 });
    const events = server.requests.filter((request) => request.path.endsWith('/events')).map((request) => String(request.body['sourceEventId']));
    expect(events[0]).toMatch(/^hook:session\.interrupted:/u);
    expect(events.slice(1)).toEqual(['hook:tool.receipt:e0:tool:tu-1', 'hook:tool.receipt:e0:tool:tu-2', 'hook:tool.receipt:e0:tool:tu-3']);
  });

  it('refuses admission at 1000 parked records without evicting even auth-deferred work', async () => {
    const harness = setup();
    const denied = () => Promise.resolve(problem('forbidden'));
    await hook(harness, 'codex', 'Interrupt', { session_id: 'cap-0' }, denied);
    const outbox = openHookOutbox(harness.outboxDir);
    const [seed] = outbox.list();
    if (seed === undefined) throw new Error('Missing parked entry');
    const entries = join(harness.outboxDir, 'entries');
    const path = join(entries, `${seed.id}.v3`);
    const original = readFileSync(path);
    for (let index = 1; index < 1000; index += 1) {
      const key = `${seed.entry.key}#${String(index)}`;
      writeFileSync(join(entries, `${hookDigest(key)}.v3`), JSON.stringify({ ...seed.entry, version: 3, delivery: seed.delivery, key }));
    }
    expect(inspectOutbox(harness.outboxDir)).toMatchObject({ parked: 1000, full: true, blocked: 0 });
    outbox.writeDestination(hookDestination(ORIGIN, 'acme'), { authFingerprint: 'old-credential', failures: 0 });
    expect(outbox.enqueue(seed.entry)).toBe('duplicate');
    const full = await hook(harness, 'codex', 'Interrupt', { session_id: 'cap-1' }, denied);
    expect(full).toMatchObject({ action: 'skipped', reason: 'outbox-full', queued: false });
    expect(outbox.readState(scope('cap-1', 'acme', 'codex'))).toEqual(emptyHookSessionState());
    expect(readFileSync(path)).toEqual(original);
    expect(readdirSync(entries)).toHaveLength(1000);
  }, 20_000);

  it('reserves one remaining slot across concurrent sessions, including unreadable records', async () => {
    const harness = setup();
    const outbox = openHookOutbox(harness.outboxDir);
    const entries = join(harness.outboxDir, 'entries');
    for (let i = 0; i < 999; i++) writeFileSync(join(entries, `${String(i)}.json`), '{');
    const results = await Promise.all(['one', 'two'].map((session_id) => hook(harness, 'codex', 'Interrupt', { session_id }, downFetch)));
    expect(results.filter((item) => item.queued)).toHaveLength(1);
    expect(results.filter((item) => item.reason === 'outbox-full')).toHaveLength(1);
    expect(outbox.list()).toHaveLength(1);
    expect(inspectOutbox(harness.outboxDir)).toMatchObject({ total: 1000, blocked: 999, full: true });
  }, 20_000);

  it('keeps a legacy file untouched until explicit event-only confirmation', async () => {
    const harness = setup();
    const server = fakeServer();
    const lost: typeof fetch = async (input, init) => {
      const response = await server.fetchImpl(input, init);
      if (init?.method === 'PUT') throw new TypeError('lost');
      return response;
    };
    await hook(harness, 'codex', 'Interrupt', { session_id: 'old' }, lost);
    const [queued] = openHookOutbox(harness.outboxDir).list();
    if (!queued) throw new Error('Missing hook');
    const entries = join(harness.outboxDir, 'entries');
    const legacy = join(entries, `${queued.id}.json`);
    writeFileSync(legacy, JSON.stringify(queued.entry));
    rmSync(join(entries, `${queued.id}.v3`));
    harness.clock.now += 5000;
    const request = { outboxDir: harness.outboxDir, budgetMs: 1200 };
    await flushHookQueue(request, deps(harness, {}, server.fetchImpl));
    expect(inspectOutbox(harness.outboxDir)).toMatchObject({ parked: 1, items: [{ reason: 'legacy' }] });
    expect(readFileSync(legacy, 'utf8')).toBe(JSON.stringify(queued.entry));
    const confirmLog = encodePublicId('wl', server.logs.get('acme|codex|old|') ?? '') ?? '';
    const replay = { id: queued.id, origin: ORIGIN, workspace: 'acme', confirmLog };
    expect(await flushHookQueue({ ...request, replay }, deps(harness, {}, server.fetchImpl))).toMatchObject({ flushed: 1 });
    expect(readdirSync(entries)).toEqual([]);
    expect(server.requests.map(({ method }) => method)).toEqual(['PUT', 'GET', 'POST']);
  });

  it('never queues a prompt, an error message or a secret', async () => {
    const harness = setup();
    await hook(harness, 'claude-code', 'UserPromptSubmit', { session_id: 'sec-1', prompt: 'use sk-live-SECRET1 for WEB-1' }, downFetch);
    await hook(harness, 'claude-code', 'StopFailure', { session_id: 'sec-1', error: { type: 'rate_limit_error', message: 'key sk-live-SECRET2 rejected' }, status: 429 }, downFetch);
    await hook(harness, 'claude-code', 'PostToolUseFailure', { session_id: 'sec-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-s', error: 'password=SECRET3 for ann@example.com' }, downFetch);
    await hook(harness, 'codex', 'PostModelRequest', { session_id: 'sec-2', status: 'failed', error: 'Bearer SECRET4' }, downFetch);
    const texts = entryTexts(harness);
    expect(texts).toHaveLength(3);
    for (const text of texts) expect(text).not.toMatch(/SECRET|ann@example\.com|WEB-1/u);
    expect(texts.join('\n')).toContain('"category":"rate_limit"');
  });
});

describe('runHook events', () => {
  it('prints nothing on Stop and debounces it', async () => {
    const harness = setup(join(root, 'absent'));
    const server = fakeServer();
    const first = await hook(harness, 'claude-code', 'Stop', { session_id: 'st-1' }, server.fetchImpl);
    expect(first).toMatchObject({ queued: true, flushed: 1, output: null });
    harness.clock.now += 10_000;
    const debounced = await hook(harness, 'claude-code', 'Stop', { session_id: 'st-1' }, server.fetchImpl);
    expect(debounced).toMatchObject({ queued: false, flushed: 0, output: null });
    const active = await hook(harness, 'claude-code', 'Stop', { session_id: 'st-2', stop_hook_active: true }, server.fetchImpl);
    expect(active).toMatchObject({ queued: false, output: null });
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0]?.body).not.toHaveProperty('state');
  });

  it('dedupes a replay before and after the flush', async () => {
    const offline = setup(join(root, 'absent'));
    await hook(offline, 'codex', 'Interrupt', { session_id: 'rp-1', turn_id: 't-1' }, downFetch);
    const replay = await hook(offline, 'codex', 'Interrupt', { session_id: 'rp-1', turn_id: 't-1' }, downFetch);
    expect(replay).toMatchObject({ queued: false, pending: 1 });
    offline.clock.now += 3_000;
    const sent = fakeServer();
    await hook(offline, 'codex', 'SessionStart', { session_id: 'rp-1' }, sent.fetchImpl);
    const afterSend = await hook(offline, 'codex', 'Interrupt', { session_id: 'rp-1', turn_id: 't-1' }, sent.fetchImpl);
    expect(afterSend).toMatchObject({ queued: false, flushed: 0 });
    expect(sent.requests.filter((request) => request.body['state'] === 'interrupted')).toHaveLength(1);
  });

  it('dedupes a replayed end offline and after a flush and records a resumed lifecycle again', async () => {
    const harness = setup();
    const end = { session_id: 'se-1', reason: 'exit' };
    const subagentStop = { session_id: 'se-1', agent_id: 'agent-1', agent_type: 'Explore' };
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'se-1', source: 'startup' }, downFetch);
    await hook(harness, 'claude-code', 'SubagentStart', { session_id: 'se-1', agent_id: 'agent-1', agent_type: 'Explore' }, downFetch);
    await hook(harness, 'claude-code', 'SubagentStop', subagentStop, downFetch);
    await hook(harness, 'claude-code', 'SessionEnd', end, downFetch);
    expect(await hook(harness, 'claude-code', 'SessionEnd', end, downFetch)).toMatchObject({ queued: false, pending: 4 });
    expect(await hook(harness, 'claude-code', 'SubagentStop', subagentStop, downFetch)).toMatchObject({ queued: false, pending: 4 });

    harness.clock.now += 3_000;
    const server = fakeServer();
    await hook(harness, 'claude-code', 'PostToolUse', { session_id: 'se-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-9' }, server.fetchImpl);
    expect(await hook(harness, 'claude-code', 'SessionEnd', end, server.fetchImpl)).toMatchObject({ queued: false, flushed: 0, pending: 0 });
    expect(await hook(harness, 'claude-code', 'SubagentStop', subagentStop, server.fetchImpl)).toMatchObject({ queued: false, flushed: 0 });
    const eventNames = () => server.requests.filter((request) => request.path.endsWith('/events')).map((request) => request.body['eventName']);
    expect(eventNames().filter((name) => name === 'session.ended')).toHaveLength(1);
    expect(eventNames().filter((name) => name === 'subagent.stopped')).toHaveLength(1);

    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'se-1', source: 'resume' }, server.fetchImpl);
    expect(await hook(harness, 'claude-code', 'SessionEnd', end, server.fetchImpl)).toMatchObject({ queued: true, flushed: 1 });
    const ended = server.requests.filter((request) => request.body['eventName'] === 'session.ended').map((request) => request.body['sourceEventId']);
    expect(ended).toHaveLength(2);
    expect(new Set(ended).size).toBe(2);
  });

  it('never reopens a WorkLog for a resume run id replayed while its first delivery is still queued offline', async () => {
    const harness = setup();
    const end = { session_id: 'rr-1', thread_id: 'rr-1', reason: 'exit' };
    const resume = { session_id: 'rr-1', thread_id: 'rr-1', source: 'resume', run_id: 'r2' };
    await hook(harness, 'codex', 'SessionStart', { session_id: 'rr-1', thread_id: 'rr-1', source: 'startup' }, downFetch);
    await hook(harness, 'codex', 'SessionEnd', end, downFetch);
    expect(await hook(harness, 'codex', 'SessionStart', resume, downFetch)).toMatchObject({ queued: true, pending: 3 });
    await hook(harness, 'codex', 'SessionEnd', end, downFetch);
    expect(await hook(harness, 'codex', 'SessionStart', resume, downFetch)).toMatchObject({ queued: false, pending: 4 });
    expect(await hook(harness, 'codex', 'SessionEnd', end, downFetch)).toMatchObject({ queued: false, pending: 4 });

    harness.clock.now += 3_000;
    const server = fakeServer();
    expect(await hook(harness, 'codex', 'SessionStart', resume, server.fetchImpl)).toMatchObject({ queued: false, flushed: 4, pending: 0 });
    const events = server.requests.filter((request) => request.path.endsWith('/events')).map((request) => request.body['sourceEventId']);
    expect(events).toEqual([
      expect.stringMatching(/^hook:session\.started:e0:digest:[0-9a-f]+$/u), expect.stringMatching(/^hook:session\.ended:e0:digest:[0-9a-f]+$/u),
      'hook:session.started:e1:run:r2', expect.stringMatching(/^hook:session\.ended:e1:digest:[0-9a-f]+$/u),
    ]);
    expect(openHookOutbox(harness.outboxDir).readState(scope('rr-1', 'acme', 'codex')).logs).toMatchObject({ 'rr-1|': { epoch: 1, closed: true } });
  });

  it('never reopens a WorkLog for a resume run id replayed after a later run opened the next epoch', async () => {
    const harness = setup();
    const server = fakeServer();
    const end = { session_id: 'rx-1', thread_id: 'rx-1', reason: 'exit' };
    const resume = (runId: string) => ({ session_id: 'rx-1', thread_id: 'rx-1', source: 'resume', run_id: runId });
    await hook(harness, 'codex', 'SessionStart', { session_id: 'rx-1', thread_id: 'rx-1', source: 'startup' }, server.fetchImpl);
    await hook(harness, 'codex', 'SessionEnd', end, server.fetchImpl);
    await hook(harness, 'codex', 'SessionStart', resume('r2'), server.fetchImpl);
    await hook(harness, 'codex', 'SessionEnd', end, server.fetchImpl);
    await hook(harness, 'codex', 'SessionStart', resume('r3'), server.fetchImpl);
    await hook(harness, 'codex', 'SessionEnd', end, server.fetchImpl);
    const before = server.requests.length;
    expect(await hook(harness, 'codex', 'SessionStart', resume('r2'), server.fetchImpl)).toMatchObject({ queued: false, flushed: 0, pending: 0 });
    expect(await hook(harness, 'codex', 'SessionEnd', end, server.fetchImpl)).toMatchObject({ queued: false, flushed: 0 });
    expect(server.requests).toHaveLength(before);
    const started = server.requests.filter((request) => request.body['eventName'] === 'session.started').map((request) => request.body['sourceEventId']);
    expect(started.slice(1)).toEqual(['hook:session.started:e1:run:r2', 'hook:session.started:e2:run:r3']);
    expect(openHookOutbox(harness.outboxDir).readState(scope('rx-1', 'acme', 'codex')).logs).toMatchObject({ 'rx-1|': { epoch: 2, closed: true, seenRunIds: ['r2', 'r3'] } });
  });

  it('never sends the prompt and prints context only when the task reference changes', async () => {
    const harness = setup();
    const server = fakeServer();
    const prompt = 'Please fix WEB-7 with the secret plan';
    const first = await hook(harness, 'claude-code', 'UserPromptSubmit', { session_id: 'up-1', prompt }, server.fetchImpl);
    expect(first.output?.hookSpecificOutput).toEqual({
      hookEventName: 'UserPromptSubmit',
      additionalContext: 'Taskoid task reference(s) in this prompt: WEB-7.\nLink them to this session with: taskoid worklog link-task <worklog> <ref>',
    });
    const same = await hook(harness, 'claude-code', 'UserPromptSubmit', { session_id: 'up-1', prompt: 'WEB-7 again' }, server.fetchImpl);
    expect(same.output).toBeNull();
    const changed = await hook(harness, 'claude-code', 'UserPromptSubmit', { session_id: 'up-1', prompt: 'now OPS-2' }, server.fetchImpl);
    expect(changed.output?.hookSpecificOutput.additionalContext).toContain('OPS-2');
    expect(JSON.stringify(server.requests)).not.toContain('secret plan');
    expect(server.requests).toHaveLength(0);
  });

  it('creates a child WorkLog linked to its parent for a subagent', async () => {
    const harness = setup();
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SubagentStart', { session_id: 'sa-1', agent_id: 'agent-7', agent_type: 'Explore' }, server.fetchImpl);
    expect(result).toMatchObject({ flushed: 1, pending: 0 });
    const [parent, child] = server.requests.filter((request) => request.method === 'PUT');
    expect(parent?.body).not.toHaveProperty('agentId');
    expect(child?.body).toMatchObject({ agentId: 'agent-7', agentType: 'Explore', state: 'active' });
    expect(child?.body['parentWorkLogId']).toBe(encodePublicId('wl', server.logs.get('acme|claude-code|sa-1|') ?? ''));
    await hook(harness, 'claude-code', 'SubagentStop', { session_id: 'sa-1', agent_id: 'agent-7' }, server.fetchImpl);
    const stop = server.requests.filter((request) => request.method === 'PUT').at(-1);
    expect(stop?.body).toMatchObject({ agentId: 'agent-7', state: 'ended', parentWorkLogId: child?.body['parentWorkLogId'] });
  });

  it('marks a Codex interrupt and records Antigravity identity', async () => {
    const harness = setup();
    const server = fakeServer();
    await hook(harness, 'codex', 'interrupt', { session_id: 'cx-9', thread_id: 'th-1' }, server.fetchImpl);
    expect(server.requests[0]?.path).toBe('/api/v1/worklogs/by-session/codex/cx-9');
    expect(server.requests[0]?.body).toMatchObject({ state: 'interrupted', nativeThreadId: 'th-1', provider: 'codex' });

    const workspaceRoot = fresh('antigravity');
    await runHook({ harness: 'antigravity', event: 'SessionStart', outboxDir: harness.outboxDir, budgetMs: 1200 },
      deps(harness, { conversationId: 'conv-1', workspaceRoot }, server.fetchImpl));
    const upsert = server.requests.find((request) => request.path === '/api/v1/worklogs/by-session/antigravity/conv-1');
    expect(upsert?.body).toMatchObject({ repoRoot: workspaceRoot, provider: 'antigravity' });
  });

  it('ignores an unknown harness, an unknown event and a payload without a session', async () => {
    const harness = setup();
    const server = fakeServer();
    expect((await hook(harness, 'cursor', 'Stop', { session_id: 's' }, server.fetchImpl)).action).toBe('ignored');
    expect((await hook(harness, 'codex', 'PreToolUse', { session_id: 's' }, server.fetchImpl)).action).toBe('ignored');
    expect((await hook(harness, 'codex', 'Stop', {}, server.fetchImpl)).action).toBe('ignored');
    expect(server.requests).toHaveLength(0);
  });
});

describe('runHook across the dedupe key upgrade', () => {
  const tool = (sessionId: string) => ({ session_id: sessionId, tool_name: 'mcp__taskoid__task_get', tool_use_id: 'tu-1' });
  const legacyFor = (outboxDir: string, sessionId: string) => legacyHookDedupeKey({
    destination: hookDestination(ORIGIN, 'acme'), installationId: openHookOutbox(outboxDir).installationId, harness: 'claude-code', nativeSessionId: sessionId,
    threadId: null, agentId: null, event: 'PostToolUse', sourceId: 'tu-1', epoch: 0,
  });

  it('dedupes a replayed PostToolUse whose pre-upgrade key was already sent', async () => {
    const harness = setup();
    openHookOutbox(harness.outboxDir).writeState(scope('up-1'), { ...emptyHookSessionState(), sentKeys: [legacyFor(harness.outboxDir, 'up-1')] });
    const server = fakeServer();
    expect(await hook(harness, 'claude-code', 'PostToolUse', tool('up-1'), server.fetchImpl)).toMatchObject({ queued: false, pending: 0 });
    expect(server.requests.filter((request) => request.path.endsWith('/events'))).toEqual([]);
    expect(readdirSync(join(harness.outboxDir, 'entries'))).toEqual([]);
  });

  it('refuses to queue a PostToolUse offline while its pre-upgrade entry is still pending', async () => {
    const harness = setup();
    expect(await hook(harness, 'claude-code', 'PostToolUse', tool('up-2'), downFetch)).toMatchObject({ queued: true, pending: 1 });
    const entries = join(harness.outboxDir, 'entries');
    const [name = ''] = readdirSync(entries);
    const legacy = legacyFor(harness.outboxDir, 'up-2');
    const queued = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(entries, name), 'utf8')));
    rmSync(join(entries, name));
    writeFileSync(join(entries, `${hookDigest(legacy)}.v3`), JSON.stringify({ ...queued, key: legacy }), { mode: 0o600 });
    openHookOutbox(harness.outboxDir).writeState(scope('up-2'), emptyHookSessionState());
    expect(openHookOutbox(harness.outboxDir).list().map(({ entry }) => entry.key)).toEqual([legacy]);
    expect(await hook(harness, 'claude-code', 'PostToolUse', tool('up-2'), downFetch)).toMatchObject({ queued: false, pending: 1 });
    expect(readdirSync(entries)).toEqual([`${hookDigest(legacy)}.v3`]);
  });

  it('queues, lists intact and dedupes an event whose raw key would exceed 4096 characters', async () => {
    const origin = 'https://taskoid.example';
    const longConfig: CliConfig = { version: 2, currentOrigin: origin, profiles: { [origin]: { token: 'tok', tenant: 'acme' } } };
    const harness = setup();
    const payload = { session_id: 's', tool_name: 'mcp__taskoid__task_get', tool_use_id: '漢'.repeat(444) };
    expect(await hook(harness, 'claude-code', 'PostToolUse', payload, downFetch, { config: longConfig })).toMatchObject({ queued: true, pending: 1 });
    const listed = openHookOutbox(harness.outboxDir).list();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.entry).toMatchObject({ origin, workspace: 'acme', nativeSessionId: 's', event: 'PostToolUse' });
    expect(listed[0]?.entry.key).toMatch(/^h:[0-9a-f]{64}$/u);
    expect(readdirSync(join(harness.outboxDir, 'entries'))).toHaveLength(1);
    expect(await hook(harness, 'claude-code', 'PostToolUse', payload, downFetch, { config: longConfig })).toMatchObject({ queued: false, pending: 1 });
    expect(openHookOutbox(harness.outboxDir).list()).toHaveLength(1);
  });

  const DAY_MS = 86_400_000;
  const entriesOf = (harness: Harness) => join(harness.outboxDir, 'entries');
  const legacyKeyOf = (harness: Harness, sessionId: string, event: HookEvent, sourceId: string, epoch: number, agentId: string | null = null) => legacyHookDedupeKey({
    destination: hookDestination(ORIGIN, 'acme'), installationId: openHookOutbox(harness.outboxDir).installationId, harness: 'claude-code', nativeSessionId: sessionId,
    threadId: null, agentId, event, sourceId, epoch,
  });
  const digestOf = (harness: Harness, payload: Record<string, unknown>) => hookPayloadDigest({ cwd: harness.cwd, ...payload });
  const preUpgradeState = (harness: Harness, sessionId: string, sentKeys: string[], agentId: string | null = null) => {
    openHookOutbox(harness.outboxDir).writeState(scope(sessionId), { ...emptyHookSessionState(), sentKeys, logs: { [hookLogKey(null, agentId)]: { epoch: 1 } } });
  };
  const queueAs = async (harness: Harness, event: HookEvent, payload: Record<string, unknown>, legacy: string) => {
    openHookOutbox(harness.outboxDir);
    const before = new Set(readdirSync(entriesOf(harness)));
    await hook(harness, 'claude-code', event, payload, downFetch);
    const name = readdirSync(entriesOf(harness)).find((candidate) => !before.has(candidate)) ?? '';
    const queued = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(entriesOf(harness), name), 'utf8')));
    rmSync(join(entriesOf(harness), name));
    writeFileSync(join(entriesOf(harness), `${hookDigest(legacy)}.v3`), JSON.stringify({ ...queued, key: legacy }), { mode: 0o600 });
  };
  const eventsNamed = (server: ReturnType<typeof fakeServer>, name: string) =>
    server.requests.filter((request) => request.path.endsWith('/events') && request.body['eventName'] === name);
  const flushUp = async (harness: Harness, server: ReturnType<typeof fakeServer>) => {
    harness.clock.now += DAY_MS;
    await flushHookQueue({ outboxDir: harness.outboxDir, budgetMs: 1200 }, deps(harness, {}, server.fetchImpl));
  };
  const endings = (sessionId: string) => [
    { start: 'SessionStart', startPayload: { session_id: sessionId, source: 'startup' }, stop: 'SessionEnd', stopPayload: { session_id: sessionId, reason: 'exit' }, agentId: null, name: 'session.ended' },
    { start: 'SubagentStart', startPayload: { session_id: sessionId, agent_id: 'agent-7' }, stop: 'SubagentStop', stopPayload: { session_id: sessionId, agent_id: 'agent-7' }, agentId: 'agent-7', name: 'subagent.stopped' },
  ] as const;
  const sourceOf = (harness: Harness, event: HookEvent, payload: Record<string, unknown>) =>
    (event === 'SubagentStart' || event === 'SubagentStop' ? 'agent-7' : digestOf(harness, payload));

  it('dedupes a SessionEnd or SubagentStop replayed after the upgrade when the pre-upgrade one was sent', async () => {
    for (const ending of endings('pe-1')) {
      const harness = setup();
      preUpgradeState(harness, 'pe-1', [
        legacyKeyOf(harness, 'pe-1', ending.start, sourceOf(harness, ending.start, ending.startPayload), 0, ending.agentId),
        legacyKeyOf(harness, 'pe-1', ending.stop, sourceOf(harness, ending.stop, ending.stopPayload), 0, ending.agentId),
      ], ending.agentId);
      const server = fakeServer();
      expect(await hook(harness, 'claude-code', ending.stop, ending.stopPayload, server.fetchImpl), ending.stop).toMatchObject({ queued: false, pending: 0 });
      expect(eventsNamed(server, ending.name), ending.stop).toEqual([]);
    }
  });

  it('dedupes a SessionEnd or SubagentStop replayed after the upgrade while the pre-upgrade one is still queued', async () => {
    for (const ending of endings('pe-2')) {
      const harness = setup();
      await queueAs(harness, ending.start, ending.startPayload, legacyKeyOf(harness, 'pe-2', ending.start, sourceOf(harness, ending.start, ending.startPayload), 0, ending.agentId));
      await queueAs(harness, ending.stop, ending.stopPayload, legacyKeyOf(harness, 'pe-2', ending.stop, sourceOf(harness, ending.stop, ending.stopPayload), 0, ending.agentId));
      preUpgradeState(harness, 'pe-2', [], ending.agentId);
      expect(await hook(harness, 'claude-code', ending.stop, ending.stopPayload, downFetch), ending.stop).toMatchObject({ queued: false, pending: 2 });
      const server = fakeServer();
      await flushUp(harness, server);
      expect(eventsNamed(server, ending.name), ending.stop).toHaveLength(1);
      expect(await hook(harness, 'claude-code', ending.stop, ending.stopPayload, server.fetchImpl), ending.stop).toMatchObject({ queued: false, pending: 0 });
      expect(eventsNamed(server, ending.name), ending.stop).toHaveLength(1);
      if (ending.stop === 'SessionEnd') {
        const resume = { session_id: 'pe-2', source: 'resume' };
        expect(await hook(harness, 'claude-code', 'SessionStart', resume, server.fetchImpl)).toMatchObject({ queued: true, pending: 0 });
        expect(eventsNamed(server, 'session.started').at(-1)?.body['sourceEventId']).toBe(`hook:session.started:e1:digest:${digestOf(harness, resume)}`);
      }
    }
  });

  it('rejects a startup replayed after the upgrade of an ended session and resumes it into the next epoch', async () => {
    const harness = setup();
    const start = { session_id: 'pe-5', source: 'startup', model: 'claude-opus-5-5' };
    const end = { session_id: 'pe-5', reason: 'exit' };
    const resume = { session_id: 'pe-5', source: 'resume' };
    preUpgradeState(harness, 'pe-5', [legacyKeyOf(harness, 'pe-5', 'SessionStart', digestOf(harness, start), 0), legacyKeyOf(harness, 'pe-5', 'SessionEnd', digestOf(harness, end), 0)]);
    const server = fakeServer();
    const replay = { ...start, model: 'claude-sonnet-5-5' };
    expect(digestOf(harness, replay)).not.toBe(digestOf(harness, start));
    expect(await hook(harness, 'claude-code', 'SessionStart', replay, server.fetchImpl)).toMatchObject({ queued: false, pending: 0 });
    expect(eventsNamed(server, 'session.started')).toEqual([]);
    expect(server.requests.filter((request) => request.method === 'PUT')).toEqual([]);
    expect(await hook(harness, 'claude-code', 'SessionStart', resume, server.fetchImpl)).toMatchObject({ queued: true, pending: 0 });
    expect(eventsNamed(server, 'session.started').map((request) => request.body['sourceEventId'])).toEqual([`hook:session.started:e1:digest:${digestOf(harness, resume)}`]);
    expect(openHookOutbox(harness.outboxDir).readState(scope('pe-5')).logs[hookLogKey(null, null)]).toMatchObject({ epoch: 1, closed: false });
  });

  it('dedupes a SessionEnd replayed after the upgrade when an @-suffixed tool id preceded the pre-upgrade end', async () => {
    const harness = setup();
    const start = { session_id: 'pe-6', source: 'startup' };
    const end = { session_id: 'pe-6', reason: 'exit' };
    preUpgradeState(harness, 'pe-6', [
      legacyKeyOf(harness, 'pe-6', 'SessionStart', digestOf(harness, start), 0), legacyKeyOf(harness, 'pe-6', 'PostToolUse', 'call@1', 0),
      legacyKeyOf(harness, 'pe-6', 'SessionEnd', digestOf(harness, end), 0),
    ]);
    const server = fakeServer();
    expect(await hook(harness, 'claude-code', 'SessionEnd', end, server.fetchImpl)).toMatchObject({ queued: false, pending: 0 });
    expect(eventsNamed(server, 'session.ended')).toEqual([]);
  });

  it('ends a session resumed before the upgrade and reopens it for an identical resume once the resume was sent', async () => {
    const harness = setup();
    const start = { session_id: 'pe-3', source: 'startup' };
    const end = { session_id: 'pe-3', reason: 'exit' };
    const resume = { session_id: 'pe-3', source: 'resume' };
    preUpgradeState(harness, 'pe-3', [
      legacyKeyOf(harness, 'pe-3', 'SessionStart', digestOf(harness, start), 0), legacyKeyOf(harness, 'pe-3', 'SessionEnd', digestOf(harness, end), 0),
      legacyKeyOf(harness, 'pe-3', 'SessionStart', digestOf(harness, resume), 1),
    ]);
    const server = fakeServer();
    expect(await hook(harness, 'claude-code', 'SessionEnd', end, server.fetchImpl)).toMatchObject({ queued: true, pending: 0 });
    expect(eventsNamed(server, 'session.ended').map((request) => request.body['sourceEventId'])).toEqual([`hook:session.ended:e1:digest:${digestOf(harness, end)}`]);
    expect(await hook(harness, 'claude-code', 'SessionStart', resume, server.fetchImpl)).toMatchObject({ queued: true, pending: 0 });
    expect(eventsNamed(server, 'session.started').map((request) => request.body['sourceEventId'])).toEqual([`hook:session.started:e2:digest:${digestOf(harness, resume)}`]);
  });

  it('ends a session resumed before the upgrade while the whole pre-upgrade script is still queued', async () => {
    const harness = setup();
    const start = { session_id: 'pe-4', source: 'startup' };
    const end = { session_id: 'pe-4', reason: 'exit' };
    const resume = { session_id: 'pe-4', source: 'resume' };
    await queueAs(harness, 'SessionStart', start, legacyKeyOf(harness, 'pe-4', 'SessionStart', digestOf(harness, start), 0));
    await queueAs(harness, 'SessionEnd', end, legacyKeyOf(harness, 'pe-4', 'SessionEnd', digestOf(harness, end), 0));
    await queueAs(harness, 'SessionStart', resume, legacyKeyOf(harness, 'pe-4', 'SessionStart', digestOf(harness, resume), 1));
    preUpgradeState(harness, 'pe-4', []);
    expect(await hook(harness, 'claude-code', 'SessionEnd', end, downFetch)).toMatchObject({ queued: true, pending: 4 });
    const server = fakeServer();
    await flushUp(harness, server);
    expect(new Set(eventsNamed(server, 'session.ended').map((request) => request.body['sourceEventId'])).size).toBe(2);
  });

  it('never rewrites the pre-upgrade state of a Codex thread for an end replayed while its pre-upgrade one is still queued', async () => {
    const harness = setup();
    const end = { session_id: 's', thread_id: 'th-2', reason: 'exit' };
    expect(await hook(harness, 'codex', 'SessionEnd', end, downFetch)).toMatchObject({ queued: true, pending: 1 });
    const outbox = openHookOutbox(harness.outboxDir);
    const legacy = legacyHookDedupeKey({
      destination: hookDestination(ORIGIN, 'acme'), installationId: outbox.installationId, harness: 'codex', nativeSessionId: 's',
      threadId: 'th-2', agentId: null, event: 'SessionEnd', sourceId: digestOf(harness, end), epoch: 0,
    });
    const [name = ''] = readdirSync(entriesOf(harness));
    const queued = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(join(entriesOf(harness), name), 'utf8')));
    rmSync(join(entriesOf(harness), name));
    writeFileSync(join(entriesOf(harness), `${hookDigest(legacy)}.v3`), JSON.stringify({ ...queued, key: legacy }), { mode: 0o600 });
    const preUpgrade = { ...emptyHookSessionState(), logs: { [hookLogKey('th-2', null)]: { epoch: 1 } } };
    outbox.writeState(scope('s', 'acme', 'codex'), preUpgrade);
    expect(await hook(harness, 'codex', 'SessionEnd', end, downFetch)).toMatchObject({ queued: false, pending: 1 });
    expect(openHookOutbox(harness.outboxDir).readState(scope('s', 'acme', 'codex'))).toEqual(preUpgrade);
  });

  it('dedupes a tool receipt and keeps the epoch open for a resumed session whose end and resume keys 64 receipts evicted', async () => {
    const harness = setup();
    const calls = Array.from({ length: 64 }, (_, index) => `call-${String(index)}`);
    preUpgradeState(harness, 'ev-1', calls.map((call) => legacyKeyOf(harness, 'ev-1', 'PostToolUse', call, 1)));
    const server = fakeServer();
    const replay = { session_id: 'ev-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: 'call-63' };
    expect(await hook(harness, 'claude-code', 'PostToolUse', replay, server.fetchImpl)).toMatchObject({ queued: false, pending: 0 });
    expect(server.requests).toEqual([]);
    expect(await hook(harness, 'claude-code', 'Stop', { session_id: 'ev-1' }, server.fetchImpl)).toMatchObject({ queued: true, pending: 0 });
    expect(openHookOutbox(harness.outboxDir).readState(scope('ev-1')).logs[hookLogKey(null, null)]).toMatchObject({ epoch: 1, closed: false });
  });

  it('preserves unparseable bytes at the alias path for inspection', async () => {
    const harness = setup();
    const payload = { session_id: 'cr-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: '漢'.repeat(500) };
    const legacy = legacyKeyOf(harness, 'cr-1', 'PostToolUse', payload.tool_use_id, 0);
    expect(legacy.length).toBeGreaterThan(4096);
    await queueAs(harness, 'PostToolUse', payload, legacy);
    openHookOutbox(harness.outboxDir).writeState(scope('cr-1'), emptyHookSessionState());
    expect(await hook(harness, 'claude-code', 'PostToolUse', payload, downFetch)).toMatchObject({ queued: false });
    expect(readdirSync(entriesOf(harness))).toEqual([`${hookDigest(legacy)}.v3`]);
  });
});

describe('runHook state and keying', () => {
  it('skips the hook when another process holds the session state too long', async () => {
    const harness = setup();
    const outbox = openHookOutbox(harness.outboxDir);
    const release = outbox.tryLock('metadata');
    harness.clock.monotonicStep = 50;
    const busy = await hook(harness, 'claude-code', 'Interrupt', { session_id: 'bz-1' }, downFetch);
    expect(harness.clock.monotonic).toBeGreaterThanOrEqual(500);
    expect(harness.clock.monotonic).toBeLessThan(1000);
    expect(busy).toMatchObject({ action: 'skipped', reason: 'busy', queued: false });
    expect(outbox.list()).toEqual([]);
    release?.();
    harness.clock.monotonicStep = 0;
    expect(await hook(harness, 'claude-code', 'Interrupt', { session_id: 'bz-1' }, downFetch)).toMatchObject({ action: 'recorded', queued: true });
  });

  it('gives concurrent hooks of one session distinct rising sequences', async () => {
    const harness = setup();
    const runs = await Promise.all(Array.from({ length: 6 }, (_, index) =>
      hook(harness, 'claude-code', 'PostToolUse', { session_id: 'cc-1', tool_name: 'mcp__taskoid__task_get', tool_use_id: `tu-${String(index)}` }, downFetch)));
    expect(runs.every((run) => run.queued)).toBe(true);
    const outbox = openHookOutbox(harness.outboxDir);
    const sequences = outbox.list().map(({ entry }) => entry.sequence);
    expect(new Set(sequences).size).toBe(6);
    expect(outbox.readState(scope('cc-1')).lastSequence).toBe(Math.max(...sequences));
  });

  it('keeps the same session id apart in two workspaces', async () => {
    const harness = setup();
    const server = fakeServer();
    const acme = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'ws-1' }, server.fetchImpl);
    const beta = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'ws-1' }, server.fetchImpl, { env: { TASKOID_WORKSPACE: 'beta' } });
    expect(acme).toMatchObject({ queued: true, flushed: 1 });
    expect(beta).toMatchObject({ queued: true, flushed: 1 });
    const upserts = server.requests.filter((request) => request.method === 'PUT');
    expect(upserts.map((request) => request.headers['x-tenant'])).toEqual(['acme', 'beta']);
    const acmeId = /wl_\S+/u.exec(acme.output?.hookSpecificOutput.additionalContext ?? '')?.[0];
    const betaId = /wl_\S+/u.exec(beta.output?.hookSpecificOutput.additionalContext ?? '')?.[0];
    expect(acmeId).toBeDefined();
    expect(betaId).toBeDefined();
    expect(betaId).not.toBe(acmeId);
    const outbox = openHookOutbox(harness.outboxDir);
    expect(outbox.readState(scope('ws-1', 'beta')).logs).not.toEqual(outbox.readState(scope('ws-1', 'acme')).logs);
  });

  it('sends nothing when git cannot read the repository', async () => {
    const cwd = fresh('broken-git');
    writeFileSync(join(cwd, '.git'), 'gitdir: /nonexistent/taskoid-hook-test\n');
    const harness = setup(cwd);
    const server = fakeServer();
    const start = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'g-1' }, server.fetchImpl);
    expect(start).toMatchObject({ action: 'skipped', reason: 'git', queued: false });
    expect(start.output?.hookSpecificOutput.additionalContext).toBe(`Taskoid: nothing recorded, git could not resolve the repository for ${cwd}.`);
    const stop = await hook(harness, 'claude-code', 'Stop', { session_id: 'g-1' }, server.fetchImpl);
    expect(stop).toMatchObject({ action: 'skipped', reason: 'git', output: null });
    expect(server.requests).toHaveLength(0);
    expect(() => readdirSync(harness.outboxDir)).toThrow();
  });
});

describe('runHook target precedence', () => {
  const projectRepo = () => initRepo(fresh('precedence'), { version: 1, workspaceId: 'acme', mode: 'project', projectId: PROJECT });

  it('routes to the repository project when nothing overrides it', async () => {
    const harness = setup(projectRepo());
    const server = fakeServer();
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'pr-0' }, server.fetchImpl, { env: { TASKOID_ORIGIN: ORIGIN } });
    expect(server.requests[0]).toMatchObject({ origin: ORIGIN, headers: { 'x-tenant': 'acme' }, body: { projectId: PROJECT } });
  });

  it('lets the flag beat the environment and leaves an overridden route unrouted', async () => {
    const harness = setup(projectRepo());
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'pr-1' }, server.fetchImpl, {
      origin: 'http://flag.test', env: { TASKOID_ORIGIN: 'http://env.test', TASKOID_API_URL: 'http://api.test' },
    });
    expect(server.requests[0]?.origin).toBe('http://flag.test');
    expect(server.requests[0]?.body).not.toHaveProperty('projectId');
    expect(result.output?.hookSpecificOutput.additionalContext).toContain('Unrouted: the origin or workspace override differs from .taskoid.json');
  });

  it('lets the environment beat .taskoid.json and the profile', async () => {
    const harness = setup(projectRepo());
    const server = fakeServer();
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'pr-2' }, server.fetchImpl, { env: { TASKOID_API_URL: 'http://api.test', TASKOID_TENANT: 'beta' } });
    expect(server.requests[0]).toMatchObject({ origin: 'http://api.test', headers: { 'x-tenant': 'beta' } });
    expect(server.requests[0]?.body).not.toHaveProperty('projectId');
    const workspaceOnly = setup(projectRepo());
    await hook(workspaceOnly, 'claude-code', 'SessionStart', { session_id: 'pr-3' }, server.fetchImpl, { workspace: 'gamma', env: { TASKOID_WORKSPACE: 'beta' } });
    expect(server.requests.at(-1)).toMatchObject({ origin: ORIGIN, headers: { 'x-tenant': 'gamma', authorization: 'Bearer tok' } });
    expect(server.requests.at(-1)?.body).not.toHaveProperty('projectId');
  });

  it('lets .taskoid.json beat the stored profile', async () => {
    const harness = setup(initRepo(fresh('repo-origin'), { version: 1, origin: 'http://repo.test', workspaceId: 'delta', mode: 'project', projectId: PROJECT }));
    const server = fakeServer();
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'pr-4' }, server.fetchImpl);
    expect(server.requests[0]).toMatchObject({ origin: 'http://repo.test', headers: { 'x-tenant': 'delta' }, body: { projectId: PROJECT } });
  });

  it('skips the hook when the winning origin or workspace is invalid', async () => {
    const harness = setup();
    const server = fakeServer();
    expect(await hook(harness, 'claude-code', 'Stop', { session_id: 'pr-5' }, server.fetchImpl, { origin: 'not a url' })).toMatchObject({ action: 'skipped', reason: 'origin' });
    expect(await hook(harness, 'claude-code', 'Stop', { session_id: 'pr-5' }, server.fetchImpl, { env: { TASKOID_WORKSPACE: 'Bad Slug!' } }))
      .toMatchObject({ action: 'skipped', reason: 'workspace' });
    expect(server.requests).toHaveLength(0);
  });
});

describe('runHook routing through .taskoid.json', () => {
  it('does nothing in a declined repository', async () => {
    const repo = initRepo(fresh('declined'), { version: 1, declined: true, askedAt: '2026-12-01T10:00:00.000Z' });
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'd-1' }, server.fetchImpl);
    expect(result).toMatchObject({ action: 'declined', queued: false, output: null });
    expect(server.requests).toHaveLength(0);
    expect(() => readdirSync(harness.outboxDir)).toThrow();
  });

  it('routes a project repository to its project', async () => {
    const repo = initRepo(fresh('project'), { version: 1, workspaceId: 'acme', mode: 'project', projectId: PROJECT, displayName: 'Taskoid' });
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'p-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).toMatchObject({ projectId: PROJECT, repoRoot: repo });
    expect(result.output?.hookSpecificOutput.additionalContext).toContain(`Project: ${PROJECT} (Taskoid).`);
  });

  it('never picks a project in a shared repository and lists the candidates', async () => {
    const repo = initRepo(fresh('shared'), {
      version: 1, workspaceId: 'acme', mode: 'shared', routes: [{ projectId: PROJECT, label: 'Book' }],
    });
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'sh-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).not.toHaveProperty('projectId');
    expect(result.output?.hookSpecificOutput.additionalContext).toContain(`- ${PROJECT} Book`);
  });

  it('records an unmapped repository as unrouted with its path', async () => {
    const repo = initRepo(fresh('unmapped'));
    const harness = setup(repo);
    const server = fakeServer();
    const result = await hook(harness, 'claude-code', 'SessionStart', { session_id: 'u-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).toMatchObject({ repoRoot: repo });
    expect(server.requests[0]?.body).not.toHaveProperty('projectId');
    expect(result.output?.hookSpecificOutput.additionalContext).toContain(`Unrouted: no .taskoid.json for ${repo}.`);
  });

  it('resolves a linked worktree through the main checkout', async () => {
    const main = initRepo(fresh('main'), { version: 1, workspaceId: 'acme', mode: 'project', projectId: PROJECT });
    const worktree = join(fresh('worktrees'), 'feature');
    git(main, 'worktree', 'add', '-q', '-b', 'feature', worktree);
    const harness = setup(realpathSync(worktree));
    const server = fakeServer();
    await hook(harness, 'claude-code', 'SessionStart', { session_id: 'wt-1' }, server.fetchImpl);
    expect(server.requests[0]?.body).toMatchObject({ projectId: PROJECT, repoRoot: main, worktreePath: realpathSync(worktree) });
  });
});

describe('outbox', () => {
  it('defaults to the XDG state directory', () => {
    expect(defaultOutboxDir({ TASKOID_OUTBOX_DIR: '/custom' }, '/home/u')).toBe('/custom');
    expect(defaultOutboxDir({ XDG_STATE_HOME: '/state' }, '/home/u')).toBe('/state/taskoid/outbox');
    expect(defaultOutboxDir({}, '/home/u')).toBe('/home/u/.local/state/taskoid/outbox');
  });

  it('preserves a malformed entry and refuses to reset corrupt session state', () => {
    const outboxDir = join(fresh('corrupt'), 'outbox');
    const outbox = openHookOutbox(outboxDir);
    writeFileSync(join(outboxDir, 'entries', 'broken.json'), '{');
    expect(outbox.list()).toEqual([]);
    expect(readdirSync(join(outboxDir, 'entries'))).toEqual(['broken.json']);
    const codex = scope('x', null, 'codex');
    outbox.writeState(codex, { ...emptyHookSessionState(), lastSequence: 5, sentKeys: ['k'] });
    expect(outbox.readState(codex)).toMatchObject({ lastSequence: 5, sentKeys: ['k'] });
    const [stateFile = ''] = readdirSync(join(outboxDir, 'sessions'));
    expect(statSync(join(outboxDir, 'sessions', stateFile)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(outboxDir, 'sessions', stateFile), 'utf8'))).toMatchObject({ lastSequence: 5 });
    writeFileSync(join(outboxDir, 'sessions', stateFile), '{');
    expect(() => outbox.readState(codex)).toThrow();
    expect(outbox.readState(scope('x', 'acme', 'codex'))).toEqual(emptyHookSessionState());
  });

  it('keeps an entry it cannot read right now', async () => {
    const harness = setup();
    await hook(harness, 'codex', 'Interrupt', { session_id: 'tr-1' }, downFetch);
    const outbox = openHookOutbox(harness.outboxDir);
    const [name = ''] = readdirSync(join(harness.outboxDir, 'entries'));
    const path = join(harness.outboxDir, 'entries', name);
    chmodSync(path, 0o000);
    try {
      expect(outbox.list()).toEqual([]);
      expect(readdirSync(join(harness.outboxDir, 'entries'))).toEqual([name]);
    } finally {
      chmodSync(path, 0o600);
    }
    expect(outbox.list()).toHaveLength(1);
  });

  it('keeps one stable installation id and refuses to replace a corrupt one', () => {
    const outboxDir = join(fresh('installation'), 'outbox');
    const first = openHookOutbox(outboxDir).installationId;
    expect(decodePublicId('ins', first)).not.toBeNull();
    expect(openHookOutbox(outboxDir).installationId).toBe(first);
    expect(statSync(join(outboxDir, 'installation.json')).mode & 0o777).toBe(0o600);
    writeFileSync(join(outboxDir, 'installation.json'), '{');
    expect(() => openHookOutbox(outboxDir)).toThrow('Invalid hook installation');
    expect(readFileSync(join(outboxDir, 'installation.json'), 'utf8')).toBe('{');
  });
});

describe('readProcessStdin', () => {
  it('reads a finished stream and gives up on one that stays open', async () => {
    const done = new PassThrough();
    const reading = readProcessStdin(500, done);
    done.end('{"session_id":"s"}');
    expect(await reading).toBe('{"session_id":"s"}');

    const open = new PassThrough();
    open.write('{"partial":');
    let settled = false;
    const partial = readProcessStdin(50, open).then((text) => {
      settled = true;
      return text;
    });
    await new Promise((resolve) => { setImmediate(resolve); });
    await vi.advanceTimersByTimeAsync(49);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await partial).toBe('{"partial":');
    expect(await readProcessStdin(0, new PassThrough())).toBe('');
  });
});
