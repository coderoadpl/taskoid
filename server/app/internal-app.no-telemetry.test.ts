import { trace } from '@opentelemetry/api';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { problemSchema } from '@taskoid/contract';

import { buildInternalApp } from './internal-app.js';
import { startServerObservability } from './observability.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('internal errors without telemetry sinks', () => {
  it('writes the exception and response request id to stderr without leaking internals to the client', async () => {
    vi.stubEnv('SENTRY_DSN', '');
    vi.stubEnv('OTEL_EXPORTER_OTLP_ENDPOINT', '');
    vi.stubEnv('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT', '');
    expect(startServerObservability()).toBeUndefined();
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const failure = new Error('domain database unavailable');
    let recording = true;
    const app = buildInternalApp({
      tenantDomains: {
        findByDomain: async () => {
          recording = trace.getActiveSpan()?.isRecording() ?? false;
          throw failure;
        },
        listVerifiedDomains: async () => [],
        listByTenant: async () => [],
        findAnyByDomain: async () => null,
        findByTenantAndDomain: async () => null,
        add: async (input) => input,
        setVerified: async () => null,
        removeByTenantAndDomain: async () => 0,
      },
      backfills: {
        loadCheckpoint: async () => null,
        saveCheckpoint: async () => {},
        normalizeMemberEmails: async () => ({ processed: 0, nextCursor: null, done: true }),
      },
    });
    const response = await app.request('/internal/domain-check?domain=shop.acme.com', {
      headers: { authorization: 'Bearer private-test-token' },
    });
    expect(recording).toBe(false);
    expect(response.status).toBe(500);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const problem = problemSchema.parse(await response.json());
    expect(problem.code).toBe('internal');
    expect(problem.requestId).toBe(response.headers.get('x-request-id'));
    expect(JSON.stringify(problem)).not.toContain(failure.message);
    expect(stderr).toHaveBeenCalledExactlyOnceWith(`${JSON.stringify({
      level: 'error',
      code: 'internal',
      requestId: problem.requestId,
      error: { name: failure.name, message: failure.message, stack: failure.stack },
    })}\n`);
    expect(JSON.stringify(stderr.mock.calls)).not.toContain('private-test-token');
    expect(JSON.stringify(stderr.mock.calls)).not.toContain('shop.acme.com');
  });
});
