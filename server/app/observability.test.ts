import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { API_PATHS } from '@taskoid/contract';
import { Hono } from 'hono';
import { databaseExceptionFixtures } from '#adapters/db/testing.js';
import { inspect } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { err, internal, type Identity } from '@taskoid/domain';

const h = vi.hoisted(() => ({
  sentry: {
    init: vi.fn(),
    getClient: vi.fn(),
    captureException: vi.fn(),
    flush: vi.fn(() => Promise.resolve(true)),
  },
}));

vi.mock('@sentry/node', () => h.sentry);

import { buildApp } from './app.js';
import { reportUnhandledException, safeException } from './exception-reporting.js';
import { captureServerException, startServerObservability } from './observability.js';
import { requestContext, requestIdMiddleware, respond } from './respond.js';
import { telemetryMiddleware } from './telemetry.js';
import { baseDeps } from './testing.js';

const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';

const identity: Identity = {
  userId: 'user-1',
  email: 'demo@taskoid.test',
  name: 'Demo',
  emailVerified: true,
  tenantId: 'tenant-1',
  tenantSlug: 'acme',
  tenantName: 'Acme',
  staffRole: 'owner',
  memberId: null,
};

type Vars = { Variables: { identity?: Identity } };

const buildProbeApp = () => {
  const app = new Hono<Vars>();
  app.use('*', telemetryMiddleware);
  app.use('*', requestIdMiddleware);
  app.onError((error, c) => {
    const appError = internal();
    reportUnhandledException(error, { appError, identity: c.get('identity'), requestId: requestContext(c.req).requestId });
    return respond(c.req, err(appError));
  });
  app.get('/api/boom', (c) => {
    c.set('identity', identity);
    throw new Error('kaboom');
  });
  return app;
};

const exporter = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

beforeAll(() => {
  provider.register();
});

beforeEach(() => {
  vi.clearAllMocks();
  exporter.reset();
  h.sentry.flush.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await provider.shutdown();
});

const boom = () =>
  buildProbeApp().request('/api/boom', {
    headers: { traceparent: `00-${TRACE_ID}-b7ad6b7169203331-01` },
  });

