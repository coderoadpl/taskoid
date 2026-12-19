import { describe, expect, it } from 'vitest';

import { readSignInNotice } from './together-sign-in.js';

describe('readSignInNotice', () => {
  it('ignores a login without a known error', () => {
    expect(readSignInNotice('', '')).toBeNull();
    expect(readSignInNotice('?error=INVALID_TOKEN', '')).toBeNull();
    expect(readSignInNotice('?twoFactor=required', '#subject=abc')).toBeNull();
  });

  it('maps each callback state to a fixed message', () => {
    expect(readSignInNotice('?error=sign_in_failed', '')).toEqual({ message: 'togetherSignInFailed', subject: null });
    expect(readSignInNotice('?error=sign_in_unavailable', '')).toEqual({ message: 'togetherSignInUnavailable', subject: null });
    expect(readSignInNotice('?error=sign_in_denied', '')).toEqual({ message: 'togetherSignInDenied', subject: null });
  });

  it('reads the denied subject only for a denial', () => {
    expect(readSignInNotice('?error=sign_in_denied', '#subject=auth0%7C123')).toEqual({
      message: 'togetherSignInDenied',
      subject: 'auth0|123',
    });
    expect(readSignInNotice('?error=sign_in_failed', '#subject=auth0%7C123')?.subject).toBeNull();
  });

  it.each(['', 'a b', 'nul\u0000byte', 'zażółć', 'x'.repeat(256), 'line\nbreak'])(
    'rejects a subject outside the printable identifier shape: %j',
    (subject) => {
      expect(readSignInNotice('?error=sign_in_denied', `#subject=${encodeURIComponent(subject)}`)?.subject).toBeNull();
    },
  );
});
