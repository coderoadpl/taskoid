import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { API_PATHS, TENANT_HEADER, changesPageSchema, looseEnvelopeSchema } from '@taskoid/contract';
import type { Identity } from '@taskoid/domain';
import type { AuthenticatedUser, ChangeFeed, ChangeRecord } from '#core/index.js';
import { buildApp } from './app.js';
import { LIVE_STREAM_DEFAULTS, type AppDeps, type LiveStreamSettings } from './composition.js';
import { registerLiveRoutes } from './live-routes.js';
import { createStreamGate } from './stream-gate.js';
import { baseDeps } from './testing.js';

const acme = { id: 't-acme', slug: 'acme', name: 'Acme Inc' };
const actorUuid = '018f1234-5678-7000-8000-000000000001';
const projectUuid = '018f1234-5678-7000-8000-0000000000aa';

const change = (seq: number, overrides: Partial<ChangeRecord> = {}): ChangeRecord => ({
  seq: String(seq), entityType: 'task', entityId: `tsk_${seq}`, action: 'task.update',
  at: '2026-11-30T10:00:00.000Z', actorId: actorUuid, actorKind: 'agent', requestId: `req-${seq}`, projectIds: [projectUuid], projectMatch: 'any', taskIds: [], ...overrides,
});

const setup = (settings: Partial<LiveStreamSettings> | null = {}) => {
  const state: {
    user: AuthenticatedUser | null; staff: boolean; role: 'owner' | 'admin'; tenant: typeof acme; rows: ChangeRecord[];
    head: string | null; expired: boolean; failList: boolean; authChecks: number; heads: number; onList: (() => void) | null;
  } = {
    user: { sessionId: 'session-1', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', emailVerified: true },
    staff: true, role: 'owner', tenant: acme, rows: [], head: null, expired: false, failList: false, authChecks: 0, heads: 0, onList: null,
  };
  const changes: ChangeFeed = {
    head: async () => {
      state.heads += 1;
      return state.head ?? state.rows.at(-1)?.seq ?? '0';
    },
    replay: async (_tenantId, after, limit) => {
      if (state.failList) throw new Error('feed down');
      state.onList?.();
      return { head: state.head ?? state.rows.at(-1)?.seq ?? '0', expired: state.expired,
        rows: state.rows.filter((row) => BigInt(row.seq) > BigInt(after)).slice(0, limit) };
    },
  };
  const base = baseDeps();
  const deps: AppDeps = {
    ...base,
    changes,
    liveStream: settings === null ? null : { pollMs: 5, heartbeatMs: 60_000, retryMs: 3000, maxPerIdentity: 6, recheckMs: 0, maxQueuedBytes: 1024 * 1024, ...settings },
    authPort: { getAuthenticatedUser: async () => {
      state.authChecks += 1;
      return state.user;
    } },
    tenants: { ...base.tenants, findBySlug: async (slug) => (slug === acme.slug ? state.tenant : null) },
    tenantAccess: { ...base.tenantAccess, findStaffGrant: async () => (state.staff ? { tenant: state.tenant, staffRole: state.role } : null) },
  };
  const app = buildApp(deps);
  const get = (path: string, headers: Record<string, string> = {}, signal?: AbortSignal) =>
    app.request(path, { headers: { [TENANT_HEADER]: 'acme', ...headers }, ...(signal === undefined ? {} : { signal }) });
  return { state, get };
};

const sse = (response: Response) => {
  const body = response.body;
  if (body === null) throw new Error('stream has no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const until = async (predicate: (text: string) => boolean) => {
    while (!predicate(text)) {
      const chunk = await reader.read();
      if (chunk.done) return false;
      text += decoder.decode(chunk.value);
    }
    return true;
  };
  return { until, end: () => until(() => false), text: () => text, cancel: () => reader.cancel() };
};

describe('GET /api/v1/changes', () => {
  it('maps internal ids to public ids on the wire', async () => {
    const live = setup();
    live.state.rows = [change(1), change(2, { actorId: null, actorKind: null, projectIds: [], entityType: 'label', entityId: 'lbl_2' })];
    const response = await live.get(`${API_PATHS.changes}?since=0&limit=10`);
    expect(response.status).toBe(200);
    const body = looseEnvelopeSchema.parse(await response.json());
    const page = changesPageSchema.parse(body.ok ? body.data : null);
    expect(page.nextSeq).toBe('2');
    expect(page.hasMore).toBe(false);
    expect(page.items[0]?.actorId).toMatch(/^act_/);
    expect(page.items[0]?.projectId).toMatch(/^prj_/);
    expect(page.items[1]).toMatchObject({ actorId: null, projectId: null, entityId: 'lbl_2' });
  });

  it('rejects a malformed cursor and an anonymous caller', async () => {
    const live = setup();
    expect((await live.get(`${API_PATHS.changes}?since=-1`)).status).toBe(400);
    live.state.user = null;
    expect((await live.get(API_PATHS.changes)).status).toBe(401);
  });
});

describe('GET /api/v1/events/stream', () => {
  it('answers 503 where the runtime cannot hold a stream open', async () => {
    const response = await setup(null).get(API_PATHS.eventsStream);
    expect(response.status).toBe(503);
    expect(looseEnvelopeSchema.parse(await response.json())).toMatchObject({ ok: false, code: 'unavailable' });
  });

  it('rejects a malformed since and a malformed Last-Event-ID before opening', async () => {
    const live = setup();
    expect((await live.get(`${API_PATHS.eventsStream}?since=abc`)).status).toBe(400);
    expect((await live.get(API_PATHS.eventsStream, { 'last-event-id': '01' })).status).toBe(400);
    live.state.user = null;
    expect((await live.get(API_PATHS.eventsStream)).status).toBe(401);
  });

  it('opens at the head and streams later changes with their sequence as the event id', async () => {
    const live = setup();
    live.state.rows = [change(1)];
    const response = await live.get(API_PATHS.eventsStream);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const stream = sse(response);
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    expect(stream.text()).toContain('retry: 3000\n');
    expect(stream.text()).toContain('event: ready\nid: 1\ndata: {"seq":"1"}\n\n');
    live.state.rows.push(change(2), change(3));
    expect(await stream.until((text) => text.includes('id: 3\n'))).toBe(true);
    expect(stream.text()).toMatch(/event: change\nid: 2\ndata: \{"seq":"2","entityType":"task","entityId":"tsk_2".*"actorId":"act_[^"]+","actorKind":"agent","requestId":"req-2","projectId":"prj_[^"]+","taskIds":\[\]\}\n\n/);
    expect(stream.text()).not.toContain('id: 1\ndata: {"seq":"1","entityType"');
    await stream.cancel();
  });

  it('resumes after Last-Event-ID, which wins over since', async () => {
    const live = setup();
    live.state.rows = [change(1), change(2), change(3)];
    const stream = sse(await live.get(`${API_PATHS.eventsStream}?since=0`, { 'last-event-id': '2' }));
    expect(await stream.until((text) => text.includes('id: 3\n'))).toBe(true);
    expect(stream.text()).toContain('event: ready\nid: 2\n');
    expect(stream.text()).not.toContain('id: 1\n');
    expect(stream.text()).not.toContain('event: change\nid: 2\n');
    await stream.cancel();
  });

  it('sends reset when the cursor is ahead of the head, on open and later', async () => {
    const live = setup();
    live.state.rows = [change(1), change(2)];
    const stream = sse(await live.get(`${API_PATHS.eventsStream}?since=9`));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    expect(stream.text()).toContain('event: reset\nid: 2\ndata: {"seq":"2"}\n\n');
    expect(stream.text()).toContain('event: ready\nid: 2\n');
    live.state.head = '1';
    expect(await stream.until((text) => text.includes('event: reset\nid: 1\n'))).toBe(true);
    await stream.cancel();
  });

  it('revokes an expired stream without sending a reset after the workspace grant is removed', async () => {
    const live = setup({ recheckMs: 60_000 });
    live.state.rows = [change(1)];
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.onList = () => { live.state.staff = false; };
    live.state.expired = true;
    live.state.rows.push(change(2));
    expect(await stream.end()).toBe(false);
    expect(stream.text().match(/event: \w+/g)).toEqual(['event: ready', 'event: revoked']);
    expect(stream.text()).toContain('event: revoked\ndata: {"reason":"forbidden"}\n\n');
  });

  it('sends one reset at the replacement cursor when retention and a role change coincide', async () => {
    const live = setup({ recheckMs: 60_000 });
    live.state.rows = [change(1)];
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.onList = () => { live.state.role = 'admin'; };
    live.state.expired = true;
    live.state.rows.push(change(2));
    expect(await stream.until((text) => text.includes('event: reset\nid: 2\n'))).toBe(true);
    live.state.expired = false;
    live.state.rows.push(change(3));
    expect(await stream.until((text) => text.includes('event: change\nid: 3\n'))).toBe(true);
    expect(stream.text().match(/event: reset/g)).toHaveLength(1);
    expect(stream.text()).not.toContain('event: change\nid: 2\n');
    await stream.cancel();
  });

  it('writes a heartbeat comment when nothing else was written', async () => {
    const stream = sse(await setup({ heartbeatMs: 0 }).get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes(': heartbeat\n\n'))).toBe(true);
    await stream.cancel();
  });

  it('sends revoked and closes when the session ends', async () => {
    const live = setup();
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.user = null;
    expect(await stream.end()).toBe(false);
    expect(stream.text()).toContain('event: revoked\ndata: {"reason":"unauthorized"}\n\n');
  });

  it('sends revoked and closes when the workspace access is removed', async () => {
    const live = setup();
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.staff = false;
    expect(await stream.end()).toBe(false);
    expect(stream.text()).toContain('event: revoked\ndata: {"reason":"forbidden"}\n\n');
  });

  it('sends revoked when the workspace host now resolves to another tenant', async () => {
    const live = setup();
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.tenant = { ...acme, id: 't-other' };
    expect(await stream.end()).toBe(false);
    expect(stream.text()).toContain('event: revoked\ndata: {"reason":"forbidden"}\n\n');
  });

  it('sends reset at the cursor when the grants change, so the client refetches under the new role', async () => {
    const live = setup();
    live.state.rows = [change(1)];
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.role = 'admin';
    expect(await stream.until((text) => text.includes('event: reset'))).toBe(true);
    expect(stream.text()).toContain('event: reset\nid: 1\ndata: {"seq":"1"}\n\n');
    live.state.rows.push(change(2));
    expect(await stream.until((text) => text.includes('id: 2\n'))).toBe(true);
    expect(stream.text().match(/event: reset/g)).toHaveLength(1);
    await stream.cancel();
  });

  it('re-resolves the identity before it delivers new changes, and idle only once per recheck interval', async () => {
    const live = setup({ recheckMs: 60_000 });
    live.state.rows = [change(1)];
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    const idleFrom = live.state.heads;
    await vi.waitFor(() => expect(live.state.heads).toBeGreaterThan(idleFrom + 3));
    expect(live.state.authChecks).toBe(1);
    live.state.rows.push(change(2), change(3));
    expect(await stream.until((text) => text.includes('id: 3\n'))).toBe(true);
    expect(live.state.authChecks).toBe(2);
    await stream.cancel();
  });

  it('never delivers a change written after the access was removed, at the production intervals', async () => {
    const live = setup(LIVE_STREAM_DEFAULTS);
    live.state.rows = [change(1)];
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.staff = false;
    live.state.rows.push(change(2));
    expect(await stream.end()).toBe(false);
    expect(stream.text()).toContain('event: revoked\ndata: {"reason":"forbidden"}\n\n');
    expect(stream.text()).not.toContain('id: 2\n');
  });

  it('never delivers a page read while the access was being removed', async () => {
    const live = setup();
    live.state.rows = [change(1)];
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.onList = () => {
      live.state.staff = false;
      live.state.rows.push(change(3));
    };
    live.state.rows.push(change(2));
    expect(await stream.end()).toBe(false);
    expect(stream.text()).toContain('event: revoked\ndata: {"reason":"forbidden"}\n\n');
    expect(stream.text()).not.toContain('event: change');
  });

  it('re-reads under the new grants a page read while the grants changed, after the reset', async () => {
    const live = setup({ recheckMs: 60_000 });
    live.state.rows = [change(1)];
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.onList = () => {
      live.state.role = 'admin';
      live.state.onList = null;
    };
    live.state.rows.push(change(2));
    expect(await stream.until((text) => text.includes('id: 2\n'))).toBe(true);
    const text = stream.text();
    expect(text.indexOf('event: reset\nid: 1\n')).toBeGreaterThan(-1);
    expect(text.indexOf('event: reset\nid: 1\n')).toBeLessThan(text.indexOf('event: change\nid: 2\n'));
    expect(text.match(/event: change\nid: 2\n/g)).toHaveLength(1);
    await stream.cancel();
  });

  it('closes a stream whose reader stopped draining once the queue passes the byte cap', async () => {
    const live = setup({ maxQueuedBytes: 600, maxPerIdentity: 1 });
    const response = await live.get(API_PATHS.eventsStream);
    expect(response.status).toBe(200);
    live.state.rows = Array.from({ length: 50 }, (_, index) => change(index + 1));
    await vi.waitFor(async () => {
      const next = await live.get(API_PATHS.eventsStream, {}, AbortSignal.abort());
      expect(next.status).toBe(200);
    });
    const stream = sse(response);
    expect(await stream.end()).toBe(false);
    expect(stream.text()).not.toContain('id: 50\n');
    expect(new TextEncoder().encode(stream.text()).byteLength).toBeLessThan(600 + 400);
  });

  it('closes without a frame when the feed fails', async () => {
    const live = setup();
    const stream = sse(await live.get(API_PATHS.eventsStream));
    expect(await stream.until((text) => text.includes('event: ready'))).toBe(true);
    live.state.failList = true;
    live.state.rows.push(change(1));
    expect(await stream.end()).toBe(false);
    expect(stream.text()).not.toContain('event: revoked');
  });

  it('caps open streams per account and releases a slot on cancel, abort and close', async () => {
    const live = setup({ maxPerIdentity: 1 });
    const first = sse(await live.get(API_PATHS.eventsStream));
    expect(await first.until((text) => text.includes('event: ready'))).toBe(true);
    const refused = await live.get(API_PATHS.eventsStream);
    expect(refused.status).toBe(429);
    expect(looseEnvelopeSchema.parse(await refused.json())).toMatchObject({ ok: false, code: 'rate_limited' });

    await first.cancel();
    await vi.waitFor(async () => {
      const response = await live.get(`${API_PATHS.eventsStream}?since=0`, {}, AbortSignal.abort());
      expect(response.status).toBe(200);
    });

    const aborter = new AbortController();
    await vi.waitFor(async () => expect((await live.get(API_PATHS.eventsStream, {}, aborter.signal)).status).toBe(200));
    aborter.abort();
    await vi.waitFor(async () => {
      const reopened = await live.get(API_PATHS.eventsStream);
      expect(reopened.status).toBe(200);
      live.state.user = null;
      await sse(reopened).end();
    });
    live.state.user = { sessionId: 'session-2', userId: 'user-1', email: 'demo@taskoid.test', name: 'Demo', emailVerified: true };
    await vi.waitFor(async () => {
      const again = await live.get(API_PATHS.eventsStream);
      expect(again.status).toBe(200);
      await sse(again).cancel();
    });
  });
});

