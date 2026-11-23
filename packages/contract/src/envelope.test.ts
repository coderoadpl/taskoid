import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { ERROR_CODES, appError, err, ok } from '@taskoid/domain';

import { envelopeSchema, looseEnvelopeSchema, problemSchema, problemType, toEnvelope, toProblem } from './envelope.js';
import { HTTP_STATUS_BY_ERROR_CODE, RETRYABLE_BY_ERROR_CODE } from './http-status.js';

const payloadSchema = z.object({ value: z.number() });
const context = { instance: '/api/v1/tasks', requestId: 'request-123' };

describe('RFC 9457 contract', () => {
  it.each(ERROR_CODES)('maps %s to one problem with its status and retryability', (code) => {
    const error = appError(code, 'A useful detail', { fields: ['title'] });
    const problem = toProblem(error, context);
    expect(problemSchema.parse(problem)).toEqual({
      type: problemType(code), title: code.replaceAll('_', ' '), status: HTTP_STATUS_BY_ERROR_CODE[code],
      detail: 'A useful detail', ...context, ok: false, code,
      retryable: RETRYABLE_BY_ERROR_CODE[code], details: { fields: ['title'] },
    });
    expect(toEnvelope(err(error), context)).toEqual(problem);
    expect(envelopeSchema(payloadSchema).parse(problem)).toEqual(problem);
    expect(looseEnvelopeSchema.parse(problem)).toEqual(problem);
  });

  it('omits absent details and preserves null details', () => {
    expect(toProblem(appError('validation', 'bad'), context)).not.toHaveProperty('details');
    expect(toProblem(appError('validation', 'bad', null), context)).toHaveProperty('details', null);
  });

  it('keeps the success envelope unchanged', () => {
    const envelope = toEnvelope(ok({ value: 1 }), context);
    expect(envelope).toEqual({ ok: true, data: { value: 1 } });
    expect(envelopeSchema(payloadSchema).parse(envelope)).toEqual(envelope);
  });

  it('rejects the former nested error envelope and unknown codes', () => {
    expect(looseEnvelopeSchema.safeParse({ ok: false, error: { code: 'internal', message: 'boom' } }).success).toBe(false);
    expect(problemSchema.safeParse({ ...toProblem(appError('internal', 'boom'), context), code: 'teapot' }).success).toBe(false);
  });

  it('rejects malformed success envelopes', () => {
    expect(envelopeSchema(payloadSchema).safeParse({ ok: true, data: { value: 'no' } }).success).toBe(false);
    expect(envelopeSchema(payloadSchema).safeParse({ data: { value: 1 } }).success).toBe(false);
  });

  it('accepts arbitrary data in the loose success schema', () => {
    const envelope = { ok: true, data: { anything: [1, 2] } };
    expect(looseEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });
});
