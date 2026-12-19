import { ApiError } from '@taskoid/client';
import type { ErrorCode } from '@taskoid/domain';

import type { Message } from '../lib/copy.js';

const headings: Record<ErrorCode, Message> = {
  auth_required: 'unauthorizedError',
  unauthorized: 'unauthorizedError',
  forbidden: 'forbiddenError',
  insufficient_scope: 'forbiddenError',
  sign_in_denied: 'forbiddenError',
  recent_auth_required: 'unauthorizedError',
  not_found: 'notFoundError',
  workspace_not_found: 'workspaceNotFoundError',
  validation: 'validationError',
  payload_too_large: 'validationError',
  idempotency_key_reused: 'validationError',
  conflict: 'conflictError',
  idempotency_in_progress: 'conflictError',
  precondition_failed: 'conflictError',
  cursor_expired: 'conflictError',
  unavailable: 'unavailableError',
  sign_in_unavailable: 'unavailableError',
  rate_limited: 'unavailableError',
  proposal_required: 'proposalError',
  sensitive_content_rejected: 'sensitiveError',
  quota_exceeded: 'quotaError',
  internal: 'unexpected',
};

export const errorHeading = (error: unknown): Message =>
  error instanceof ApiError ? headings[error.appError.code] : 'unexpected';

const knownAuthErrors: ReadonlyMap<string, Message> = new Map([
  ['Invalid password', 'invalidPassword'],
  ['Invalid email or password', 'invalidCredentials'],
  ['Invalid token', 'invalidToken'],
  ['Invalid code', 'invalidCode'],
  ['Invalid backup code', 'invalidCode'],
  ['Password too short', 'passwordTooShort'],
  ['Password too long', 'passwordTooLong'],
  ['User already exists', 'emailTaken'],
  ['User already exists. Use another email.', 'emailTaken'],
]);

export const errorMessage = (error: unknown, context?: Partial<Record<ErrorCode, Message>>): Message => {
  if (!(error instanceof ApiError)) return 'unexpected';
  if (error.appError.code === 'rate_limited') return 'tooManyRequests';
  if (error.appError.code === 'validation' || error.appError.code === 'unauthorized' || error.appError.code === 'conflict') {
    const known = knownAuthErrors.get(error.detail);
    if (known !== undefined) return known;
  }
  return context?.[error.appError.code] ?? errorHeading(error);
};