const identityOf = (userId: string): Identity => ({
  userId, email: `${userId}@example.test`, name: userId, emailVerified: true,
  tenantId: 't-acme', tenantSlug: 'acme', tenantName: 'Acme', staffRole: 'owner', memberId: null,
});

const gated = (capacity: number, maxPerIdentity = 6) => {
  const feed = { failing: false };
  const deps: AppDeps = {
    ...baseDeps(),
    changes: {
      head: async () => {
        if (feed.failing) throw new Error('feed down');
        return '0';
      },
      replay: async () => ({ head: '0', expired: false, rows: [] }),
    },
    liveStream: { pollMs: 5, heartbeatMs: 60_000, retryMs: 2500, maxPerIdentity, recheckMs: 60_000, maxQueuedBytes: 1024 * 1024 },
  };
  const gate = createStreamGate(capacity);
  const app = new Hono<{ Variables: { identity: Identity; sessionId: string | null } }>();
  app.use(async (c, next) => {
    c.set('identity', identityOf(c.req.header('x-user') ?? 'user-1'));
    c.set('sessionId', null);
    await next();
  });
  app.onError(() => new Response(null, { status: 500 }));
  registerLiveRoutes(app, deps, gate);
  const open = (user = 'user-1', signal?: AbortSignal, query = '') =>
    app.request(`${API_PATHS.eventsStream}${query}`, { headers: { 'x-user': user }, ...(signal === undefined ? {} : { signal }) });
  return { gate, feed, open };
};

