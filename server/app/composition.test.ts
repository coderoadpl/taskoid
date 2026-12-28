import { describe, expect, it, vi } from 'vitest';

import { togetherRedirectUri } from '#adapters/auth/together-plugin.js';
import { createDbHandle, createPgPool, redactConnectionSecrets, stderrPoolErrorReporter } from '#adapters/db/client.js';
import { serverEnvSchema } from '#core/config.js';

import { createMockOidcIssuer } from '../../scripts/mock-oidc-issuer.js';
import {
  selectDomainPort,
  selectEmailPort,
  selectGoogleSettings,
  selectSignInConfig,
  selectTogetherSettings,
  tenantOriginSchemes,
  writeSignInEvent,
} from './composition.js';
import type { Env } from './env.js';

// selectDomainPort only — never createDeps here: the full graph constructs a
// real Better Auth instance whose init eagerly queries tenant_domains, and the
// check runner has no database (CI-only unhandled rejection, 2026-07-21).
const env = (over: Partial<Env>): Env => ({
  ...serverEnvSchema.parse({}),
  APP_BASE_URL: 'http://localhost:46317',
  ...over,
});

describe('selectDomainPort', () => {
  it('wires the caddy DomainPort when DOMAIN_PROVISIONER=caddy', async () => {
    const port = selectDomainPort(env({ DOMAIN_PROVISIONER: 'caddy' }));
    // No target configured → the caddy port rejects without any DNS lookup,
    // which is enough to prove the caddy branch (not noop) was selected.
    const result = await port.check('shop.acme.com');
    expect(result.resolved).toBe(false);
    expect(result.detail).toContain('SELF_HOST_TARGET');
  });

  it('wires the noop DomainPort by default', async () => {
    const port = selectDomainPort(env({}));
    expect((await port.check('anything.test')).resolved).toBe(true);
  });

  it('wires the vercel DomainPort when DOMAIN_PROVISIONER=vercel and its block is set', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('fetch', fetchImpl);
    try {
      const port = selectDomainPort(
        env({
          DOMAIN_PROVISIONER: 'vercel',
          VERCEL_TOKEN: 'token-value',
          VERCEL_PROJECT_ID: 'prj_123',
          VERCEL_TEAM_ID: 'team_42',
        }),
      );
      expect((await port.check('shop.acme.com')).resolved).toBe(false);
      expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(
        'https://api.vercel.com/v9/projects/prj_123/domains/shop.acme.com?teamId=team_42',
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses to boot when DOMAIN_PROVISIONER=vercel is missing its credentials', () => {
    expect(() => selectDomainPort(env({ DOMAIN_PROVISIONER: 'vercel' }))).toThrow(/VERCEL_TOKEN/);
    expect(() =>
      selectDomainPort(env({ DOMAIN_PROVISIONER: 'vercel', VERCEL_TOKEN: 'token-value' })),
    ).toThrow(/VERCEL_PROJECT_ID/);
  });
});

describe('selectEmailPort', () => {
  it('wires the smtp transport by default (dev/CI point it at Mailpit, no auth required)', () => {
    const port = selectEmailPort(env({}));
    expect(typeof port?.sendMail).toBe('function');
  });

  it('wires the smtp transport against an authenticated relay when creds are set', () => {
    const port = selectEmailPort(
      env({ EMAIL_TRANSPORT: 'smtp', SMTP_HOST: 'smtp.example.com', SMTP_USER: 'u', SMTP_PASS: 'p' }),
    );
    expect(typeof port?.sendMail).toBe('function');
  });

  it('wires the ses transport when the AWS block is set', () => {
    const port = selectEmailPort(
      env({
        EMAIL_TRANSPORT: 'ses',
        AWS_REGION: 'eu-central-1',
        AWS_ACCESS_KEY_ID: 'AKIA-test',
        AWS_SECRET_ACCESS_KEY: 'secret',
      }),
    );
    expect(typeof port?.sendMail).toBe('function');
  });

  it('wires no transport at all for EMAIL_TRANSPORT=none', () => {
    expect(selectEmailPort(env({ EMAIL_TRANSPORT: 'none' }))).toBeNull();
  });

  it('fails fast when EMAIL_TRANSPORT=ses is missing its AWS credentials', () => {
    expect(() => selectEmailPort(env({ EMAIL_TRANSPORT: 'ses' }))).toThrow(/AWS_REGION/);
  });
});

describe('selectGoogleSettings', () => {
  it('is undefined unless BOTH id and secret are present', () => {
    expect(selectGoogleSettings(env({}))).toBeUndefined();
    expect(selectGoogleSettings(env({ GOOGLE_CLIENT_ID: 'id' }))).toBeUndefined();
    expect(selectGoogleSettings(env({ GOOGLE_CLIENT_SECRET: 'secret' }))).toBeUndefined();
  });

  it('wires Google when both keys are present', () => {
    const google = selectGoogleSettings(env({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' }));
    expect(google).toEqual({ clientId: 'id', clientSecret: 'secret' });
  });
});

describe('selectGoogleSettings under the together-only policy', () => {
  it('leaves Google unwired even when both keys are present', () => {
    const keys = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' };

    expect(selectGoogleSettings(env({ ...keys, SIGN_IN_POLICY: 'together-only' }))).toBeUndefined();
  });
});

describe('selectTogetherSettings', () => {
  const block = {
    TOGETHER_OIDC_ISSUER: 'https://id.together.example',
    TOGETHER_OIDC_CLIENT_ID: 'taskoid-owner-instance',
    TOGETHER_OIDC_CLIENT_SECRET: 'fixture-client-secret-value',
    TOGETHER_OIDC_OWNER_SUBJECT: 'subject-of-the-owner',
    TOGETHER_OIDC_OWNER_USER_ID: 'owner-fixture',
    TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
  };
  const deployed = { APP_BASE_URL: 'https://taskoid.example', SECURE_COOKIES: true };

  it('stays dormant without the block', () => {
    expect(selectTogetherSettings(env({}))).toBeUndefined();
  });

  it('stays dormant in the tailscale mode, which has no sign-in at all', () => {
    expect(selectTogetherSettings(env({ ...block, TASKOID_AUTH_MODE: 'tailscale-single-owner' }))).toBeUndefined();
  });

  it('pins the owner by issuer, subject, user and required claims', () => {
    const settings = selectTogetherSettings(env({ ...block, TOGETHER_OIDC_REQUIRED_CLAIMS: '{"role":"owner"}' }));

    expect(settings?.owner).toEqual({
      issuer: block.TOGETHER_OIDC_ISSUER,
      subject: block.TOGETHER_OIDC_OWNER_SUBJECT,
      userId: block.TOGETHER_OIDC_OWNER_USER_ID,
      requiredClaims: { role: 'owner' },
    });
    expect(settings?.report).toBe(writeSignInEvent);
  });

  it('refuses a block the boot gate would have refused', () => {
    expect(() => selectTogetherSettings(env({ ...block, TOGETHER_OIDC_ISSUER: 'not-a-url' }))).toThrow(
      'Invalid TOGETHER_OIDC_* block',
    );
  });

  it('sends the browser to the issuer with the callback of the configured base URL', async () => {
    const redirectUri = togetherRedirectUri(deployed.APP_BASE_URL);
    const issuer = createMockOidcIssuer({
      issuer: block.TOGETHER_OIDC_ISSUER,
      clientId: block.TOGETHER_OIDC_CLIENT_ID,
      clientSecret: block.TOGETHER_OIDC_CLIENT_SECRET,
      redirectUri,
    });
    vi.stubGlobal('fetch', issuer.fetch);
    try {
      const settings = selectTogetherSettings(env({ ...block, ...deployed }));
      const started = await settings?.upstream.begin();
      if (started?.ok !== true) throw new Error('The upstream sign-in did not start');
      const authorizationUrl = new URL(started.value.authorizationUrl);
      const callback = await issuer.authorize(started.value.authorizationUrl);

      expect(authorizationUrl.searchParams.get('redirect_uri')).toBe(redirectUri);
      expect(authorizationUrl.searchParams.get('client_id')).toBe(block.TOGETHER_OIDC_CLIENT_ID);
      expect(await settings?.upstream.complete(callback.searchParams, started.value.transaction)).toMatchObject({
        ok: true,
        value: { issuer: block.TOGETHER_OIDC_ISSUER, subject: 'mock-subject' },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses a plain-http issuer on a deployed instance', async () => {
    const settings = selectTogetherSettings(
      env({ ...block, ...deployed, TOGETHER_OIDC_ISSUER: 'http://id.together.example' }),
    );

    expect(await settings?.upstream.begin()).toMatchObject({ ok: false, error: { code: 'sign_in_unavailable' } });
  });
});

describe('selectSignInConfig', () => {
  const block = {
    TOGETHER_OIDC_ISSUER: 'https://id.together.example',
    TOGETHER_OIDC_CLIENT_ID: 'taskoid-owner-instance',
    TOGETHER_OIDC_CLIENT_SECRET: 'fixture-client-secret-value',
    TOGETHER_OIDC_OWNER_SUBJECT: 'subject-of-the-owner',
    TOGETHER_OIDC_OWNER_USER_ID: 'owner-fixture',
    TOGETHER_OIDC_OWNER_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
  };

  it('reports the open policy with Together off when the block is absent', () => {
    expect(selectSignInConfig(env({}))).toEqual({ policy: 'open', together: false });
  });

  it('reports Together as available once the block is complete', () => {
    expect(selectSignInConfig(env(block))).toEqual({ policy: 'open', together: true });
  });

  it('reports the together-only policy', () => {
    expect(selectSignInConfig(env({ ...block, SIGN_IN_POLICY: 'together-only' }))).toEqual({
      policy: 'together-only',
      together: true,
    });
  });

  it('reports Together off in the tailscale mode, which has no sign-in at all', () => {
    expect(selectSignInConfig(env({ ...block, TASKOID_AUTH_MODE: 'tailscale-single-owner' }))).toEqual({
      policy: 'open',
      together: false,
    });
  });

  it('carries nothing but the two flags', () => {
    expect(Object.keys(selectSignInConfig(env(block))).sort()).toEqual(['policy', 'together']);
  });
});

describe('writeSignInEvent', () => {
  const written = (event: Parameters<typeof writeSignInEvent>[0]): string => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      writeSignInEvent(event);
      return String(write.mock.calls[0]?.[0]);
    } finally {
      write.mockRestore();
    }
  };

  it('writes one JSON line per event', () => {
    expect(written({ event: 'auth.upstream.signed_in', subjectHash: 'hash' })).toBe(
      '{"level":"info","event":"auth.upstream.signed_in","subjectHash":"hash"}\n',
    );
  });

  it.each([
    [{ event: 'auth.upstream.denied', reason: 'subject', subjectHash: 'hash' }, 'warn'],
    [{ event: 'auth.upstream.failed', stage: 'callback', reason: 'state_unknown' }, 'warn'],
    [{ event: 'auth.upstream.client_rejected', stage: 'callback', reason: 'invalid_client' }, 'error'],
  ] as const)('marks %j as %s', (event, level) => {
    expect(JSON.parse(written(event))).toEqual({ level, ...event });
  });
});

describe('tenantOriginSchemes', () => {
  it('trusts https alone on a deployed base domain', () => {
    expect(tenantOriginSchemes('taskoid.dev')).toEqual(['https']);
  });

  it('keeps the plain-http dev subdomains trusted on localhost', () => {
    expect(tenantOriginSchemes('localhost')).toEqual(['https', 'http']);
  });
});

describe('Postgres pool lifecycle', () => {
  const connectionString = 'postgresql://taskoid:s3cr%40t-pass@db.internal:5432/taskoid';

  it('reports an idle-client error instead of crashing on an unhandled error event', async () => {
    const report = vi.fn();
    const pool = createPgPool(connectionString, report);
    const failure = Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' });
    try {
      expect(() => pool.emit('error', failure)).not.toThrow();
      expect(report).toHaveBeenCalledExactlyOnceWith(failure);
    } finally {
      await pool.end();
    }
  });

  it('survives a reporter that throws', async () => {
    const pool = createPgPool(connectionString, () => {
      throw new Error('sink down');
    });
    try {
      expect(() => pool.emit('error', new Error('connection reset'))).not.toThrow();
    } finally {
      await pool.end();
    }
  });

  it('writes one JSON line without the connection string or password', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      stderrPoolErrorReporter(connectionString)(Object.assign(
        new Error(`connect to ${connectionString} failed; also postgres://other:hunter2@x/y; password s3cr@t-pass`),
        { code: 'ECONNRESET' },
      ));
      const line = String(write.mock.calls[0]?.[0]);
      expect(line.endsWith('\n')).toBe(true);
      expect(JSON.parse(line)).toEqual({
        level: 'error',
        event: 'db.pool.idle_client_error',
        code: 'ECONNRESET',
        message: 'connect to [redacted] failed; also postgres://[redacted]@x/y; password [redacted]',
      });
      expect(line).not.toContain('s3cr');
      expect(line).not.toContain('hunter2');
    } finally {
      write.mockRestore();
    }
  });

  it('redacts URL credentials even when the connection string does not parse', () => {
    expect(redactConnectionSecrets('postgresql://u:p@h/d down', 'not a url')).toBe('postgresql://[redacted]@h/d down');
  });

  it('redacts the raw URL-encoded password as well as the decoded one', () => {
    expect(redactConnectionSecrets('auth failed: password=s3cr%40t-pass; tried s3cr@t-pass and s3cr%40t-pass', connectionString))
      .toBe('auth failed: password=[redacted]; tried [redacted] and [redacted]');
  });

  it.each([
    ["host=db.internal user=taskoid password='it\\'s s3cr3t' dbname=taskoid", "it's s3cr3t", "it\\'s s3cr3t"],
    ['host=db.internal user=taskoid password=plainS3cret dbname=taskoid', 'plainS3cret', 'plainS3cret'],
  ])('redacts the password of a libpq key-value connection string %s', (libpq, unescaped, raw) => {
    const message = redactConnectionSecrets(`bad login with ${unescaped} (${raw}) for ${libpq.slice(0, 16)}`, libpq);
    expect(message).toBe('bad login with [redacted] ([redacted]) for host=db.internal');
    expect(redactConnectionSecrets(`connect failed: ${libpq}`, libpq)).toBe('connect failed: [redacted]');
  });

  it.each([
    ["connect failed: user=x password='q\\'uoted secret' host=h", "connect failed: user=x password=[redacted] host=h"],
    ['connect failed: user=x password=unquoted;host=h', 'connect failed: user=x password=[redacted];host=h'],
    ['connect failed: PASSWORD = spaced, retrying', 'connect failed: PASSWORD = [redacted], retrying'],
    ['dial postgresql://admin:hunter2@other-host/db failed', 'dial postgresql://[redacted]@other-host/db failed'],
    ['dial postgresql://other:abc@tail@host/db failed', 'dial postgresql://[redacted]@host/db failed'],
    ['postgresql://a:p1@x@h1/db1 and postgresql://b:p2@h2/db2', 'postgresql://[redacted]@h1/db1 and postgresql://[redacted]@h2/db2'],
    ['dial postgresql://a:p1@h1/db@v2 failed', 'dial postgresql://[redacted]@h1/db@v2 failed'],
    ['dial postgresql://host:5432/db failed for user@host', 'dial postgresql://host:5432/db failed for user@host'],
  ])('redacts unrelated credential diagnostics %s', (message, expected) => {
    expect(redactConnectionSecrets(message, connectionString)).toBe(expected);
  });

  it('closes the node-postgres pool once however often close is called', async () => {
    const handle = createDbHandle('node-postgres', connectionString, vi.fn());
    const first = handle.close();
    expect(handle.close()).toBe(first);
    await expect(first).resolves.toBeUndefined();
  });

  it('has nothing to close on the neon-http driver', async () => {
    await expect(createDbHandle('neon-http', connectionString).close()).resolves.toBeUndefined();
  });
});
