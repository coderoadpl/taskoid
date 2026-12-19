import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBetterAuthClientAdapter, createCliAuthAdapter, followMagicLink, probeSignInCookies } from './index.js';

interface CapturedCall {
  url: string;
  method: string | undefined;
  origin: string | null;
}

const mockFetch = (response: {
  ok: boolean;
  status: number;
  text?: string;
  setCookie?: string[];
}): (() => CapturedCall | null) => {
  let captured: CapturedCall | null = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      captured = {
        url: String(url),
        method: init?.method,
        origin: new Headers(init?.headers).get('origin'),
      };
      return Promise.resolve({
        ok: response.ok,
        status: response.status,
        text: async () => Promise.resolve(response.text ?? ''),
        headers: { getSetCookie: () => response.setCookie ?? [] },
      });
    }),
  );
  return () => captured;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('probeSignInCookies', () => {
  it('POSTs to the sign-in route with an Origin header and returns the raw Set-Cookie', async () => {
    const setCookie = ['better-auth.session_token=abc; Path=/; HttpOnly; SameSite=Lax'];
    const call = mockFetch({ ok: true, status: 200, setCookie });

    const probe = await probeSignInCookies('http://localhost:46317', {
      email: 'demo@taskoid.test',
      password: 'demo-taskoid-1234',
    });

    expect(probe).toEqual({ ok: true, status: 200, body: '', setCookie });
    expect(call()).toEqual({
      url: 'http://localhost:46317/api/auth/sign-in/email',
      method: 'POST',
      origin: 'http://localhost:46317',
    });
  });

  it('surfaces the response body on a failed sign-in', async () => {
    mockFetch({ ok: false, status: 401, text: 'Invalid credentials', setCookie: [] });

    const probe = await probeSignInCookies('http://localhost:46317', {
      email: 'demo@taskoid.test',
      password: 'wrong',
    });

    expect(probe).toEqual({ ok: false, status: 401, body: 'Invalid credentials', setCookie: [] });
  });
});

interface JsonCall {
  url: string;
  method: string | undefined;
  origin: string | null;
  authorization: string | null;
  body: unknown;
}

const mockJsonFetch = (
  responder: (call: JsonCall) => { ok: boolean; status: number; json?: unknown; headers?: Record<string, string> },
): (() => JsonCall | null) => {
  let captured: JsonCall | null = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      captured = {
        url: String(url),
        method: init?.method,
        origin: headers.get('origin'),
        authorization: headers.get('authorization'),
        body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      };
      const res = responder(captured);
      return Promise.resolve({
        ok: res.ok,
        status: res.status,
        json: async () => Promise.resolve(res.json ?? {}),
        text: async () => Promise.resolve(''),
        headers: new Headers(res.headers ?? {}),
      });
    }),
  );
  return () => captured;
};

describe('createCliAuthAdapter.requestMagicLink', () => {
  it('POSTs the email to the magic-link route with the CSRF Origin header', async () => {
    const call = mockJsonFetch(() => ({ ok: true, status: 200, json: {} }));
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {});

    const result = await adapter.requestMagicLink({ email: 'mag@example.com', callbackURL: 'http://localhost:46317' });

    expect(result).toEqual({ ok: true, value: undefined });
    expect(call()).toMatchObject({
      url: 'http://localhost:46317/api/auth/sign-in/magic-link',
      method: 'POST',
      origin: 'http://localhost:46317',
      body: { email: 'mag@example.com', callbackURL: 'http://localhost:46317' },
    });
  });

  it('maps a provider error status to the taxonomy code', async () => {
    mockJsonFetch(() => ({ ok: false, status: 401, json: { message: 'nope' } }));
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {});
    const result = await adapter.requestMagicLink({ email: 'mag@example.com' });
    expect(result).toMatchObject({ ok: false, error: { code: 'unauthorized' } });
  });
});

