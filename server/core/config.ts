import { z } from 'zod';

import { DEFAULT_DEV_PORT, SIGN_IN_POLICIES } from '@taskoid/contract';
import { TENANT_CREATION_MODES } from '@taskoid/domain';

export type { SignInPolicy } from '@taskoid/contract';

/**
 * The single source of environment configuration (DECIDE F4). One module owns
 * every env key and its parse rule; the runtime server, the migrate/seed
 * composition points and observability each consume a command-specific subset,
 * so no two entry points can drift on a default or on the driver rule.
 *
 * The schemas are the shared field definitions; command-specific refinements
 * (e.g. the production hardening in `server/app/env.ts`) layer on at the
 * consuming edge.
 */

export const DEFAULT_DB_PORT = 46354;
export const DEFAULT_MAILPIT_SMTP_PORT = 46325;
export const DEFAULT_MAILPIT_API_PORT = 46380;

export const localDatabaseUrl = (port: number): string =>
  `postgresql://taskoid:taskoid@localhost:${String(port)}/taskoid`;

export const DEFAULT_DATABASE_URL = localDatabaseUrl(DEFAULT_DB_PORT);

export const localMailpitApiUrl = (port: number): string => `http://localhost:${String(port)}`;

const tcpPort = z.coerce.number().int().min(1).max(65535);
const httpUrl = z.url({ protocol: /^https?$/ });

export const parseDevPort = (value: string | undefined, fallback: number, name: string): number => {
  const parsed = tcpPort.safeParse(value === undefined || value === '' ? fallback : value);
  if (!parsed.success) throw new Error(`${name} must be a TCP port, got "${value}"`);
  return parsed.data;
};

type MailpitEnv = Readonly<Record<string, string | undefined>>;

export const resolveMailpitSmtpPort = (env: MailpitEnv): number =>
  parseDevPort(env['MAILPIT_SMTP_PORT'], DEFAULT_MAILPIT_SMTP_PORT, 'MAILPIT_SMTP_PORT');

export const resolveMailpitApiUrl = (env: MailpitEnv): string =>
  env['MAILPIT_API_URL'] === undefined || env['MAILPIT_API_URL'] === ''
    ? localMailpitApiUrl(parseDevPort(env['MAILPIT_API_PORT'], DEFAULT_MAILPIT_API_PORT, 'MAILPIT_API_PORT'))
    : httpUrl.parse(env['MAILPIT_API_URL']);

export const DEV_ONLY_SECRET = 'dev-only-secret-do-not-use-in-prod';

export const ENV_EXAMPLE_SECRET = 'change-me-to-32-random-chars-in-prod';

export const PRODUCTION_SECRET_MIN_LENGTH = 32;

export const DEFAULT_AUTH_TRUSTED_PROXIES = '10.247.0.3';

const trustedProxyEntry = z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]);

const booleanFlag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((value) => value === 'true');

const dbDriverSchema = z.enum(['node-postgres', 'neon-http']);

const databaseUrlField = z.string().default(DEFAULT_DATABASE_URL);

const migrationsSchemaField = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default('drizzle');

export const DATABASE_ROLE = /^[A-Za-z_][A-Za-z0-9_-]{0,62}$/;

const databaseRoleField = z.string().regex(DATABASE_ROLE).optional();

export const resolveDatabaseUrl = (env: Readonly<Record<string, string | undefined>>): string =>
  databaseUrlField.parse(env['DATABASE_URL']);

// Platform-follows default read once at load: neon-http under Vercel, node-postgres
// otherwise — an explicit DB_DRIVER always wins. Shared so the runtime server and
// the build-time migrate/seed points resolve the driver identically.
const dbDriverField = dbDriverSchema.default(
  process.env.VERCEL ? 'neon-http' : 'node-postgres',
);