const opened = async (response: Response) => {
  expect(response.status).toBe(200);
  const body = response.body;
  if (body === null) throw new Error('stream has no body');
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  while (!text.includes('event: ready')) {
    const chunk = await reader.read();
    if (chunk.done) throw new Error('stream closed before ready');
    text += decoder.decode(chunk.value);
  }
  return {
    cancel: () => reader.cancel(),
    end: async () => {
      while (!(await reader.read()).done);
    },
  };
};

describe('global live stream limit', () => {
  it('opens streams up to the limit and refuses the next with 503 and Retry-After', async () => {
    const live = gated(2);
    const streams = [await opened(await live.open('user-1')), await opened(await live.open('user-2'))];
    expect(live.gate.open).toBe(2);

    const refused = await live.open('user-3');
    expect(refused.status).toBe(503);
    expect(refused.headers.get('retry-after')).toBe('3');
    expect(looseEnvelopeSchema.parse(await refused.json())).toMatchObject({ ok: false, code: 'unavailable' });
    expect(live.gate.open).toBe(2);

    await Promise.all(streams.map((stream) => stream.cancel()));
    await vi.waitFor(() => expect(live.gate.open).toBe(0));
  });

  it('frees the slot as soon as a stream is cancelled', async () => {
    const live = gated(1);
    const first = await opened(await live.open());
    expect((await live.open('user-2')).status).toBe(503);
    await first.cancel();
    await vi.waitFor(() => expect(live.gate.open).toBe(0));
    const second = await opened(await live.open('user-2'));
    expect(live.gate.open).toBe(1);
    await second.cancel();
  });

  it('frees the slot when the client aborts the request', async () => {
    const live = gated(1);
    const aborter = new AbortController();
    await opened(await live.open('user-1', aborter.signal));
    expect(live.gate.open).toBe(1);
    aborter.abort();
    await vi.waitFor(() => expect(live.gate.open).toBe(0));
    expect((await live.open('user-2', AbortSignal.abort())).status).toBe(200);
  });

  it('frees the slot when the feed fails mid-stream', async () => {
    const live = gated(1);
    const stream = await opened(await live.open());
    live.feed.failing = true;
    await stream.end();
    await vi.waitFor(() => expect(live.gate.open).toBe(0));
  });

  it('takes no slot for a request refused before the stream opens', async () => {
    const live = gated(1, 1);
    const held = await opened(await live.open());
    expect((await live.open('user-1')).status).toBe(429);
    expect((await live.open('user-2', undefined, '?since=abc')).status).toBe(400);
    expect(live.gate.open).toBe(1);
    await held.cancel();
    await vi.waitFor(() => expect(live.gate.open).toBe(0));

    live.feed.failing = true;
    expect((await live.open('user-2')).status).toBe(500);
    expect(live.gate.open).toBe(0);
  });
});

describe('createStreamGate', () => {
  it('releases each slot once, however often its release runs', () => {
    const gate = createStreamGate(1);
    const release = gate.tryAcquire();
    expect(gate.tryAcquire()).toBeNull();
    release?.();
    release?.();
    expect(gate.open).toBe(0);
    const next = gate.tryAcquire();
    expect(next).not.toBeNull();
    expect(gate.tryAcquire()).toBeNull();
  });
});
