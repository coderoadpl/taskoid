import type { BrowserOptions } from '@sentry/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  getSpanContext: vi.fn(),
  sentry: {
    getActiveSpan: vi.fn(),
    getClient: vi.fn(),
    captureException: vi.fn(),
    init: vi.fn<(options: BrowserOptions) => void>(),
    browserTracingIntegration: vi.fn(() => ({ name: 'browser-tracing' })),
  },
}));

vi.mock('@opentelemetry/api', () => ({
  context: { active: () => ({}) },
  trace: { getSpanContext: h.getSpanContext },
}));

vi.mock('@sentry/react', () => h.sentry);

import { activeTraceId, initWebObservability, reportError } from './observability.js';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('activeTraceId', () => {
  it('returns the active OTel trace id when present', () => {
    h.getSpanContext.mockReturnValue({ traceId: 'otel-trace' });

    expect(activeTraceId()).toBe('otel-trace');
  });

  it('falls back to the Sentry span trace id', () => {
    h.getSpanContext.mockReturnValue(undefined);
    h.sentry.getActiveSpan.mockReturnValue({ spanContext: () => ({ traceId: 'sentry-trace' }) });

    expect(activeTraceId()).toBe('sentry-trace');
  });

  it('is undefined when nothing is tracing', () => {
    h.getSpanContext.mockReturnValue(undefined);
    h.sentry.getActiveSpan.mockReturnValue(undefined);

    expect(activeTraceId()).toBeUndefined();
  });
});

describe('reportError', () => {
  it('captures the error when a Sentry client is configured', () => {
    h.sentry.getClient.mockReturnValue({ name: 'client' });
    const error = new Error('boom');

    reportError(error);

    expect(h.sentry.captureException).toHaveBeenCalledWith(error);
  });

  it('is a no-op without a Sentry client', () => {
    h.sentry.getClient.mockReturnValue(undefined);

    reportError(new Error('boom'));

    expect(h.sentry.captureException).not.toHaveBeenCalled();
  });
});

describe('initWebObservability', () => {
  it('does nothing without a DSN', () => {
    vi.stubEnv('VITE_SENTRY_DSN', '');

    initWebObservability();

    expect(h.sentry.init).not.toHaveBeenCalled();
  });

  it('initialises Sentry when a DSN is configured', () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@example.ingest.sentry.io/1');
    vi.stubEnv('MODE', 'test');

    initWebObservability();

    expect(h.sentry.init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: 'https://key@example.ingest.sentry.io/1',
        tracesSampleRate: 1,
      }),
    );
  });

  it('omits reset credentials from error and transaction request context', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@example.ingest.sentry.io/1');
    initWebObservability();
    const options = h.sentry.init.mock.calls[0]?.[0];
    const url = 'https://taskoid.test/reset-password?token=synthetic-token#private-fragment';
    const request = {
      url,
      headers: { Referer: url, 'User-Agent': 'test-browser' },
      query_string: 'token=synthetic-token',
      data: { newPassword: 'synthetic-password' },
    };
    const safeRequest = {
      url: 'https://taskoid.test/reset-password',
      headers: { 'User-Agent': 'test-browser' },
    };
    const error = await options?.beforeSend?.({ type: undefined, message: 'Network failure', request }, {});
    const transaction = await options?.beforeSendTransaction?.({ type: 'transaction', request }, {});

    expect(error).toMatchObject({ message: 'Network failure' });
    expect(error?.request).toEqual(safeRequest);
    expect(transaction?.request).toEqual(safeRequest);
  });

  it('omits reset credentials from trace data even without request context', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@example.ingest.sentry.io/1');
    initWebObservability();
    const options = h.sentry.init.mock.calls[0]?.[0];
    const url = 'https://taskoid.test/reset-password?token=synthetic-token#private-fragment';
    const trace = {
      trace_id: 'page-trace',
      span_id: 'page-span',
      op: 'pageload',
      data: {
        'url.full': url,
        'http.request.header.referer': url,
        'http.request.header.user_agent': 'test-browser',
      },
    };
    const contexts = { trace, browser: { name: 'test-browser' } };
    const safeContexts = {
      ...contexts,
      trace: {
        ...trace,
        data: {
          'url.full': 'https://taskoid.test/reset-password',
          'http.request.header.user_agent': 'test-browser',
        },
      },
    };
    const error = await options?.beforeSend?.({ type: undefined, contexts }, {});
    const transaction = await options?.beforeSendTransaction?.({ type: 'transaction', contexts }, {});

    expect(error?.contexts).toEqual(safeContexts);
    expect(transaction?.contexts).toEqual(safeContexts);
    expect(contexts.trace.data['url.full']).toBe(url);
  });

  it('omits reset credentials from transaction span descriptions and data', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@example.ingest.sentry.io/1');
    initWebObservability();
    const options = h.sentry.init.mock.calls[0]?.[0];
    const url = 'https://taskoid.test/reset-password?token=synthetic-token#private-fragment';
    const spans = [
      { span_id: 'a', trace_id: 't', start_timestamp: 0, op: 'browser.request', description: url, data: { 'url.full': url, 'http.request.header.referer': url } },
      { span_id: 'b', trace_id: 't', start_timestamp: 0, op: 'http.client', description: `GET ${url}`, data: { 'http.url': url } },
      { span_id: 'c', trace_id: 't', start_timestamp: 0, op: 'ui.long-task', data: {} },
    ];
    const transaction = await options?.beforeSendTransaction?.({ type: 'transaction', spans }, {});

    expect(transaction?.spans).toEqual([
      { span_id: 'a', trace_id: 't', start_timestamp: 0, op: 'browser.request', description: 'https://taskoid.test/reset-password', data: { 'url.full': 'https://taskoid.test/reset-password' } },
      { span_id: 'b', trace_id: 't', start_timestamp: 0, op: 'http.client', description: 'GET https://taskoid.test/reset-password', data: { 'http.url': 'https://taskoid.test/reset-password' } },
      { span_id: 'c', trace_id: 't', start_timestamp: 0, op: 'ui.long-task', data: {} },
    ]);
    expect(JSON.stringify(transaction)).not.toContain('synthetic-token');
  });

  it('omits query and fragment data from retained navigation and request breadcrumbs', () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@example.ingest.sentry.io/1');
    initWebObservability();
    const beforeBreadcrumb = h.sentry.init.mock.calls[0]?.[0].beforeBreadcrumb;

    expect(beforeBreadcrumb?.({
      category: 'navigation',
      data: { from: '/reset-password?token=synthetic-token', to: '/login#private-fragment' },
    })).toEqual({ category: 'navigation', data: { from: '/reset-password', to: '/login' } });
    expect(beforeBreadcrumb?.({
      category: 'fetch',
      data: { url: '/api/v1/tasks?cursor=private-cursor', status_code: 400 },
    })).toEqual({ category: 'fetch', data: { url: '/api/v1/tasks', status_code: 400 } });
    expect(beforeBreadcrumb?.({ category: 'ui.click', message: 'button' })).toEqual({ category: 'ui.click', message: 'button' });
  });
});