/** Runtime server env — the full set the Hono process boots on. */
export const serverEnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(DEFAULT_DEV_PORT),
  // Self-host only: the private port the internal control-plane app binds
  // (Caddy's on-demand-TLS `ask` endpoint). Set exclusively in the compose
  // stack, where it is reachable only on the container network and never
  // published; unset elsewhere, so the internal app does not start (dev, smoke,
  // e2e and Vercel never expose the domain-check surface).
  INTERNAL_PORT: z.coerce.number().int().positive().optional(),
  INTERNAL_HOST: z.union([z.ipv4(), z.ipv6()]).default('127.0.0.1'),
  // Domain-provisioning adapter selector (composition root). `caddy` on the
  // self-host target (on-demand TLS + DNS check), `vercel` on the Vercel target
  // (per-host attach over the Domains API), `noop` everywhere else.
  DOMAIN_PROVISIONER: z.enum(['vercel', 'caddy', 'noop']).default('noop'),
  // The public target self-host tenants must point a custom domain at; the caddy
  // DomainPort's `check` verifies DNS resolves here. Set one, not both.
  SELF_HOST_TARGET_CNAME: z.string().optional(),
  SELF_HOST_TARGET_IP: z.string().optional(),
  // Vercel Domains API credentials, read only when DOMAIN_PROVISIONER=vercel is
  // selected explicitly — presence of the platform's own VERCEL* vars never
  // selects the provisioner, because the platform env carries no API token.
  // Optional here (every other target runs without them) and required by the
  // composition root, which refuses to boot on an incomplete block.
  VERCEL_TOKEN: z.string().optional(),
  VERCEL_PROJECT_ID: z.string().optional(),
  // Only for a team-owned project; omitted on a personal one.
  VERCEL_TEAM_ID: z.string().optional(),
  DATABASE_URL: databaseUrlField,
  DB_DRIVER: dbDriverField,
  DATABASE_MIGRATIONS_SCHEMA: migrationsSchemaField,
  APP_BASE_DOMAIN: z.string().default('localhost'),
  APP_BASE_URL: z.url().optional(),
  TASKOID_AUTH_MODE: z.enum(['better-auth', 'tailscale-single-owner']).default('better-auth'),
  TASKOID_TAILSCALE_OWNER_LOGIN: z.string().regex(/^[\x21-\x2b\x2d-\x7e]{1,254}$/).optional(),
  TASKOID_TAILSCALE_OWNER_USER_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/).optional(),
  TASKOID_TAILSCALE_WORKSPACE_ID: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/).optional(),
  TASKOID_TAILSCALE_TAGGED_AGENTS: z.string().optional(),
  TASKOID_TAILSCALE_LOCALAPI_SOCKET: z.string().optional(),
  TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK: booleanFlag,
  KUBERNETES_SERVICE_HOST: z.string().optional(),
  NODE_ENV: z.string().optional(),
  TENANT_CREATION: z.enum(TENANT_CREATION_MODES).default('open'),
  // Set by Vercel on every deployment (`VERCEL=1`). Presence is the "we are
  // deployed on Vercel" signal the hardening refinements key off.
  VERCEL: z.string().optional(),
  // Injected by Vercel into every deployment; previews derive their base URL
  // and trusted auth origin from these instead of per-branch env vars.
  VERCEL_URL: z.string().optional(),
  VERCEL_BRANCH_URL: z.string().optional(),
  // Vendor-neutral build attestation (mapped from VERCEL_GIT_COMMIT_SHA in the
  // platform entry so the vendor name stays contained); surfaced by /api/health*.
  APP_COMMIT_SHA: z.string().optional(),
  BETTER_AUTH_SECRET: z.string().min(16).default(DEV_ONLY_SECRET),
  SECURE_COOKIES: booleanFlag,
  AUTH_TRUSTED_PROXIES: z
    .string()
    .default(DEFAULT_AUTH_TRUSTED_PROXIES)
    .transform((value) => value.split(',').map((entry) => entry.trim()).filter((entry) => entry !== ''))
    .pipe(z.array(trustedProxyEntry).min(1)),
  // Off only in test harnesses: the e2e suite drives many sign-ins from a
  // single rate-limit bucket (no client IP behind the harness).
  AUTH_RATE_LIMIT: z
    .enum(['on', 'off'])
    .default('on')
    .transform((value) => value === 'on'),
  // Email transport selector (composition root), like DOMAIN_PROVISIONER. `smtp`
  // (default): any RFC SMTP relay via the SMTP_* block — Amazon SES SMTP creds
  // included, and in dev/CI a local Mailpit that captures real sends instead of
  // delivering (no separate dev transport). `ses`: Amazon SES directly over the
  // SESv2 HTTP API via the AWS_* block. The block for the selected transport is
  // required only when that transport is selected (fail-fast in composition);
  // SMTP auth is optional so an open local Mailpit needs no user/pass. `none`:
  // the instance sends no mail and offers nothing that would need it.
  EMAIL_TRANSPORT: z.enum(['smtp', 'ses', 'none']).default('smtp'),
  EMAIL_FROM: z.string().default('Taskoid <no-reply@localhost>'),
  // Defaults point at the dev Mailpit (docker-compose.dev.yml, SMTP on 46325), so
  // a plain local boot captures magic links with no extra config; a real deploy
  // overrides host/port/creds explicitly.
  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(DEFAULT_MAILPIT_SMTP_PORT),
  SMTP_SECURE: booleanFlag,
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  // Amazon SES direct (EMAIL_TRANSPORT=ses) — standard AWS credential env names,
  // read only by the SES email adapter's composition. Required only when `ses`
  // is selected; the AWS SDK vendor is contained to adapters/email by depcruise.
  AWS_REGION: z.string().optional(),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  // Google social sign-in (FR-26), wired only when BOTH are present — the same
  // present-both-or-dormant gating as SENTRY_DSN. Absent = the provider is off
  // and the web login page hides its button.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  SIGN_IN_POLICY: z.enum(SIGN_IN_POLICIES).default('open'),
  TOGETHER_OIDC_ISSUER: z.string().optional(),
  TOGETHER_OIDC_CLIENT_ID: z.string().optional(),
  TOGETHER_OIDC_CLIENT_SECRET: z.string().optional(),
  TOGETHER_OIDC_OWNER_SUBJECT: z.string().optional(),
  TOGETHER_OIDC_OWNER_USER_ID: z.string().optional(),
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: z.string().optional(),
  TOGETHER_OIDC_REQUIRED_CLAIMS: z.string().optional(),
  SESSION_COOKIE_SCOPE: z.enum(['base-domain', 'host']).default('base-domain'),
  TOKEN_PEPPERS: z.string().optional(),
  TOKEN_MAX_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  TOKEN_ENV: z.enum(['live', 'test', 'self']).default('self'),
  OAUTH_SERVER: z.enum(['off', 'on']).default('off'),
  OAUTH_REFRESH_RETRY_GRACE: z.enum(['off', 'on']).default('off'),
  WEB_DIST_DIR: z.string().default('dist/web'),
  ROLE: z.enum(['web', 'worker', 'all']).default('all'),
  // C4 backfill executor (§Backfills). On self-host the batch endpoint lives on
  // the network-isolated INTERNAL_PORT app; on Vercel (no private port) the same
  // batch runs behind an authenticated route on the public app, gated by this
  // strong shared secret. Unset → the public backfill route does not mount, so a
  // deploy without a secret cannot expose it. Min length keeps it un-guessable.
  INTERNAL_BACKFILL_SECRET: z.string().min(24).optional(),
});

