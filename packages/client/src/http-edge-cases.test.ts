import { describe, expect, it, vi } from 'vitest';
import {
  EXIT_CODE_BY_ERROR_CODE, HTTP_STATUS_BY_ERROR_CODE, RETRYABLE_BY_ERROR_CODE, problemSchema, taskListItem, toProblem,
} from '@taskoid/contract';
import { ERROR_CODES, appError } from '@taskoid/domain';
import { taskFixture } from '@taskoid/domain/task-fixture.js';

import { ApiError, createApiClient, unwrap } from './http.js';
import { collectPages } from './pages.js';

const jsonResponse = (body: unknown, status = 200, contentType = 'application/json') =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': contentType } });

describe('createApiClient error taxonomy round-trip', () => {
  it.each(ERROR_CODES)('preserves %s across HTTP status, problem+json, retryable, ApiError and CLI exit code', async (code) => {
    const expectedStatus = HTTP_STATUS_BY_ERROR_CODE[code];
    const expectedRetryable = RETRYABLE_BY_ERROR_CODE[code];
    const expectedExit = EXIT_CODE_BY_ERROR_CODE[code];
    const problem = toProblem(appError(code, `Detail for ${code}`, { reason: `case_${code}` }), {
      instance: '/api/v1/tasks',
      requestId: `req-${code}`,
    });
    expect(problem.status).toBe(expectedStatus);
    expect(problem.retryable).toBe(expectedRetryable);
    expect(expectedExit).toBeGreaterThanOrEqual(2);
    expect(expectedExit).toBeLessThanOrEqual(13);

    const client = createApiClient({
      baseUrl: '',
      fetchImpl: async () => jsonResponse(problem, expectedStatus, 'application/problem+json'),
    });
    const result = await client.listTasks();
    expect(result.ok).toBe(false);
    if (result.ok) return;

    const parsed = problemSchema.parse(result.error);
    expect(parsed).toMatchObject({
      code,
      status: expectedStatus,
      retryable: expectedRetryable,
      detail: `Detail for ${code}`,
      instance: '/api/v1/tasks',
      requestId: `req-${code}`,
      details: { reason: `case_${code}` },
    });
    expect(result.error.message).toBe(`Detail for ${code}`);

    try {
      unwrap(result);
      throw new Error('Expected unwrap to throw');
    } catch (thrown) {
      expect(thrown).toBeInstanceOf(ApiError);
      if (thrown instanceof ApiError) {
        expect(thrown.code).toBe(code);
        expect(thrown.detail).toBe(`Detail for ${code}`);
        expect(thrown.requestId).toBe(`req-${code}`);
        expect(thrown.details).toEqual({ reason: `case_${code}` });
      }
    }
  });

  it.each([
    [402, 'quota_exceeded'],
    [410, 'cursor_expired'],
    [412, 'precondition_failed'],
    [413, 'payload_too_large'],
    [422, 'validation'],
    [504, 'unavailable'],
  ] as const)('maps non-problem HTTP %i responses to %s', async (status, code) => {
    const client = createApiClient({
      baseUrl: '',
      fetchImpl: async () => new Response('gateway failure', { status, headers: { 'content-type': 'text/plain' } }),
    });
    const result = await client.listTasks();
    expect(result).toMatchObject({
      ok: false,
      error: { code, status, details: { httpStatus: status } },
    });
  });
});

describe('createApiClient timeouts and aborts', () => {
  it('resolves cleanly to a network error when given a pre-aborted signal', async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const client = createApiClient({
      baseUrl: '',
      fetchImpl: async (_input, init) => {
        seen.push(init?.signal);
        if (init?.signal?.aborted === true) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
        return jsonResponse({ ok: true, data: { items: [], nextCursor: null } });
      },
    });
    const controller = new AbortController();
    controller.abort();
    const result = await client.listTasks({}, controller.signal);
    expect(seen).toEqual([controller.signal]);
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'internal', details: { transport: 'network' }, message: expect.stringContaining('AbortError') },
    });
  });

  it('resolves cleanly when aborted mid-flight', async () => {
    const controller = new AbortController();
    const client = createApiClient({
      baseUrl: '',
      fetchImpl: (_input, init) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal === null || signal === undefined) {
          reject(new Error('Expected signal'));
          return;
        }
        signal.addEventListener('abort', () => {
          reject(new DOMException('Cancelled by caller', 'AbortError'));
        }, { once: true });
      }),
    });
    const pending = client.listTasks({}, controller.signal);
    controller.abort();
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal', details: { transport: 'network' }, message: expect.stringContaining('AbortError') },
    });
  });

  it('resolves cleanly when AbortSignal.timeout expires before a response arrives', async () => {
    const client = createApiClient({
      baseUrl: '',
      fetchImpl: (_input, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError'));
        }, { once: true });
      }),
    });
    const result = await client.listTasks({}, AbortSignal.timeout(15));
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'internal', details: { transport: 'network' }, message: expect.stringContaining('TimeoutError') },
    });
  });

  it('resolves cleanly when aborted while reading a stalled response body', async () => {
    const controller = new AbortController();
    const client = createApiClient({
      baseUrl: '',
      fetchImpl: async (_input, init) => {
        const stream = new ReadableStream<Uint8Array>({
          start(streamController) {
            streamController.enqueue(new TextEncoder().encode('{"ok":true,"data":'));
            init?.signal?.addEventListener('abort', () => {
              streamController.error(new DOMException('Body aborted', 'AbortError'));
            }, { once: true });
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });
    const pending = client.listTasks({}, controller.signal);
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: 'internal', details: { transport: 'network' }, message: expect.stringContaining('AbortError') },
    });
  });

  it('stops collectPages immediately when the signal aborts between pages', async () => {
    const controller = new AbortController();
    const item = taskListItem(taskFixture({ id: '3f0c2a52-7d1e-4c8b-9a10-5b6d7e8f9a01', title: 'Page 1' }));
    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.signal?.aborted === true) throw new DOMException('Aborted', 'AbortError');
      controller.abort();
      return jsonResponse({ ok: true, data: { items: [item], nextCursor: 'page-2' } });
    });
    const client = createApiClient({ baseUrl: '', fetchImpl });
    const result = await collectPages((cursor) =>
      client.listTasks({ ...(cursor === undefined ? {} : { cursor }), limit: 1 }, controller.signal));
    expect(result).toMatchObject({
      ok: false,
      error: { code: 'internal', details: { transport: 'network' } },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