describe('captureServerException at the app.onError seam', () => {
  it('yields exactly one capture carrying the app-error, trace and tenant tags', async () => {
    h.sentry.getClient.mockReturnValue({ name: 'client' });

    const response = await boom();
    expect(response.status).toBe(500);

    expect(h.sentry.captureException).toHaveBeenCalledTimes(1);
    const call = h.sentry.captureException.mock.calls[0];
    expect(call?.[0]).toBeInstanceOf(Error);
    expect(call?.[0].message).toBe('kaboom');
    const context = call?.[1];
    expect(context.tags['app.error.code']).toBe('internal');
    expect(context.tags['trace.id']).toBe(TRACE_ID);
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(context.tags['request.id']).toBe(response.headers.get('x-request-id'));
    expect(context.tags['app.tenant.id']).toBe('tenant-1');
    expect(context.tags['app.tenant.slug']).toBe('acme');
    expect(context.user).toEqual({ id: 'user-1', email: 'demo@taskoid.test' });
  });

  it.each(databaseExceptionFixtures())('passes only safe %s diagnostics to both observers from the real app', async (name, failure) => {
    h.sentry.getClient.mockReturnValue({ name: 'client' });
    const deps = baseDeps();
    deps.health = { ...deps.health, pingDatabase: async () => { throw failure; } };
    const response = await buildApp(deps).request(API_PATHS.health, {
      headers: { traceparent: `00-${TRACE_ID}-b7ad6b7169203331-01` },
    });
    const requestId = response.headers.get('x-request-id');
    expect(response.status).toBe(500);
    expect(requestId).toBeTruthy();

    const span = exporter.getFinishedSpans().find((item) => item.name === `GET ${API_PATHS.health}`);
    const event = span?.events.find((item) => item.name === 'exception');
    const safeMessage = 'Database operation failed (SQLSTATE 23505, table tasks, constraint tasks_live_ref_uidx)';
    const stack = `${name}: ${safeMessage}`;
    expect(event?.attributes).toEqual({ 'exception.type': '23505', 'exception.message': safeMessage, 'exception.stacktrace': stack });
    expect(span?.attributes['app.request.id']).toBe(requestId);
    expect(span?.spanContext().traceId).toBe(TRACE_ID);
    expect(h.sentry.captureException).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      name, code: '23505', table: 'tasks', constraint: 'tasks_live_ref_uidx', message: safeMessage, stack,
    }), expect.objectContaining({ tags: expect.objectContaining({ 'trace.id': TRACE_ID, 'request.id': requestId }) }));
    const observed = inspect([event, h.sentry.captureException.mock.calls], { showHidden: true, depth: null });
    for (const token of ['fixture-private-value', 'fakeFrame', 'fixture-private-sql', 'fixture-private-detail']) {
      expect(observed).not.toContain(token);
    }
  });

  it('strips below-header stack lines, preserves correlation when error getters throw, and keeps errno/column diagnostics', async () => {
    h.sentry.getClient.mockReturnValue({ name: 'client' });
    const deps = baseDeps();

    const belowHeaderError = Object.assign(new Error('Failed query: insert into tasks; params: private-header'), {
      name: 'DrizzleQueryError',
      query: 'SELECT * FROM tasks WHERE secret = $1',
      params: ['private-param'],
      stack: "DrizzleQueryError: Failed query: insert into tasks; params: private-header\n    at realFrame (file.ts:1:1)\nCaused by: fixture-below-header-secret\nparams: ['leak-below-header']",
      cause: { code: '23502', schema: 'public', table: 'tasks', column: 'title', detail: 'fixture-private-detail' },
    });
    deps.health = { ...deps.health, pingDatabase: async () => { throw belowHeaderError; } };
    const resBelow = await buildApp(deps).request(API_PATHS.health, {
      headers: { traceparent: `00-${TRACE_ID}-b7ad6b7169203331-01` },
    });
    expect(resBelow.status).toBe(500);
    const observedBelow = inspect([exporter.getFinishedSpans(), h.sentry.captureException.mock.calls], { showHidden: true, depth: null });
    expect(observedBelow).toContain('SQLSTATE 23502, schema public, table tasks, column title');
    for (const leak of ['private-header', 'private-param', 'fixture-below-header-secret', 'leak-below-header', 'fixture-private-detail', 'realFrame']) {
      expect(observedBelow).not.toContain(leak);
    }

    vi.clearAllMocks();
    exporter.reset();

    const throwingCauseError = Object.assign(new Error('Failed query'), {
      name: 'DrizzleQueryError',
      query: 'SELECT 1',
    });
    Object.defineProperty(throwingCauseError, 'cause', {
      get() {
        throw new Error('secret-inside-getter');
      },
    });
    deps.health = { ...deps.health, pingDatabase: async () => { throw throwingCauseError; } };
    const resThrowing = await buildApp(deps).request(API_PATHS.health, {
      headers: { traceparent: `00-${TRACE_ID}-b7ad6b7169203331-01` },
    });
    expect(resThrowing.status).toBe(500);
    const reqId = resThrowing.headers.get('x-request-id');
    expect(reqId).toBeTruthy();
    expect(h.sentry.captureException).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'Unhandled exception (diagnostics unavailable)' }),
      expect.objectContaining({ tags: expect.objectContaining({ 'trace.id': TRACE_ID, 'request.id': reqId }) }),
    );
    expect(inspect(h.sentry.captureException.mock.calls, { depth: null })).not.toContain('secret-inside-getter');

    for (const errnoCode of ['EPIPE', 'E2BIG']) {
      const errnoError = Object.assign(new Error('Failed query: SELECT private-pipe'), {
        name: 'DrizzleQueryError',
        query: 'SELECT 1',
        cause: Object.assign(new Error(`write ${errnoCode} private-socket`), { code: errnoCode }),
      });
      const safeErrno = safeException(errnoError);
      expect(safeErrno).toBeInstanceOf(Error);
      if (safeErrno instanceof Error) {
        expect(safeErrno.message).toBe(`Database operation failed (errno ${errnoCode})`);
        expect(safeErrno.message).not.toContain('SQLSTATE');
        expect(inspect(safeErrno, { depth: null })).not.toContain('private-pipe');
        expect(inspect(safeErrno, { depth: null })).not.toContain('private-socket');
      }
    }

    const wrappedOuter = new Error('outer failure', {
      cause: Object.assign(new Error('Failed query: SELECT private-wrap'), {
        name: 'DrizzleQueryError',
        query: 'SELECT 1',
        cause: { code: '23505', table: 'tasks', constraint: 'tasks_pkey', detail: 'private-detail' },
      }),
    });
    Object.assign(wrappedOuter, { code: '99999' });
    const safeWrapped = safeException(wrappedOuter);
    expect(safeWrapped).toBeInstanceOf(Error);
    expect(safeWrapped).toHaveProperty('code', '23505');
    if (safeWrapped instanceof Error) {
      expect(safeWrapped.message).toBe('Database operation failed (SQLSTATE 23505, table tasks, constraint tasks_pkey)');
      expect(safeWrapped.message).not.toContain('99999');
    }
  });

  it('does not duplicate a recorded OTel exception on stderr when no Sentry client is configured', async () => {
    h.sentry.getClient.mockReturnValue(undefined);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

    const response = await boom();
    expect(response.status).toBe(500);

    expect(h.sentry.captureException).not.toHaveBeenCalled();
    expect(stderr).not.toHaveBeenCalled();
  });

  it.each([
    ['Error', Object.assign(new Error('Failed query: insert into tasks; params: private-task-body', {
      cause: new Error('private-driver-context'),
    }), { name: 'private-error-name' })],
    ['string', 'dependency rejected private-task-body'],
    ['object', { toString: () => { throw new Error('Exception coercion is unsafe'); } }],
  ])('logs only safe correlation metadata for a thrown %s without telemetry sinks', (_kind, error) => {
    h.sentry.getClient.mockReturnValue(undefined);
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    captureServerException(error, {
      appError: internal(), identity, requestId: 'request-without-span',
    });
    expect(stderr).toHaveBeenCalledExactlyOnceWith(`${JSON.stringify({
      level: 'error', code: 'internal', requestId: 'request-without-span',
    })}\n`);
    expect(h.sentry.captureException).not.toHaveBeenCalled();
  });
});

describe('startServerObservability', () => {
  it('initialises the Sentry sink when SENTRY_DSN is set and drains it on flush', async () => {
    vi.stubEnv('SENTRY_DSN', 'https://key@example.ingest.sentry.io/1');

    const flush = startServerObservability();

    expect(h.sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: 'https://key@example.ingest.sentry.io/1',
        skipOpenTelemetrySetup: true,
        defaultIntegrations: false,
      }),
    );
    expect(flush).toBeTypeOf('function');

    await flush?.();
    expect(h.sentry.flush).toHaveBeenCalledTimes(1);
  });

  it('does not initialise Sentry and returns undefined when nothing is configured', () => {
    const flush = startServerObservability();

    expect(h.sentry.init).not.toHaveBeenCalled();
    expect(flush).toBeUndefined();
  });
});
