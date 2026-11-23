import { z } from 'zod';

import { ERROR_CODES, type AppError, type Result } from '@taskoid/domain';

import { HTTP_STATUS_BY_ERROR_CODE, RETRYABLE_BY_ERROR_CODE } from './http-status.js';

export const problemType = (code: AppError['code']): string =>
  `https://github.com/coderoadpl/taskoid/blob/main/docs/errors.md#${code}`;

export const problemSchema = z.object({
  type: z.url(),
  title: z.string().min(1),
  status: z.number().int().min(400).max(599),
  detail: z.string(),
  instance: z.string().min(1),
  ok: z.literal(false),
  code: z.enum(ERROR_CODES),
  requestId: z.string().min(1),
  retryable: z.boolean(),
  details: z.unknown().optional(),
});

export type Problem = z.infer<typeof problemSchema>;

export interface ProblemContext {
  instance: string;
  requestId: string;
}

export const toProblem = (error: AppError, context: ProblemContext): Problem => ({
  type: problemType(error.code),
  title: error.code.replaceAll('_', ' '),
  status: HTTP_STATUS_BY_ERROR_CODE[error.code],
  detail: error.message,
  instance: context.instance,
  ok: false,
  code: error.code,
  requestId: context.requestId,
  retryable: RETRYABLE_BY_ERROR_CODE[error.code],
  ...(error.details === undefined ? {} : { details: error.details }),
});

export const envelopeSchema = <T extends z.ZodTypeAny>(data: T) =>
  z.discriminatedUnion('ok', [z.object({ ok: z.literal(true), data }), problemSchema]);

export const looseEnvelopeSchema = envelopeSchema(z.unknown());

export type Envelope<T> = { ok: true; data: T } | Problem;

export const toEnvelope = <T>(result: Result<T, AppError>, context: ProblemContext): Envelope<T> =>
  result.ok ? { ok: true, data: result.value } : toProblem(result.error, context);
