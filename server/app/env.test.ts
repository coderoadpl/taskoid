import { readFileSync } from 'node:fs';
import { parseEnv as parseDotenv } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_DATABASE_URL,
  ENV_EXAMPLE_SECRET,
  databaseEnvSchema,
  observabilityEnvSchema,
  seedEnvSchema,
} from '#core/config.js';

import { DEV_ONLY_SECRET, loadEnv, parseEnv, readTailscaleSettings } from './env.js';

beforeEach(() => {
  vi.stubEnv('AUTH_RATE_LIMIT', undefined);
  vi.stubEnv('APP_BASE_URL', undefined);
  vi.stubEnv('VERCEL_URL', undefined);
  vi.stubEnv('SECURE_COOKIES', undefined);
  vi.stubEnv('TENANT_CREATION', undefined);
  vi.stubEnv('NODE_ENV', undefined);
  vi.stubEnv('KUBERNETES_SERVICE_HOST', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const productionSecret = 'a-real-production-secret-value-of-48-characters';

describe('loadEnv', () => {
  it('keeps the auth rate limiter on by default', () => {
    expect(loadEnv().AUTH_RATE_LIMIT).toBe(true);
  });

  it('turns the limiter off only on the explicit harness knob', () => {
    vi.stubEnv('AUTH_RATE_LIMIT', 'off');
    expect(loadEnv().AUTH_RATE_LIMIT).toBe(false);
  });

  it('derives the base URL from VERCEL_URL when APP_BASE_URL is unset', () => {
    vi.stubEnv('VERCEL_URL', 'preview-abc.vercel.app');
    expect(loadEnv().APP_BASE_URL).toBe('https://preview-abc.vercel.app');
  });

  it('prefers an explicit APP_BASE_URL over the deployment URL', () => {
    vi.stubEnv('VERCEL_URL', 'preview-abc.vercel.app');
    vi.stubEnv('APP_BASE_URL', 'https://taskoid.vercel.app');
    vi.stubEnv('SECURE_COOKIES', 'true');
    vi.stubEnv('BETTER_AUTH_SECRET', productionSecret);
    expect(loadEnv().APP_BASE_URL).toBe('https://taskoid.vercel.app');
  });

  it('parses SECURE_COOKIES as a boolean flag', () => {
    vi.stubEnv('SECURE_COOKIES', 'true');
    vi.stubEnv('BETTER_AUTH_SECRET', productionSecret);
    expect(loadEnv().SECURE_COOKIES).toBe(true);
  });

  it('exposes the commit SHA when set, undefined otherwise', () => {
    expect(loadEnv().APP_COMMIT_SHA).toBeUndefined();
    vi.stubEnv('APP_COMMIT_SHA', 'deadbeef');
    expect(loadEnv().APP_COMMIT_SHA).toBe('deadbeef');
  });

  it('defaults tenant creation to open and accepts only declared modes', () => {
    expect(loadEnv().TENANT_CREATION).toBe('open');
    expect(parseEnv({ ...localDev(), TENANT_CREATION: 'staff' }).success).toBe(true);
    expect(parseEnv({ ...localDev(), TENANT_CREATION: 'closed' }).success).toBe(true);
    expect(parseEnv({ ...localDev(), TENANT_CREATION: 'invalid' }).success).toBe(false);
  });
});

// A minimal source that parses clean in local dev (neither deploy signal set).
const localDev = (): NodeJS.ProcessEnv => ({
  DB_DRIVER: 'node-postgres',
  BETTER_AUTH_SECRET: DEV_ONLY_SECRET,
});

// A minimal source that parses clean once deployed on Vercel.
const deployed = (): NodeJS.ProcessEnv => ({
  VERCEL: '1',
  DB_DRIVER: 'neon-http',
  SECURE_COOKIES: 'true',
  BETTER_AUTH_SECRET: productionSecret,
});

const tailscaleEnv = {
  TASKOID_AUTH_MODE: 'tailscale-single-owner',
  APP_BASE_URL: 'https://service.example-tailnet.ts.net',
  TASKOID_TAILSCALE_OWNER_LOGIN: 'owner@example.test',
  TASKOID_TAILSCALE_OWNER_USER_ID: 'owner-fixture',
  TASKOID_TAILSCALE_WORKSPACE_ID: 'wsp_01kc000000e008000000000022',
};

describe('Tailscale configuration', () => {
  it('is off by default and accepts only known modes', () => {
    expect(loadEnv().TASKOID_AUTH_MODE).toBe('better-auth');
    expect(parseEnv({ TASKOID_AUTH_MODE: 'unknown' }).success).toBe(false);
    expect(parseEnv(tailscaleEnv).success).toBe(true);
    expect(parseEnv({ ...tailscaleEnv, APP_BASE_URL: tailscaleEnv.APP_BASE_URL + ':10443' }).success).toBe(true);
  });

  it.each(Object.keys(tailscaleEnv).filter((key) => key !== 'TASKOID_AUTH_MODE'))('requires %s explicitly', (key) => {
    expect(parseEnv({ ...tailscaleEnv, [key]: undefined }).success).toBe(false);
  });

  it.each([
    'http://service.example-tailnet.ts.net', 'https://service.example-tailnet.ts.net:443',
    'https://service.example-tailnet.ts.net/', 'https://service.example-tailnet.ts.net/a',
    'https://service.example-tailnet.ts.net?query=1', 'https://service.example-tailnet.ts.net#anchor',
    'https://service.example-tailnet.ts.net.example.test', 'https://TS.NET',
  ])('rejects a noncanonical origin %s', (url) => {
    expect(parseEnv({ ...tailscaleEnv, APP_BASE_URL: url }).success).toBe(false);
  });

  it.each([
    ['VERCEL', '1'], ['VERCEL_URL', 'fixture.example.test'], ['VERCEL_BRANCH_URL', 'fixture.example.test'],
    ['DOMAIN_PROVISIONER', 'caddy'], ['DOMAIN_PROVISIONER', 'vercel'], ['ROLE', 'worker'],
    ['INTERNAL_PORT', '46318'], ['INTERNAL_BACKFILL_SECRET', 'not-an-actual-secret-value'],
  ])('rejects incompatible %s=%s', (key, value) => {
    expect(parseEnv({ ...tailscaleEnv, [key]: value }).success).toBe(false);
  });

  it('leaves tagged agents disabled without an allow-list', () => {
    const env = parseEnv(tailscaleEnv);
    if (!env.success) throw env.error;
    expect(readTailscaleSettings({ ...env.data, APP_BASE_URL: tailscaleEnv.APP_BASE_URL })).toMatchObject({
      taggedAgents: new Map(), localApiSocket: null,
    });
    expect(parseEnv({ ...tailscaleEnv, TASKOID_TAILSCALE_LOCALAPI_SOCKET: '/run/tailscaled.sock' }).success).toBe(false);
  });

  it.each([undefined, '/run/custom-tailscaled.sock'])('resolves the allow-list, tailnet and socket (%s)', (socket) => {
    const origin = tailscaleEnv.APP_BASE_URL + ':10443';
    const env = parseEnv({
      ...tailscaleEnv, APP_BASE_URL: origin, TASKOID_TAILSCALE_TAGGED_AGENTS: 'tag:my-host=fixture-host', TASKOID_TAILSCALE_LOCALAPI_SOCKET: socket,
    });
    if (!env.success) throw env.error;
    expect(readTailscaleSettings({ ...env.data, APP_BASE_URL: origin })).toMatchObject({
      host: 'service.example-tailnet.ts.net:10443', tailnetSuffix: 'example-tailnet.ts.net',
      taggedAgents: new Map([['tag:my-host', 'fixture-host']]), localApiSocket: socket ?? '/var/run/tailscale/tailscaled.sock',
    });
  });

  it.each(['relative.sock', '', '/run/bad\u0000.sock'])('rejects an invalid LocalAPI socket path (%j)', (socket) => {
    expect(parseEnv({ ...tailscaleEnv, TASKOID_TAILSCALE_TAGGED_AGENTS: 'tag:my-host=fixture-host', TASKOID_TAILSCALE_LOCALAPI_SOCKET: socket }).success).toBe(false);
  });

  it('does not consume tagged-agent settings in Better Auth mode', () => {
    const vars = { TASKOID_TAILSCALE_TAGGED_AGENTS: 'not-a-mapping', TASKOID_TAILSCALE_LOCALAPI_SOCKET: 'relative.sock' };
    const env = parseEnv({ ...localDev(), ...vars });
    if (!env.success) throw env.error;
    expect(readTailscaleSettings({ ...env.data, APP_BASE_URL: tailscaleEnv.APP_BASE_URL })).toBeNull();
    expect(parseEnv({ ...tailscaleEnv, TASKOID_TAILSCALE_TAGGED_AGENTS: vars.TASKOID_TAILSCALE_TAGGED_AGENTS }).success).toBe(false);
  });

  it('refuses to boot inside a Kubernetes pod, whose containers share loopback', () => {
    const result = parseEnv({ ...tailscaleEnv, KUBERNETES_SERVICE_HOST: '10.96.0.1' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.flatten().fieldErrors.KUBERNETES_SERVICE_HOST?.[0]).toMatch(/TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK=true/);
    }
  });

  it('boots inside a Kubernetes pod only on the explicit opt-in', () => {
    const inPod = { ...tailscaleEnv, KUBERNETES_SERVICE_HOST: '10.96.0.1' };
    expect(parseEnv({ ...inPod, TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK: 'true' }).success).toBe(true);
    expect(parseEnv({ ...inPod, TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK: 'false' }).success).toBe(false);
    expect(parseEnv({ ...inPod, TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK: 'yes' }).success).toBe(false);
    expect(parseEnv({ ...tailscaleEnv, KUBERNETES_SERVICE_HOST: '' }).success).toBe(true);
  });

  it('changes nothing but the pod refusal on the opt-in', () => {
    const settings = (vars: NodeJS.ProcessEnv) => {
      const env = parseEnv(vars);
      if (!env.success) throw env.error;
      return readTailscaleSettings({ ...env.data, APP_BASE_URL: tailscaleEnv.APP_BASE_URL });
    };
    const optIn = { KUBERNETES_SERVICE_HOST: '10.96.0.1', TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK: 'true' };
    expect(settings({ ...tailscaleEnv, ...optIn })).toEqual(settings(tailscaleEnv));
    expect(settings({ ...localDev(), ...optIn })).toBeNull();
    expect(parseEnv({ ...tailscaleEnv, ...optIn, TASKOID_TAILSCALE_OWNER_LOGIN: undefined }).success).toBe(false);
  });

  it('leaves Better Auth mode unaffected inside Kubernetes', () => {
    expect(parseEnv({ ...localDev(), KUBERNETES_SERVICE_HOST: '10.96.0.1' }).success).toBe(true);
  });

  it('rejects the serverless entry even if there is no platform env marker', () => {
    for (const [key, value] of Object.entries(tailscaleEnv)) vi.stubEnv(key, value);
    expect(() => loadEnv('serverless')).toThrow('requires the native Node listener');
  });
});

describe('production env hardening (B2)', () => {
  it('accepts the dev-only defaults in local dev', () => {
    expect(parseEnv(localDev()).success).toBe(true);
  });

  it('accepts a fully hardened Vercel deployment', () => {
    expect(parseEnv(deployed()).success).toBe(true);
  });

  describe('the dev-only BETTER_AUTH_SECRET sentinel', () => {
    it('is allowed in local dev', () => {
      expect(parseEnv({ ...localDev(), BETTER_AUTH_SECRET: DEV_ONLY_SECRET }).success).toBe(true);
    });

    it('is refused on Vercel', () => {
      const result = parseEnv({ ...deployed(), BETTER_AUTH_SECRET: DEV_ONLY_SECRET });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.flatten().fieldErrors.BETTER_AUTH_SECRET).toBeDefined();
      }
    });

    it('is refused whenever SECURE_COOKIES is on (self-host prod)', () => {
      const result = parseEnv({
        DB_DRIVER: 'node-postgres',
        SECURE_COOKIES: 'true',
        BETTER_AUTH_SECRET: DEV_ONLY_SECRET,
      });
      expect(result.success).toBe(false);
    });
  });

  describe('SECURE_COOKIES=false', () => {
    it('is allowed in local dev', () => {
      expect(parseEnv({ ...localDev(), SECURE_COOKIES: 'false' }).success).toBe(true);
    });

    it('is refused on Vercel', () => {
      const result = parseEnv({ ...deployed(), SECURE_COOKIES: 'false' });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.flatten().fieldErrors.SECURE_COOKIES).toBeDefined();
      }
    });
  });

  describe('production detection', () => {
    const selfHost = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
      DB_DRIVER: 'node-postgres',
      APP_BASE_DOMAIN: 'taskoid.example.test',
      APP_BASE_URL: 'https://taskoid.example.test',
      SECURE_COOKIES: 'true',
      BETTER_AUTH_SECRET: productionSecret,
      ...overrides,
    });
    const fieldErrors = (source: NodeJS.ProcessEnv) => {
      const result = parseEnv(source);
      return result.success ? {} : result.error.flatten().fieldErrors;
    };

    it('accepts a hardened self-host deployment', () => {
      expect(parseEnv(selfHost()).success).toBe(true);
      expect(parseEnv(selfHost({ NODE_ENV: 'production' })).success).toBe(true);
    });

    it('treats an https APP_BASE_URL as production', () => {
      const errors = fieldErrors(selfHost({ SECURE_COOKIES: 'false', BETTER_AUTH_SECRET: DEV_ONLY_SECRET }));
      expect(errors.SECURE_COOKIES).toBeDefined();
      expect(errors.BETTER_AUTH_SECRET).toBeDefined();
    });

    it('treats NODE_ENV=production on a real domain as production', () => {
      const errors = fieldErrors(selfHost({
        APP_BASE_URL: 'http://taskoid.example.test', SECURE_COOKIES: 'false', NODE_ENV: 'production',
      }));
      expect(errors.SECURE_COOKIES).toBeDefined();
    });

    it.each([
      ['a base domain', { APP_BASE_DOMAIN: 'taskoid.example.test' }],
      ['a base URL', { APP_BASE_URL: 'http://taskoid.example.test:46317' }],
    ])('treats NODE_ENV=production with %s off localhost as production', (_label, overrides) => {
      expect(parseEnv({ ...localDev(), NODE_ENV: 'production', ...overrides }).success).toBe(false);
    });

    it.each([undefined, 'http://localhost:46317', 'http://127.0.0.1:46317', 'http://[::1]:46317'])(
      'keeps the stock localhost Docker stack playable under NODE_ENV=production (%s)', (url) => {
        expect(parseEnv({
          DB_DRIVER: 'node-postgres', NODE_ENV: 'production', APP_BASE_DOMAIN: 'localhost',
          APP_BASE_URL: url, SECURE_COOKIES: 'false', BETTER_AUTH_SECRET: ENV_EXAMPLE_SECRET,
        }).success).toBe(true);
      },
    );

    it('keeps the copied .env.example parseable as a local stack and refuses its secret in production', () => {
      const example = parseDotenv(readFileSync(new URL('../../.env.example', import.meta.url), 'utf8'));
      expect(example.BETTER_AUTH_SECRET).toBe(ENV_EXAMPLE_SECRET);
      expect(parseEnv({ ...example, NODE_ENV: 'production' }).success).toBe(true);
      expect(fieldErrors({ ...example, ...selfHost({ BETTER_AUTH_SECRET: example.BETTER_AUTH_SECRET }) }).BETTER_AUTH_SECRET?.[0])
        .toMatch(/real entropy/);
    });

    it('refuses the .env.example placeholder secret on Vercel', () => {
      expect(fieldErrors({ ...deployed(), BETTER_AUTH_SECRET: ENV_EXAMPLE_SECRET }).BETTER_AUTH_SECRET).toBeDefined();
    });

    it('refuses a production secret shorter than 32 characters', () => {
      expect(fieldErrors(selfHost({ BETTER_AUTH_SECRET: 'x'.repeat(31) })).BETTER_AUTH_SECRET?.[0]).toMatch(/at least 32/);
      expect(parseEnv(selfHost({ BETTER_AUTH_SECRET: 'x'.repeat(32) })).success).toBe(true);
    });

    it('still accepts a short non-placeholder secret in local dev', () => {
      expect(parseEnv({ ...localDev(), BETTER_AUTH_SECRET: 'local-dev-secret-16' }).success).toBe(true);
    });
  });

  describe('INTERNAL_HOST', () => {
    it('defaults the internal listener to IPv4 loopback', () => {
      const result = parseEnv(localDev());
      expect(result.success && result.data.INTERNAL_HOST).toBe('127.0.0.1');
    });

    it.each(['0.0.0.0', '::', '10.247.0.2'])('accepts the IP literal %s', (host) => {
      const result = parseEnv({ ...localDev(), INTERNAL_HOST: host });
      expect(result.success && result.data.INTERNAL_HOST).toBe(host);
    });

    it('refuses a hostname', () => {
      expect(parseEnv({ ...localDev(), INTERNAL_HOST: 'app.internal' }).success).toBe(false);
    });
  });

  it('refuses an invalid AUTH_TRUSTED_PROXIES entry at boot', () => {
    expect(parseEnv({ ...localDev(), AUTH_TRUSTED_PROXIES: '10.0.0.0/24,proxy.example.test' }).success).toBe(false);
    const result = parseEnv({ ...localDev(), AUTH_TRUSTED_PROXIES: '10.0.0.0/24' });
    expect(result.success && result.data.AUTH_TRUSTED_PROXIES).toEqual(['10.0.0.0/24']);
  });

  it.each(['0.0.0.0/0', '::/0', '::/8', '::ffff:10.0.0.0/8', '::ffff:10.0.0.0/104', '::ffff:a00:0/104', '10.0.0.0/24,::/0'])(
    'refuses the AUTH_TRUSTED_PROXIES subnet %s, which trusts more than it reads', (value) => {
      const result = parseEnv({ ...localDev(), AUTH_TRUSTED_PROXIES: value });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.flatten().fieldErrors.AUTH_TRUSTED_PROXIES).toHaveLength(1);
    },
  );

  it.each(['10.0.0.0/8', 'fd00::/8', '::1/128', '::ffff:10.0.0.7', '10.42.0.0/16,fd00:42::/56'])('accepts the AUTH_TRUSTED_PROXIES value %s', (value) => {
    expect(parseEnv({ ...localDev(), AUTH_TRUSTED_PROXIES: value }).success).toBe(true);
  });

  describe('DB_DRIVER on Vercel', () => {
    it('accepts neon-http', () => {
      expect(parseEnv({ ...deployed(), DB_DRIVER: 'neon-http' }).success).toBe(true);
    });

    it('refuses node-postgres', () => {
      const result = parseEnv({ ...deployed(), DB_DRIVER: 'node-postgres' });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.flatten().fieldErrors.DB_DRIVER).toBeDefined();
      }
    });

    it('leaves node-postgres untouched off Vercel', () => {
      expect(parseEnv({ ...localDev(), DB_DRIVER: 'node-postgres' }).success).toBe(true);
    });
  });
});