export type ServerEnvParsed = z.output<typeof serverEnvSchema>;

const tokenPepperEntry = z.string().regex(/^[1-9][0-9]{0,3}:[\x21-\x2b\x2d-\x7e]{32,512}$/, 'Expected <version>:<at least 32 printable characters>');

export const parseTokenPeppers = (raw: string): { current: number; peppers: ReadonlyMap<number, string> } | null => {
  const peppers = new Map<number, string>();
  for (const entry of raw.split(',')) {
    if (!tokenPepperEntry.safeParse(entry).success) return null;
    const separator = entry.indexOf(':');
    const version = Number(entry.slice(0, separator));
    if (peppers.has(version)) return null;
    peppers.set(version, entry.slice(separator + 1));
  }
  return { current: Math.max(...peppers.keys()), peppers };
};

const unset = (value: string | undefined): boolean => value === undefined || value === '';

const upstreamIssuer = z.string().refine((value) => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === 'https:' || url.protocol === 'http:') &&
    url.username === '' &&
    url.password === '' &&
    !value.includes('?') &&
    !value.includes('#')
  );
}, 'Expected an http(s) URL without userinfo, query or fragment');

const requiredClaims = z
  .string()
  .transform((value, ctx): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Expected a JSON object' });
      return z.NEVER;
    }
  })
  .pipe(z.record(z.string().min(1), z.union([z.string(), z.number(), z.boolean()])));

const TOGETHER_OIDC_REQUIRED_KEYS = [
  'TOGETHER_OIDC_ISSUER',
  'TOGETHER_OIDC_CLIENT_ID',
  'TOGETHER_OIDC_CLIENT_SECRET',
  'TOGETHER_OIDC_OWNER_SUBJECT',
  'TOGETHER_OIDC_OWNER_USER_ID',
  'TOGETHER_OIDC_OWNER_WORKSPACE_ID',
] as const;

const TOGETHER_OIDC_KEYS = [...TOGETHER_OIDC_REQUIRED_KEYS, 'TOGETHER_OIDC_REQUIRED_CLAIMS'] as const;

type TogetherOidcSource = { readonly [Key in (typeof TOGETHER_OIDC_KEYS)[number]]?: string | undefined };

const togetherOidcBlockSchema = z.object({
  TOGETHER_OIDC_ISSUER: upstreamIssuer,
  TOGETHER_OIDC_CLIENT_ID: z.string().regex(/^[\x21-\x7e]{1,255}$/),
  TOGETHER_OIDC_CLIENT_SECRET: z.string().regex(/^[\x20-\x7e]{1,1024}$/),
  TOGETHER_OIDC_OWNER_SUBJECT: z.string().regex(/^[\x20-\x7e]{1,255}$/),
  TOGETHER_OIDC_OWNER_USER_ID: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/),
  TOGETHER_OIDC_OWNER_WORKSPACE_ID: z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/),
  TOGETHER_OIDC_REQUIRED_CLAIMS: requiredClaims.optional(),
});

