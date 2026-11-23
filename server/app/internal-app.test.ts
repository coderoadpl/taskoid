import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { problemSchema } from '@taskoid/contract';

import type { TenantDomain } from '@taskoid/domain';
import type { BackfillPort, TenantDomainRepository } from '#core/index.js';

import { buildInternalApp, parseLimit } from './internal-app.js';
import * as observability from './observability.js';

const exporter = new InMemorySpanExporter();
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

beforeAll(() => provider.register());
afterEach(() => {
  exporter.reset();
  vi.restoreAllMocks();
});
afterAll(async () => provider.shutdown());

const expectProblem = async (res: Response, code: 'validation' | 'not_found' | 'internal') => {
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(res.headers.get('cache-control')).toBe('no-store');
  const problem = problemSchema.parse(await res.json());
  expect(problem.code).toBe(code);
  expect(problem.status).toBe(res.status);
  expect(problem.requestId).toBe(res.headers.get('x-request-id'));
  await provider.forceFlush();
  const span = exporter.getFinishedSpans().find((span) => span.attributes['app.request.id'] === problem.requestId);
  expect(span).toBeDefined();
  expect(span?.attributes['app.error.code']).toBe(code);
  return problem;
};

const verified: TenantDomain = {
  id: 'd1',
  tenantId: 't1',
  domain: 'shop.acme.com',
  kind: 'custom',
  verified: true,
};

const noopBackfills: BackfillPort = {
  loadCheckpoint: async () => null,
  saveCheckpoint: async () => {},
  normalizeMemberEmails: async () => ({ processed: 0, nextCursor: null, done: true }),
};

const deps = (
  findByDomain: TenantDomainRepository['findByDomain'],
  backfills: BackfillPort = noopBackfills,
) => ({
  tenantDomains: {
    findByDomain,
    listVerifiedDomains: async () => [],
    listByTenant: async () => [],
    findAnyByDomain: async () => null,
    findByTenantAndDomain: async () => null,
    add: async (input) => input,
    setVerified: async () => null,
    removeByTenantAndDomain: async () => 0,
  } satisfies TenantDomainRepository,
  backfills,
});

describe('internal domain-check endpoint', () => {
  it('answers 200 for a domain that exists and is verified', async () => {
    const app = buildInternalApp(deps(async (d) => (d === 'shop.acme.com' ? verified : null)));
    const res = await app.request('/internal/domain-check?domain=shop.acme.com');
    expect(res.status).toBe(200);
  });

  it('reports a rejected domain lookup with the problem request id and exception trace', async () => {
    const failure = new Error('domain database unavailable');
    const capture = vi.spyOn(observability, 'captureServerException');
    const app = buildInternalApp(deps(async () => { throw failure; }));
    const res = await app.request('/internal/domain-check?domain=shop.acme.com');
    expect(res.status).toBe(500);
    const problem = await expectProblem(res, 'internal');
    expect(capture).toHaveBeenCalledExactlyOnceWith(failure, {
      appError: { code: 'internal', message: problem.detail },
      identity: undefined,
      requestId: problem.requestId,
    });
    const [span] = exporter.getFinishedSpans();
    expect(span?.events).toEqual(expect.arrayContaining([expect.objectContaining({
      name: 'exception',
      attributes: expect.objectContaining({ 'exception.message': failure.message }),
    })]));
  });

  it('lowercases and trims the queried host before lookup', async () => {
    const seen: string[] = [];
    const app = buildInternalApp(
      deps(async (d) => {
        seen.push(d);
        return verified;
      }),
    );
    const res = await app.request('/internal/domain-check?domain=%20SHOP.ACME.com%20');
    expect(res.status).toBe(200);
    expect(seen).toEqual(['shop.acme.com']);
  });

  it('answers 404 for an unknown or unverified domain (repo returns null)', async () => {
    const app = buildInternalApp(deps(async () => null));
    const res = await app.request('/internal/domain-check?domain=ghost.example.com');
    expect(res.status).toBe(404);
    await expectProblem(res, 'not_found');
  });

  it('answers 400 when the domain query is missing', async () => {
    const app = buildInternalApp(deps(async () => verified));
    const res = await app.request('/internal/domain-check');
    expect(res.status).toBe(400);
    await expectProblem(res, 'validation');
  });

  it('exposes no other route (the public API surface is a separate app)', async () => {
    const app = buildInternalApp(deps(async () => verified));
    for (const path of ['/api/health', '/']) {
      const res = await app.request(path);
      expect(res.status).toBe(404);
      await expectProblem(res, 'not_found');
    }
  });
});

describe('internal backfill endpoint', () => {
  const trackingBackfills = (): BackfillPort => {
    let checkpoint: Awaited<ReturnType<BackfillPort['loadCheckpoint']>> = null;
    return {
      loadCheckpoint: async () => checkpoint,
      saveCheckpoint: async (next) => {
        checkpoint = next;
      },
      normalizeMemberEmails: async (_cursor, limit) => ({ processed: limit, nextCursor: 'z', done: true }),
    };
  };

  it('runs one batch of a registered backfill and reports progress', async () => {
    const app = buildInternalApp(deps(async () => verified, trackingBackfills()));
    const res = await app.request('/internal/backfills/members-email-normalize?limit=5', { method: 'POST' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ name: 'members-email-normalize', processed: 5, done: true });
  });

  it('answers 404 for an unregistered backfill name', async () => {
    const app = buildInternalApp(deps(async () => verified));
    const res = await app.request('/internal/backfills/no-such-backfill', { method: 'POST' });
    expect(res.status).toBe(404);
    await expectProblem(res, 'not_found');
  });
});

describe('parseLimit', () => {
  it('defaults to 100 and caps at 1000, flooring invalid input', () => {
    expect(parseLimit(undefined)).toBe(100);
    expect(parseLimit('0')).toBe(100);
    expect(parseLimit('-3')).toBe(100);
    expect(parseLimit('abc')).toBe(100);
    expect(parseLimit('50')).toBe(50);
    expect(parseLimit('99999')).toBe(1000);
  });
});