describe('domain provisioner selection (US-020)', () => {
  it('defaults to noop and leaves the Vercel credential block unset', () => {
    const result = parseEnv(localDev());
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.DOMAIN_PROVISIONER).toBe('noop');
      expect(result.data.VERCEL_TOKEN).toBeUndefined();
      expect(result.data.VERCEL_PROJECT_ID).toBeUndefined();
      expect(result.data.VERCEL_TEAM_ID).toBeUndefined();
    }
  });

  it('takes vercel with its credential block (the composition root enforces completeness)', () => {
    const result = parseEnv({
      ...localDev(),
      DOMAIN_PROVISIONER: 'vercel',
      VERCEL_TOKEN: 'token-value',
      VERCEL_PROJECT_ID: 'prj_123',
      VERCEL_TEAM_ID: 'team_42',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.DOMAIN_PROVISIONER).toBe('vercel');
      expect(result.data.VERCEL_PROJECT_ID).toBe('prj_123');
    }
  });

  it('refuses an unknown provisioner', () => {
    expect(parseEnv({ ...localDev(), DOMAIN_PROVISIONER: 'cloudflare' }).success).toBe(false);
  });

  // The platform's own VERCEL flag says nothing about domain provisioning: it
  // carries no API token, so it must not select the vercel adapter.
  it('stays on noop on a Vercel deployment that set no provisioner', () => {
    const result = parseEnv(deployed());
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.DOMAIN_PROVISIONER).toBe('noop');
  });
});