export const togetherOidcBlockState = (source: TogetherOidcSource): 'absent' | 'partial' | 'complete' => {
  const set = TOGETHER_OIDC_KEYS.filter((key) => !unset(source[key]));
  if (set.length === 0) return 'absent';
  return TOGETHER_OIDC_REQUIRED_KEYS.every((key) => !unset(source[key])) ? 'complete' : 'partial';
};

export const missingTogetherOidcKeys = (source: TogetherOidcSource): readonly string[] =>
  TOGETHER_OIDC_REQUIRED_KEYS.filter((key) => unset(source[key]));

export const parseTogetherOidcBlock = (source: TogetherOidcSource) =>
  togetherOidcBlockSchema.safeParse({
    ...source,
    TOGETHER_OIDC_REQUIRED_CLAIMS: unset(source.TOGETHER_OIDC_REQUIRED_CLAIMS) ? undefined : source.TOGETHER_OIDC_REQUIRED_CLAIMS,
  });

/** Migration subset: connection string, driver selection, journal schema and the roles that receive grants. */
export const databaseEnvSchema = z.object({
  DATABASE_URL: databaseUrlField,
  DB_DRIVER: dbDriverField,
  DATABASE_MIGRATIONS_SCHEMA: migrationsSchemaField,
  DATABASE_APP_ROLE: databaseRoleField,
  DATABASE_BACKUP_ROLE: databaseRoleField,
}).refine((env) => env.DATABASE_APP_ROLE === undefined || env.DATABASE_APP_ROLE !== env.DATABASE_BACKUP_ROLE, {
  path: ['DATABASE_BACKUP_ROLE'],
  message: 'must differ from DATABASE_APP_ROLE: the backup role would receive write access',
});

/** Seed subset: connection string, driver selection, and the auth secret the seeder signs up with. */
export const seedEnvSchema = z.object({
  DATABASE_URL: databaseUrlField,
  DB_DRIVER: dbDriverField,
  BETTER_AUTH_SECRET: z.string().default(DEV_ONLY_SECRET),
});

export const firstAccountEnvSchema = z.object({
  DATABASE_URL: databaseUrlField,
  DB_DRIVER: z.literal('node-postgres').default('node-postgres'),
  FIRST_ACCOUNT_EMAIL: z.string().trim().toLowerCase().pipe(z.email().max(320)),
  FIRST_ACCOUNT_NAME: z.string().trim().min(1).max(120),
  FIRST_ACCOUNT_HOST: z.string().trim().toLowerCase().pipe(z.hostname()).optional(),
});

export const passwordLinkEnvSchema = serverEnvSchema
  .pick({ DATABASE_URL: true, SIGN_IN_POLICY: true, TASKOID_AUTH_MODE: true })
  .extend({ DB_DRIVER: z.literal('node-postgres').default('node-postgres'), APP_BASE_URL: z.url({ protocol: /^https?$/ }) })
  .refine((env) => env.SIGN_IN_POLICY !== 'together-only', { path: ['SIGN_IN_POLICY'], message: 'has no password sign-in' })
  .refine((env) => env.TASKOID_AUTH_MODE === 'better-auth', { path: ['TASKOID_AUTH_MODE'], message: 'has no password sign-in' });

export const linkOwnerEnvSchema = serverEnvSchema
  .pick({
    DATABASE_URL: true,
    DB_DRIVER: true,
    TOGETHER_OIDC_ISSUER: true,
    TOGETHER_OIDC_CLIENT_ID: true,
    TOGETHER_OIDC_CLIENT_SECRET: true,
    TOGETHER_OIDC_OWNER_SUBJECT: true,
    TOGETHER_OIDC_OWNER_USER_ID: true,
    TOGETHER_OIDC_OWNER_WORKSPACE_ID: true,
    TOGETHER_OIDC_REQUIRED_CLAIMS: true,
  })
  .extend({ APP_BASE_URL: z.url() });

/**
 * Observability subset. All optional — absent = no-op (dev/CI untouched):
 * an OTLP endpoint gates the tracer provider; `SENTRY_DSN` gates the Sentry
 * error sink. Each vendor is wired only when its key is present.
 */
export const observabilityEnvSchema = z.object({
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
  OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: z.string().optional(),
  OTEL_SERVICE_NAME: z.string().default('taskoid-server'),
  SENTRY_DSN: z.string().optional(),
});
