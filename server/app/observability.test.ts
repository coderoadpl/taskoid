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
import { reportUnhandledException } from './exception-reporting.js';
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
    deps.health = { pingDatabase: async () => { throw failure; } };
    const response = await buildApp(deps).request(API_PATHS.health, {
      headers: { traceparent: `00-${TRACE_ID}-b7ad6b7169203331-01` },
    });
    const requestId = response.headers.get('x-request-id');
    expect(response.status).toBe(500);
    expect(requestId).toBeTruthy();

    const span = exporter.getFinishedSpans().find((item) => item.name === `GET ${API_PATHS.health}`);
    const event = span?.events.find((item) => item.name === 'exception');
    const safeMessage = 'Database operation failed (SQLSTATE 23505, table tasks, constraint tasks_live_ref_uidx)';
    const frames = failure.stack?.slice(`${failure.toString()}\n`.length);
    expect(frames).toMatch(/ {4}at /u);
    const stack = `${name}: ${safeMessage}\n${frames}`;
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
