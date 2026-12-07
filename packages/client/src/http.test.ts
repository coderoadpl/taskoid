import { taskFixture } from '@taskoid/domain/task-fixture.js';
import { taskToWire, taskListItemSchema, taskListItem } from '@taskoid/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodePublicId, type AppError, type Result } from '@taskoid/domain';

import { buildOpenApiDocument, problemSchema, toProblem } from '@taskoid/contract';

import { ApiError, createApiClient, unwrap } from './http.js';
import { collectPages } from './pages.js';

const jsonResponse = (body: unknown, status = 200, contentType = 'application/json'): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': contentType },
  });

afterEach(() => vi.unstubAllGlobals());

describe('createApiClient', () => {
  it('reads me and workspace and patches settings through registered routes', async () => {
    const uuid = '019b0000-0000-7000-8000-000000000001';
    const workspace = { id: encodePublicId('wsp', uuid), slug: 'home', name: 'Home', timezone: 'UTC', weekStart: 1, locale: 'en', createdAt: '2026-11-24T00:00:00.000Z' };
    const me = { user: { id: 'opaque' }, email: 'me@example.test', name: 'Me', emailVerified: false, actor: { id: encodePublicId('act', uuid), kind: 'human', displayName: 'Me' }, workspace, inboxProjectId: encodePublicId('prj', uuid), scopes: [] };
    const requests: string[] = [];
    const client = createApiClient({ baseUrl: '', fetchImpl: async (url, init) => {
      requests.push(`${init?.method} ${String(url)}`);
      return jsonResponse({ ok: true, data: String(url).endsWith('/me') ? me : workspace });
    } });
    expect((await client.currentMe()).ok).toBe(true);
    expect((await client.workspace()).ok).toBe(true);
    expect((await client.updateWorkspace({ locale: 'en' })).ok).toBe(true);
    expect(requests).toEqual(['GET /api/v1/me', 'GET /api/v1/workspaces/current', 'PATCH /api/v1/workspaces/current']);
  });
  it('sends configured attribution on every write without changing read headers', async () => {
    const requests: { method: string | undefined; headers: Headers }[] = [];
    const task = taskToWire(taskFixture());
    const api = createApiClient({
      baseUrl: '',
      writeAttribution: { actor: 'codex', host: 'worker-1', session: 'run/ABC+123' },
      headers: () => ({ 'x-tenant': 'acme' }),
      fetchImpl: async (_url, init) => {
        requests.push({ method: init?.method, headers: new Headers(init?.headers) });
        return jsonResponse({ ok: true, data: init?.method === 'GET' ? { items: [], nextSeq: '0', hasMore: false } : { task } });
      },
    });
    expect((await api.listChanges()).ok).toBe(true);
    expect((await api.addTask({ title: 'One' })).ok).toBe(true);
    expect((await api.addTask({ title: 'Two' })).ok).toBe(true);
    expect(requests.map(({ method, headers }) => [method, ...['x-tenant', 'taskoid-actor', 'taskoid-host', 'taskoid-session'].map((name) => headers.get(name))])).toEqual([
      ['GET', 'acme', null, null, null],
      ['POST', 'acme', 'codex', 'worker-1', 'run/ABC+123'],
      ['POST', 'acme', 'codex', 'worker-1', 'run/ABC+123'],
    ]);
  });
  it('fails validation before fetching when a write has no session', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const api = createApiClient({ baseUrl: '', fetchImpl, writeAttribution: { actor: 'human', host: 'home' } });
    expect(await api.addTask({ title: 'No session' })).toMatchObject({
      ok: false, error: { code: 'validation', status: 400, message: expect.stringContaining('missing or invalid: session') },
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('preserves replay metadata and reads the audit route with a seq cursor', async () => {
    const task = taskToWire(taskFixture());
    const client = createApiClient({ baseUrl: '', fetchImpl: async (url, init) => {
      if (init?.method === 'POST') {
        const response = jsonResponse({ ok: true, data: { task } });
        response.headers.set('Idempotent-Replayed', 'true');
        return response;
      }
      expect(String(url)).toMatch(/^\/api\/v1\/audit(?:\?cursor=seq_z&limit=2)?$/);
      return jsonResponse({ ok: true, data: { items: [], nextCursor: null } });
    } });
    expect(await client.addTask({ title: 'Task' })).toEqual({ ok: true, value: { task }, idempotentReplayed: true });
    expect(await client.listAudit({ cursor: 'seq_z', limit: 2 })).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    expect(await client.listAudit()).toMatchObject({ ok: true });
  });
  it('reads the change feed with since and limit and validates the page', async () => {
    const urls: string[] = [];
    const client = createApiClient({ baseUrl: '', fetchImpl: async (url) => {
      urls.push(String(url));
      return jsonResponse({ ok: true, data: { items: [], nextSeq: urls.length === 1 ? '9' : 'nine', hasMore: false } });
    } });
    expect(await client.listChanges({ since: '4', limit: 50 })).toEqual({ ok: true, value: { items: [], nextSeq: '9', hasMore: false } });
    expect(await client.listChanges()).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(urls).toEqual(['/api/v1/changes?since=4&limit=50', '/api/v1/changes']);
  });
  it('reads and validates the replacement snapshot and decimal cursor', async () => {
    const signal = new AbortController().signal;
    const payload = { seq: '9007199254740993', snapshot: {
      workspace: null, projects: [], statuses: [], sections: [], labels: [], tasks: [taskToWire(taskFixture())],
      epics: [], comments: [], taskRelations: [],
    } };
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValueOnce(jsonResponse({ ok: true, data: payload }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...payload, seq: 4 } }));
    const client = createApiClient({ baseUrl: '', fetchImpl });
    expect(await client.getSyncSnapshot(signal)).toEqual({ ok: true, value: payload });
    expect(fetchImpl).toHaveBeenLastCalledWith('/api/v1/sync/snapshot', expect.objectContaining({ method: 'GET', signal }));
    expect(await client.getSyncSnapshot()).toMatchObject({ ok: false, error: { code: 'internal' } });
  });
  it('reads the raw OpenAPI document with a read tag and forwards cancellation', async () => {
    const document = buildOpenApiDocument('1.2.3');
    const signal = new AbortController().signal;
    const client = createApiClient({ baseUrl: '', fetchImpl: async (url, init) => {
      expect(url).toBe('/api/v1/openapi.json');
      expect(init?.method).toBe('GET');
      expect(init?.signal).toBe(signal);
      return jsonResponse(document);
    } });
    expect(await client.openapi(signal)).toEqual({ ok: true, value: document });
  });

  it.each(['invalid', 'http-error', 'problem'])('rejects %s OpenAPI responses', async (kind) => {
    const problem = toProblem({ code: 'internal', message: 'Unavailable' }, { instance: '/api/v1/openapi.json', requestId: 'req-1' });
    const client = createApiClient({ baseUrl: '', fetchImpl: async () => kind === 'problem'
      ? jsonResponse(problem, 500, 'application/problem+json')
      : jsonResponse(kind === 'invalid' ? { ok: true, data: {} } : buildOpenApiDocument('1.2.3'), kind === 'http-error' ? 500 : 200),
    });
    expect(await client.openapi()).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  it.each(['network', 'non-json', 'invalid-envelope'])('returns an internal problem for %s failures without crypto.randomUUID', async (failure) => {
    vi.stubGlobal('crypto', { randomUUID: undefined });
    const fetchImpl: typeof fetch = async () => {
      if (failure === 'network') throw new TypeError('connection refused');
      if (failure === 'non-json') return new Response('upstream unavailable', { status: 200 });
      return jsonResponse({ unexpected: true });
    };
    const result = await createApiClient({ baseUrl: '', fetchImpl }).health();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(problemSchema.parse(result.error)).toMatchObject({
        code: 'internal', status: 500, instance: '/api/health',
        requestId: expect.stringMatching(/^local-[a-z0-9]+-[a-z0-9]+$/),
      });
      expect(result.error.message).toBe(result.error.detail);
      if (failure === 'non-json') expect(result.error.details).toEqual({ httpStatus: 200 });
    }
  });

  it('sends task creates and lists through the shared contract', async () => {
    const task = taskToWire(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', title: 'First task' }));
    const signal = new AbortController().signal;
    const urls: string[] = [];
    const client = createApiClient({ baseUrl: '', fetchImpl: async (url, init) => {
      urls.push(String(url));
      expect(init?.signal).toBe(signal);
      if (init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({ title: 'First task' });
        return jsonResponse({ ok: true, data: { task } });
      }
      expect(init?.method).toBe('GET');
      return jsonResponse({ ok: true, data: { items: [task], nextCursor: null } });
    } });
    expect(await client.addTask({ title: 'First task' }, signal)).toEqual({ ok: true, value: { task } });
    expect(await client.listTasks({}, signal)).toEqual({ ok: true, value: { items: [taskListItemSchema.parse(task)], nextCursor: null } });
    expect(await client.listTasks({ cursor: 'abc', limit: 2 }, signal)).toMatchObject({ ok: true });
    expect(urls).toEqual(['/api/v1/tasks', '/api/v1/tasks', '/api/v1/tasks?cursor=abc&limit=2']);
  });

  it('iterates every task page through collectPages', async () => {
    const make = (n: number) => taskListItem(taskFixture({ id: `3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a0${n}`, title: `Task ${n}` }));
    const pages: Record<string, { items: ReturnType<typeof make>[]; nextCursor: string | null }> = {
      '/api/v1/tasks?limit=2': { items: [make(1), make(2)], nextCursor: 'p2' },
      '/api/v1/tasks?cursor=p2&limit=2': { items: [make(3)], nextCursor: null },
    };
    const client = createApiClient({ baseUrl: '', fetchImpl: async (url) => jsonResponse({ ok: true, data: pages[String(url)] }) });
    expect(await collectPages((cursor) => client.listTasks({ ...(cursor === undefined ? {} : { cursor }), limit: 2 }))).toEqual({
      ok: true,
      value: { items: [make(1), make(2), make(3)], nextCursor: null },
    });
  });

  it('parses a successful envelope through the route output schema', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('https://api.example.test/api/health');
      expect(init).toMatchObject({ method: 'GET', credentials: 'include' });

      return jsonResponse({
        ok: true,
        data: { status: 'ok', version: '0.1.0', sha: 'deadbeef', database: 'up' },
      });
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.health()).resolves.toEqual({
      ok: true,
      value: { status: 'ok', version: '0.1.0', sha: 'deadbeef', database: 'up' },
    });
  });

  it('returns the contract AppError from a non-2xx envelope', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse(toProblem({ code: 'unauthorized', message: 'Login required' }, { instance: '/api/me', requestId: 'request-1' }), 401, 'application/problem+json');
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.me()).resolves.toEqual({
      ok: false,
      error: { ...toProblem({ code: 'unauthorized', message: 'Login required' }, { instance: '/api/me', requestId: 'request-1' }), message: 'Login required' },
    });
  });

  it('turns malformed envelopes into failures', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ data: { status: 'ok' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.health()).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
  });

  it('turns invalid response data into failures', async () => {
    const fetchImpl: typeof fetch = async () =>
      jsonResponse({ ok: true, data: { status: 'ok', version: '0.1.0', database: 'unknown' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.health()).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal' },
    });
  });

  it('ensureMember posts the input and parses the created flag', async () => {
    const member = {
      id: 'm1',
      tenantId: 'acme',
      userId: null,
      email: 'a@b.com',
      displayName: null,
      tags: [],
      marketingConsents: [],
      externalCustomerIds: [],
      createdAt: '2026-07-10T00:00:00.000Z',
      lastSeenAt: null,
    };
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('/api/members');
      expect(init).toMatchObject({ method: 'POST' });
      return jsonResponse({ ok: true, data: { member, created: true } });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });
    await expect(client.ensureMember({ email: 'a@b.com' })).resolves.toEqual({
      ok: true,
      value: { member, created: true },
    });
  });

  it('exportMember reads the member id from the query string', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      expect(input).toBe('/api/members/export?id=m1');
      return jsonResponse(toProblem({ code: 'not_found', message: 'gone' }, { instance: '/api/members/export', requestId: 'request-2' }), 404, 'application/problem+json');
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });
    await expect(client.exportMember('m1')).resolves.toMatchObject({
      ok: false,
      error: { code: 'not_found' },
    });
  });

  it('maps a network failure to an internal error naming the path', async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError('connection refused');
    };
    const client = createApiClient({ baseUrl: 'https://api.example.test', fetchImpl });

    await expect(client.health()).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal', message: expect.stringContaining('/api/health'), details: { transport: 'network' } },
    });
  });

  it.each([
    [502, 'unavailable'], [503, 'unavailable'], [500, 'internal'], [401, 'unauthorized'], [403, 'forbidden'], [404, 'not_found'],
    [408, 'unavailable'], [409, 'conflict'], [429, 'rate_limited'], [400, 'validation'], [418, 'validation'],
  ] as const)('keeps HTTP %i on a non-JSON error body as %s', async (status, code) => {
    const fetchImpl: typeof fetch = async () =>
      new Response('<html>oops</html>', { status, headers: { 'content-type': 'text/html' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.me()).resolves.toMatchObject({
      ok: false,
      error: { code, status, message: expect.stringContaining(String(status)), details: { httpStatus: status } },
    });
  });

  it.each([[401, 'unauthorized'], [403, 'forbidden']] as const)('keeps a non-JSON HTTP %i from a proxy as %s', async (status, code) => {
    const fetchImpl: typeof fetch = async () => new Response('denied by proxy', { status, headers: { 'content-type': 'text/plain' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.currentMe()).resolves.toMatchObject({
      ok: false,
      error: { code, status, details: { httpStatus: status }, message: `Non-JSON response from /api/v1/me (HTTP ${String(status)})` },
    });
  });

  it.each([[401, 'unauthorized'], [403, 'forbidden'], [502, 'unavailable'], [503, 'unavailable']] as const)(
    'keeps a plain-JSON HTTP %i from a proxy as %s with its status',
    async (status, code) => {
      const fetchImpl: typeof fetch = async () => jsonResponse({ message: 'denied by proxy' }, status);
      const client = createApiClient({ baseUrl: '', fetchImpl });

      await expect(client.currentMe()).resolves.toMatchObject({
        ok: false,
        error: { code, status, details: { httpStatus: status }, message: expect.stringContaining(`HTTP ${String(status)}`) },
      });
      await expect(client.openapi()).resolves.toMatchObject({ ok: false, error: { code, status, details: { httpStatus: status } } });
    },
  );

  it('keeps the HTTP status when a failing problem+json body does not parse as a problem', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ error: 'bad gateway' }, 502, 'application/problem+json');
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.currentMe()).resolves.toMatchObject({ ok: false, error: { code: 'unavailable', status: 502, details: { httpStatus: 502 } } });
  });

  it('maps a body stream that breaks mid-read to a network failure', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"ok":true,'));
        controller.error(new TypeError('socket hang up'));
      },
    });
    const fetchImpl: typeof fetch = async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.currentMe()).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal', message: expect.stringContaining('socket hang up'), details: { transport: 'network' } },
    });
  });

  it('keeps the HTTP status when an error response carries a non-problem JSON body', async () => {
    const client = createApiClient({ baseUrl: '', fetchImpl: async () => jsonResponse({ error: 'nope' }, 429) });

    await expect(client.me()).resolves.toMatchObject({ ok: false, error: { code: 'rate_limited', status: 429 } });
  });

  it('sends a JSON body with content-type on write routes and parses the result', async () => {
    let seen: { method: string | undefined; contentType: string | null; body: unknown } | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('/api/tenants');
      seen = {
        method: init?.method,
        contentType: new Headers(init?.headers).get('content-type'),
        body: init?.body,
      };
      return jsonResponse({
        ok: true,
        data: { tenant: { id: 't-new', slug: 'new-co', name: 'New Co' } },
      });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.createTenant({ slug: 'new-co', name: 'New Co' })).resolves.toEqual({
      ok: true,
      value: { tenant: { id: 't-new', slug: 'new-co', name: 'New Co' } },
    });
    expect(seen).toMatchObject({
      method: 'POST',
      contentType: 'application/json',
      body: JSON.stringify({ slug: 'new-co', name: 'New Co' }),
    });
  });

  it('omits the content-type header on bodiless reads', async () => {
    let contentType: string | null = 'unset';
    const fetchImpl: typeof fetch = async (_input, init) => {
      contentType = new Headers(init?.headers).get('content-type');
      return jsonResponse({ ok: true, data: { tenants: [], canCreateTenant: true } });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await client.listTenants();

    expect(contentType).toBeNull();
  });

  it('resolves listTodos and addTodo through their route schemas', async () => {
    const todo = {
      id: 'todo-1',
      tenantId: 't-acme',
      title: 'Ship it',
      createdBy: 'u1',
      createdAt: '2026-07-03T00:00:00.000Z',
    };
    const fetchImpl: typeof fetch = async (_input, init) =>
      init?.method === 'GET'
        ? jsonResponse({ ok: true, data: { todos: [todo] } })
        : jsonResponse({ ok: true, data: { todo } });
    const client = createApiClient({ baseUrl: '', fetchImpl });

    await expect(client.listTodos()).resolves.toEqual({ ok: true, value: { todos: [todo] } });
    await expect(client.addTodo({ title: 'Ship it' })).resolves.toEqual({ ok: true, value: { todo } });
  });

  it('injects the W3C traceparent header when a trace is active', async () => {
    const traceparent = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';
    let seen: Headers | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      seen = new Headers(init?.headers);
      return jsonResponse({ ok: true, data: { status: 'ok', version: '0.1.0', database: 'up' } });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl, traceparent: () => traceparent });

    await client.health();

    expect(seen?.get('traceparent')).toBe(traceparent);
  });

  it('omits the traceparent header cleanly when no trace is active', async () => {
    let seen: Headers | undefined;
    const fetchImpl: typeof fetch = async (_input, init) => {
      seen = new Headers(init?.headers);
      return jsonResponse({ ok: true, data: { status: 'ok', version: '0.1.0', database: 'up' } });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl, traceparent: () => undefined });

    await client.health();

    expect(seen?.has('traceparent')).toBe(false);
  });

  it('reads the public tenant discovery route by slug', async () => {
    const fetchImpl: typeof fetch = async (input, init) => {
      expect(input).toBe('/api/public/tenants/acme');
      expect(init).toMatchObject({ method: 'GET' });
      return jsonResponse({ ok: true, data: { slug: 'acme', contentVersion: 'abc123' } });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });
    await expect(client.publicTenantDiscovery('acme')).resolves.toEqual({
      ok: true,
      value: { slug: 'acme', contentVersion: 'abc123' },
    });
  });

  it('keys the public profile URL on slug and version', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      expect(input).toBe('/api/public/tenants/acme/v/abc123');
      return jsonResponse({
        ok: true,
        data: { slug: 'acme', displayName: 'Acme Inc', contentVersion: 'abc123' },
      });
    };
    const client = createApiClient({ baseUrl: '', fetchImpl });
    await expect(client.publicTenantProfile('acme', 'abc123')).resolves.toEqual({
      ok: true,
      value: { slug: 'acme', displayName: 'Acme Inc', contentVersion: 'abc123' },
    });
  });
});