describe('createCliAuthAdapter social + 2FA', () => {
  it('signInSocial returns the provider authorization URL', async () => {
    const call = mockJsonFetch(() => ({ ok: true, status: 200, json: { url: 'https://accounts.google/auth', redirect: true } }));
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {});
    const result = await adapter.signInSocial({ provider: 'google', callbackURL: 'http://localhost:46317/app' });
    expect(result).toEqual({ ok: true, value: { url: 'https://accounts.google/auth' } });
    expect(call()).toMatchObject({ url: 'http://localhost:46317/api/auth/sign-in/social', body: { provider: 'google', callbackURL: 'http://localhost:46317/app' } });
  });

  it('signInSocial surfaces a provider-not-found error', async () => {
    mockJsonFetch(() => ({ ok: false, status: 400, json: { code: 'PROVIDER_NOT_FOUND' } }));
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {});
    const result = await adapter.signInSocial({ provider: 'google' });
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });

  it('enableTwoFactor parses the enrolment URI + backup codes and sends the bearer token', async () => {
    const call = mockJsonFetch(() => ({ ok: true, status: 200, json: { totpURI: 'otpauth://totp/x', backupCodes: ['a', 'b'] } }));
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {}, () => 'tok-1');
    const result = await adapter.enableTwoFactor({ password: 'pw' });
    expect(result).toEqual({ ok: true, value: { totpURI: 'otpauth://totp/x', backupCodes: ['a', 'b'] } });
    expect(call()?.authorization).toBe('Bearer tok-1');
  });

  it('enableTwoFactor rejects an unexpected response shape', async () => {
    mockJsonFetch(() => ({ ok: true, status: 200, json: { nope: true } }));
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {}, () => 'tok-1');
    const result = await adapter.enableTwoFactor({ password: 'pw' });
    expect(result).toMatchObject({ ok: false, error: { code: 'internal' } });
  });

  it('verifyTotp, verifyBackupCode and disableTwoFactor return ok on success', async () => {
    mockJsonFetch(() => ({ ok: true, status: 200, json: {} }));
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {}, () => 'tok-1');
    expect(await adapter.verifyTotp({ code: '123456' })).toEqual({
      ok: true,
      value: { token: null, twoFactorRedirect: false },
    });
    expect(await adapter.verifyBackupCode({ code: 'backup-code' })).toEqual({
      ok: true,
      value: { token: null, twoFactorRedirect: false },
    });
    expect(await adapter.disableTwoFactor({ password: 'pw' })).toEqual({ ok: true, value: undefined });
  });

  it('changePassword posts the session bearer token and persists the rotated one', async () => {
    const call = mockJsonFetch(() => ({
      ok: true,
      status: 200,
      json: { token: 'tok-2', user: { id: 'u1' } },
      headers: { 'set-auth-token': 'tok-2' },
    }));
    const persisted: string[] = [];
    const adapter = createCliAuthAdapter(
      'http://localhost:46317',
      (next) => persisted.push(next),
      () => 'tok-1',
    );

    expect(
      await adapter.changePassword({
        currentPassword: 'old-password',
        newPassword: 'new-password',
        revokeOtherSessions: true,
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(call()).toMatchObject({
      url: 'http://localhost:46317/api/auth/change-password',
      authorization: 'Bearer tok-1',
      body: {
        currentPassword: 'old-password',
        newPassword: 'new-password',
        revokeOtherSessions: true,
      },
    });
    expect(persisted).toEqual(['tok-2']);
  });

  it('changePassword keeps the stored token when no rotation is emitted', async () => {
    mockJsonFetch(() => ({ ok: true, status: 200, json: { token: null, user: { id: 'u1' } } }));
    const persisted: string[] = [];
    const adapter = createCliAuthAdapter(
      'http://localhost:46317',
      (next) => persisted.push(next),
      () => 'tok-1',
    );

    expect(
      await adapter.changePassword({
        currentPassword: 'old-password',
        newPassword: 'new-password',
        revokeOtherSessions: false,
      }),
    ).toEqual({ ok: true, value: undefined });
    expect(persisted).toEqual([]);
  });
});

const stubJsonResponse = (payload: unknown, status = 200): void => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Promise.resolve(
        new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } }),
      ),
    ),
  );
};

