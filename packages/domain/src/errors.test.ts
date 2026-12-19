import { describe, expect, it } from 'vitest';

import {
  appError,
  ERROR_CODES,
  forbidden,
  internal,
  notFound,
  workspaceNotFound,
  unauthorized,
  unavailable,
  validation,
} from './errors.js';

describe('appError', () => {
  it('omits details when undefined', () => {
    expect(appError('internal', 'boom')).toEqual({ code: 'internal', message: 'boom' });
  });

  it('includes details when provided', () => {
    expect(appError('validation', 'bad', { field: 'title' })).toEqual({
      code: 'validation',
      message: 'bad',
      details: { field: 'title' },
    });
  });

  it('keeps details even when falsy but defined', () => {
    expect(appError('validation', 'bad', null)).toEqual({
      code: 'validation',
      message: 'bad',
      details: null,
    });
  });
});

describe('error constructors', () => {
  it('unauthorized uses default and custom messages', () => {
    expect(unauthorized()).toEqual({ code: 'unauthorized', message: 'Authentication required' });
    expect(unauthorized('nope')).toEqual({ code: 'unauthorized', message: 'nope' });
  });

  it('forbidden uses default and custom messages', () => {
    expect(forbidden()).toEqual({ code: 'forbidden', message: 'Not allowed' });
    expect(forbidden('denied')).toEqual({ code: 'forbidden', message: 'denied' });
  });

  it('notFound uses default and custom messages', () => {
    expect(notFound()).toEqual({ code: 'not_found', message: 'Not found' });
    expect(notFound('missing')).toEqual({ code: 'not_found', message: 'missing' });
  });

  it('validation carries a message and optional details', () => {
    expect(validation('bad input')).toEqual({ code: 'validation', message: 'bad input' });
    expect(validation('bad input', ['title'])).toEqual({
      code: 'validation',
      message: 'bad input',
      details: ['title'],
    });
  });

  it('workspaceNotFound uses default and custom messages', () => {
    expect(workspaceNotFound()).toEqual({ code: 'workspace_not_found', message: 'Unknown workspace' });
    expect(workspaceNotFound('gone')).toEqual({ code: 'workspace_not_found', message: 'gone' });
  });

  it('internal uses default and custom messages', () => {
    expect(internal()).toEqual({ code: 'internal', message: 'Internal error' });
    expect(internal('kaboom')).toEqual({ code: 'internal', message: 'kaboom' });
  });

  it('unavailable uses default and custom messages', () => {
    expect(unavailable()).toEqual({ code: 'unavailable', message: 'Service unavailable' });
    expect(unavailable('db down')).toEqual({ code: 'unavailable', message: 'db down' });
  });
});

describe('ERROR_CODES taxonomy', () => {
  const constructorByCode: Record<(typeof ERROR_CODES)[number], () => { code: string }> = {
    unauthorized,
    forbidden,
    not_found: notFound,
    validation: () => validation('x'),
    conflict: () => appError('conflict', 'x'),
    workspace_not_found: workspaceNotFound,
    unavailable,
    internal,
    auth_required: () => appError('auth_required', 'x'),
    insufficient_scope: () => appError('insufficient_scope', 'x'),
    proposal_required: () => appError('proposal_required', 'x'),
    sign_in_denied: () => appError('sign_in_denied', 'x'),
    recent_auth_required: () => appError('recent_auth_required', 'x'),
    sign_in_unavailable: () => appError('sign_in_unavailable', 'x'),
    idempotency_in_progress: () => appError('idempotency_in_progress', 'x'),
    precondition_failed: () => appError('precondition_failed', 'x'),
    cursor_expired: () => appError('cursor_expired', 'x'),
    payload_too_large: () => appError('payload_too_large', 'x'),
    idempotency_key_reused: () => appError('idempotency_key_reused', 'x'),
    sensitive_content_rejected: () => appError('sensitive_content_rejected', 'x'),
    quota_exceeded: () => appError('quota_exceeded', 'x'),
    rate_limited: () => appError('rate_limited', 'x'),
  };

  it('has every code covered by a constructor that produces the matching code', () => {
    for (const code of ERROR_CODES) {
      expect(constructorByCode[code]().code).toBe(code);
    }
  });

  it('contains no duplicate codes', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });
});
