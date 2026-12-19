export const ERROR_CODES = [
  'validation',
  'unauthorized',
  'auth_required',
  'forbidden',
  'insufficient_scope',
  'proposal_required',
  'sign_in_denied',
  'recent_auth_required',
  'not_found',
  'workspace_not_found',
  'conflict',
  'idempotency_in_progress',
  'precondition_failed',
  'cursor_expired',
  'payload_too_large',
  'idempotency_key_reused',
  'sensitive_content_rejected',
  'quota_exceeded',
  'rate_limited',
  'unavailable',
  'sign_in_unavailable',
  'internal',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface AppError {
  code: ErrorCode;
  message: string;
  details?: unknown;
}

export const appError = (code: ErrorCode, message: string, details?: unknown): AppError =>
  details === undefined ? { code, message } : { code, message, details };

export const unauthorized = (message = 'Authentication required'): AppError =>
  appError('unauthorized', message);

export const forbidden = (message = 'Not allowed'): AppError => appError('forbidden', message);

export const notFound = (message = 'Not found'): AppError => appError('not_found', message);

export const validation = (message: string, details?: unknown): AppError =>
  appError('validation', message, details);

export const workspaceNotFound = (message = 'Unknown workspace'): AppError =>
  appError('workspace_not_found', message);

export const unavailable = (message = 'Service unavailable'): AppError =>
  appError('unavailable', message);

export const internal = (message = 'Internal error'): AppError => appError('internal', message);