describe('createBetterAuthClientAdapter (web)', () => {
  it('signInSocial yields the provider authorization URL on success', async () => {
    stubJsonResponse({ url: 'https://accounts.google/auth', redirect: true });
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');
    const result = await adapter.signInSocial({ provider: 'google', callbackURL: 'http://localhost:46317/app' });
    expect(result).toEqual({ ok: true, value: { url: 'https://accounts.google/auth' } });
  });

  it('signInSocial maps a provider error to a failed Result', async () => {
    stubJsonResponse({ message: 'Provider not found', code: 'PROVIDER_NOT_FOUND' }, 400);
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');
    const result = await adapter.signInSocial({ provider: 'google' });
    expect(result.ok).toBe(false);
  });

  it('requestMagicLink resolves ok when the provider accepts the request', async () => {
    stubJsonResponse({ status: true });
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');
    expect((await adapter.requestMagicLink({ email: 'mag@example.com' })).ok).toBe(true);
  });

  it('preserves the pending two-factor state returned by password sign-in', async () => {
    stubJsonResponse({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');
    expect(await adapter.signIn({ email: 'tfa@example.com', password: 'password' })).toEqual({
      ok: true,
      value: { token: null, twoFactorRedirect: true },
    });
  });

  it('enableTwoFactor parses the enrolment payload', async () => {
    stubJsonResponse({ totpURI: 'otpauth://totp/x', backupCodes: ['a'] });
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');
    const result = await adapter.enableTwoFactor({ password: 'pw' });
    expect(result).toMatchObject({ ok: true, value: { totpURI: 'otpauth://totp/x' } });
  });

  it('verifyTotp, verifyBackupCode and disableTwoFactor resolve ok on success', async () => {
    stubJsonResponse({ status: true });
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');
    expect((await adapter.verifyTotp({ code: '123456' })).ok).toBe(true);
    expect((await adapter.verifyBackupCode({ code: 'backup-code' })).ok).toBe(true);
    expect((await adapter.disableTwoFactor({ password: 'pw' })).ok).toBe(true);
  });

  it('changes the password through the browser client', async () => {
    stubJsonResponse({ status: true });
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');

    expect(
      (
        await adapter.changePassword({
          currentPassword: 'old-password',
          newPassword: 'new-password',
          revokeOtherSessions: false,
        })
      ).ok,
    ).toBe(true);
  });
});

describe('followMagicLink', () => {
  it('returns the bearer token the verify route emits', async () => {
    mockJsonFetch(() => ({ ok: true, status: 302, headers: { 'set-auth-token': 'tok-123' } }));
    const result = await followMagicLink('http://localhost:46317/api/auth/magic-link/verify?token=x');
    expect(result).toEqual({ ok: true, value: { token: 'tok-123' } });
  });

  it('surfaces an expired/invalid link as an error', async () => {
    mockJsonFetch(() => ({ ok: false, status: 400, json: { message: 'expired' } }));
    const result = await followMagicLink('http://localhost:46317/api/auth/magic-link/verify?token=stale');
    expect(result).toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});

describe('signInUpstream (ADR-0022)', () => {
  const captureRequest = (payload: unknown, status = 200): (() => { url: string; body: unknown } | null) => {
    let captured: { url: string; body: unknown } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        captured = { url: request.url, body: await request.json() };
        return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
      }),
    );
    return () => captured;
  };

  it('starts the Together sign-in and yields the issuer authorization URL', async () => {
    const call = captureRequest({ url: 'https://together.example/authorize?state=s' });
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');

    const result = await adapter.signInUpstream({ callbackURL: '/app' });

    expect(result).toEqual({ ok: true, value: { url: 'https://together.example/authorize?state=s' } });
    expect(call()).toEqual({ url: 'http://localhost:46317/api/auth/sign-in/together', body: { callbackURL: '/app' } });
  });

  it('maps a 503 start to sign_in_unavailable without carrying the server message', async () => {
    captureRequest({ code: 'SIGN_IN_UNAVAILABLE', message: 'discovery failed: ECONNREFUSED' }, 503);
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');

    const result = await adapter.signInUpstream({ callbackURL: '/app' });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe('sign_in_unavailable');
    expect(result.error.message).not.toMatch(/ECONNREFUSED|discovery/);
  });

  it('maps the rate limiter to rate_limited', async () => {
    captureRequest({ message: 'Too many requests' }, 429);
    const adapter = createBetterAuthClientAdapter('http://localhost:46317');
    expect(await adapter.signInUpstream({ callbackURL: '/app' })).toMatchObject({ ok: false, error: { code: 'rate_limited' } });
  });

  it.each([{ url: 'javascript:alert(1)' }, { url: 'data:text/html,x' }, { url: '/relative' }, { url: null }, {}])(
    'refuses an authorization URL that is not absolute http(s): %j',
    async (payload) => {
      captureRequest(payload);
      const adapter = createBetterAuthClientAdapter('http://localhost:46317');
      expect(await adapter.signInUpstream({ callbackURL: '/app' })).toMatchObject({
        ok: false,
        error: { code: 'sign_in_unavailable' },
      });
    },
  );

  it('is a web-only flow on the CLI adapter', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const adapter = createCliAuthAdapter('http://localhost:46317', () => {});

    expect(await adapter.signInUpstream({ callbackURL: '/app' })).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
