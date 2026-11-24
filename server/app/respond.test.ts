import { describe, expect, it } from 'vitest';

import { HTTP_STATUS_BY_ERROR_CODE, problemSchema, RETRYABLE_BY_ERROR_CODE } from '@taskoid/contract';
import { appError, ERROR_CODES, err, ok } from '@taskoid/domain';

import { requestContext, respond, respondVersioned, storedResponse, storedVersionedResponse } from './respond.js';

describe('problem response seam', () => {
  it.each(ERROR_CODES)('serializes %s once with no-store, request id and the mapped status', async (code) => {
    const request = new Request('https://app.example.test/api/v1/tasks?cursor=private');
    const response = respond(request, err(appError(code, 'Useful detail', { fields: ['title'] })), 'public, max-age=3600');
    expect(response.status).toBe(HTTP_STATUS_BY_ERROR_CODE[code]);
    expect(response.headers.get('content-type')).toBe('application/problem+json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    const problem = problemSchema.parse(await response.json());
    expect(problem).toMatchObject({
      code, detail: 'Useful detail', status: response.status, instance: '/api/v1/tasks',
      requestId: response.headers.get('x-request-id'), retryable: RETRYABLE_BY_ERROR_CODE[code],
      details: { fields: ['title'] },
    });
    expect(problem).not.toHaveProperty('message');
    expect(problem).not.toHaveProperty('error');
  });

  it('keeps successes unchanged and retains explicit public cache policy', async () => {
    const response = respond(new Request('https://app.example.test/api/public/profile'), ok({ value: 1 }), 'public, max-age=60');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('public, max-age=60');
    expect(await response.json()).toEqual({ ok: true, data: { value: 1 } });
  });

  it('uses identical serialization for immediate and stored write responses', async () => {
    const request = new Request('https://app.example.test/api/v1/tasks');
    const result = ok({ task: { title: 'Stored' } });
    const stored = storedResponse(request, result);
    const response = respond(request, result);
    expect(stored.status).toBe(response.status);
    expect(stored.headers).toEqual(Object.fromEntries(response.headers));
    expect(stored.body).toBe(await response.text());
  });
  it('reuses context for the same request without trusting a caller-supplied id', () => {
    const request = new Request('https://app.example.test/api/me', { headers: { 'x-request-id': 'untrusted' } });
    const context = requestContext(request);
    expect(context.requestId).not.toBe('untrusted');
    expect(requestContext(request)).toBe(context);
    expect(requestContext(new Request(request)).requestId).not.toBe(context.requestId);
  });
});

it('keeps identical version tokens in immediate and stored catalog responses', async () => {
  const request = new Request('https://app.example.test/api/v1/projects/id');
  const result = ok({ id: 'project', version: 7 });
  const stored = storedVersionedResponse(request, result);
  const response = respondVersioned(request, result);
  expect(stored.headers['ETag']).toBe('"7"');
  expect(response.headers.get('etag')).toBe('"7"');
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.text()).toBe(stored.body);
  expect(response.status).toBe(stored.status);
});
it('never adds a version token to a catalog error containing the current resource', async () => {
  const response = respondVersioned(new Request('https://app.example.test/api/v1/projects/id'), err(appError('precondition_failed', 'Stale', { current: { version: 7 } })));
  expect(response.status).toBe(412);
  expect(response.headers.get('etag')).toBeNull();
  expect(response.headers.get('cache-control')).toBe('no-store');
});