// The command-specific subsets (DECIDE F4): each entry point parses only the
// keys it needs, off the one shared config module, with the shared defaults.
describe('config subsets', () => {
  it('the database subset defaults the connection string and the driver', () => {
    const parsed = databaseEnvSchema.parse({});
    expect(parsed.DATABASE_URL).toBe(DEFAULT_DATABASE_URL);
    expect(parsed.DB_DRIVER).toBe('node-postgres');
  });

  it('the database subset takes an explicit driver', () => {
    expect(databaseEnvSchema.parse({ DB_DRIVER: 'neon-http' }).DB_DRIVER).toBe('neon-http');
    expect(databaseEnvSchema.safeParse({ DATABASE_APP_ROLE: 'app', DATABASE_BACKUP_ROLE: 'backup' }).success).toBe(true);
    expect(databaseEnvSchema.safeParse({ DATABASE_APP_ROLE: 'app', DATABASE_BACKUP_ROLE: 'app' }).success).toBe(false);
  });

  it('the seed subset defaults the URL and the dev secret', () => {
    const parsed = seedEnvSchema.parse({});
    expect(parsed.DATABASE_URL).toBe(DEFAULT_DATABASE_URL);
    expect(parsed.BETTER_AUTH_SECRET).toBe(DEV_ONLY_SECRET);
  });

  it('the observability subset defaults the service name and leaves endpoints unset', () => {
    const parsed = observabilityEnvSchema.parse({});
    expect(parsed.OTEL_SERVICE_NAME).toBe('taskoid-server');
    expect(parsed.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(parsed.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT).toBeUndefined();
  });
});

describe('OAUTH_REFRESH_RETRY_GRACE', () => {
  it('is off by default and accepts only on and off', () => {
    const parsed = parseEnv(localDev());
    expect(parsed.success && parsed.data.OAUTH_REFRESH_RETRY_GRACE).toBe('off');
    expect(parseEnv({ ...localDev(), OAUTH_REFRESH_RETRY_GRACE: 'on' }).success).toBe(true);
    expect(parseEnv({ ...localDev(), OAUTH_REFRESH_RETRY_GRACE: 'yes' }).success).toBe(false);
  });
});

describe('OAUTH_SERVER', () => {
  const peppers = { TOKEN_PEPPERS: `1:${'p'.repeat(32)}` };

  it('is off by default and accepts on with token peppers', () => {
    const parsed = parseEnv(localDev());
    expect(parsed.success && parsed.data.OAUTH_SERVER).toBe('off');
    expect(parseEnv({ ...localDev(), ...peppers, OAUTH_SERVER: 'on' }).success).toBe(true);
    expect(parseEnv({ ...deployed(), ...peppers, OAUTH_SERVER: 'on', APP_BASE_URL: 'https://taskoid.example' }).success).toBe(true);
  });

  it.each([
    ['without token peppers', { ...localDev(), OAUTH_SERVER: 'on' }],
    ['over plain http when deployed', { ...deployed(), ...peppers, OAUTH_SERVER: 'on', APP_BASE_URL: 'http://taskoid.example' }],
    ['in tailscale-single-owner mode', { ...tailscaleEnv, ...peppers, OAUTH_SERVER: 'on' }],
    ['with an unknown value', { ...localDev(), OAUTH_SERVER: 'yes' }],
  ])('is refused %s', (_label, source) => {
    expect(parseEnv(source).success).toBe(false);
  });
});