describe('unwrap', () => {
  it('returns the value of a successful result', () => {
    const result: Result<string, AppError> = { ok: true, value: 'hello' };
    expect(unwrap(result)).toBe('hello');
  });

  it('throws ApiError carrying the AppError', () => {
    const appError: AppError = { code: 'conflict', message: 'Already exists' };
    const result: Result<string, AppError> = { ok: false, error: appError };

    expect(() => unwrap(result)).toThrow(ApiError);

    try {
      unwrap(result);
      throw new Error('Expected unwrap to throw');
    } catch (error) {
      if (error instanceof ApiError) {
        expect(error.appError).toBe(appError);
        return;
      }

      throw error;
    }
  });
});


describe('typed problem transport', () => {
  const problem = toProblem({ code: 'validation', message: 'Title is invalid', details: { fields: ['title'] } }, {
    instance: '/api/v1/tasks', requestId: 'server-request-42',
  });

  it('preserves code, detail, requestId and details in results and query errors', async () => {
    const client = createApiClient({ baseUrl: '', fetchImpl: async () => jsonResponse(problem, 400, 'Application/Problem+JSON; charset=utf-8') });
    const result = await client.addTask({ title: 'bad' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toEqual({ ...problem, message: problem.detail });
    const error = new ApiError(result.error);
    expect(error.code).toBe('validation');
    expect(error.detail).toBe('Title is invalid');
    expect(error.message).toBe(problem.detail);
    expect(error.requestId).toBe(problem.requestId);
    expect(error.details).toEqual(problem.details);
    expect(() => unwrap(result)).toThrow('Title is invalid');
  });

  it.each([
    { payload: { ...problem, code: 'unknown' }, status: 400, type: 'application/problem+json' },
    { payload: problem, status: 200, type: 'application/problem+json' },
    { payload: problem, status: 500, type: 'application/problem+json' },
    { payload: problem, status: 400, type: 'application/json' },
    { payload: { ok: true, data: {} }, status: 400, type: 'application/json' },
  ])('rejects a malformed or mislabeled problem %#', async ({ payload, status, type }) => {
    const client = createApiClient({ baseUrl: '', fetchImpl: async () => jsonResponse(payload, status, type) });
    expect(await client.me()).toMatchObject({
      ok: false,
      error: { code: status === 400 ? 'validation' : 'internal', status: status === 200 ? 500 : status, requestId: expect.any(String) },
    });
  });
});

it('decodes typed previews and forwards If-Match for all task mutations', async () => {
  const task = taskToWire(taskFixture());
  const preview = { dryRun: true, result: { task }, changes: [], warnings: [] };
  const client = createApiClient({ baseUrl: '', fetchImpl: async (url, init) => {
    expect(String(url)).toContain('?dryRun=true'); expect(new Headers(init?.headers).get('If-Match')).toBe('"1"');
    return jsonResponse({ ok: true, data: preview });
  } });
  expect(await client.updateTask(task.id, { title: 'Preview' }, '"1"', undefined, true)).toMatchObject({ ok: true, value: preview });
  for (const method of ['completeTask', 'cancelTask', 'reopenTask'] as const) expect(await client[method](task.id, {}, '"1"', undefined, true)).toMatchObject({ ok: true, value: preview });
});

it('decodes a stored legacy create replay without changing its saved body', async () => {
  const { parentId, ...legacy } = taskToWire(taskFixture());
  expect(parentId).toBeNull();
  const body = JSON.stringify({ ok: true, data: { task: legacy } });
  const client = createApiClient({ baseUrl: '', fetchImpl: async () => new Response(body, { headers: { 'content-type': 'application/json', 'Idempotent-Replayed': 'true' } }) });
  expect(await client.addTask({ title: 'Legacy' })).toMatchObject({ ok: true, idempotentReplayed: true, value: { task: { parentId: null } } });
  expect(body).not.toContain('parentId');
});

it('sends task create and workspace update previews to ?dryRun=true and keeps addTask and createTask on one route', async () => {
  const task = taskToWire(taskFixture());
  const workspace = { id: encodePublicId('wsp', '019b0000-0000-7000-8000-000000000001'), slug: 'home', name: 'Home', timezone: 'UTC', weekStart: 1, locale: 'pl', createdAt: '2026-11-24T00:00:00.000Z' };
  const taskPreview = { dryRun: true, result: { task }, changes: [], warnings: [] };
  const workspacePreview = { dryRun: true, result: workspace, changes: [], warnings: [] };
  const requests: string[] = [];
  const client = createApiClient({ baseUrl: '', fetchImpl: async (url, init) => {
    requests.push(`${init?.method} ${String(url)}`);
    const preview = String(url).endsWith('?dryRun=true');
    if (String(url).includes('/workspaces/')) return jsonResponse({ ok: true, data: preview ? workspacePreview : workspace });
    return jsonResponse({ ok: true, data: preview ? taskPreview : { task } });
  } });
  expect(await client.createTask({ title: 'Preview' }, true)).toEqual({ ok: true, value: taskPreview });
  expect(await client.createTask({ title: 'Real' })).toEqual({ ok: true, value: { task } });
  expect(await client.addTask({ title: 'Real' })).toEqual({ ok: true, value: { task } });
  expect(await client.updateWorkspace({ locale: 'pl' }, undefined, true)).toEqual({ ok: true, value: workspacePreview });
  expect(requests).toEqual([
    'POST /api/v1/tasks?dryRun=true',
    'POST /api/v1/tasks',
    'POST /api/v1/tasks',
    'PATCH /api/v1/workspaces/current?dryRun=true',
  ]);
});

it('keeps the AbortSignal as the second updateWorkspace argument and applies the write', async () => {
  const workspace = { id: encodePublicId('wsp', '019b0000-0000-7000-8000-000000000001'), slug: 'home', name: 'Home', timezone: 'UTC', weekStart: 1, locale: 'pl', createdAt: '2026-11-24T00:00:00.000Z' };
  const seen: { url: string; signal: AbortSignal | null | undefined }[] = [];
  const client = createApiClient({ baseUrl: '', fetchImpl: async (url, init) => {
    seen.push({ url: String(url), signal: init?.signal });
    return jsonResponse({ ok: true, data: workspace });
  } });
  const controller = new AbortController();
  expect(await client.updateWorkspace({ locale: 'pl' }, controller.signal)).toEqual({ ok: true, value: workspace });
  expect(seen).toEqual([{ url: '/api/v1/workspaces/current', signal: controller.signal }]);
});
