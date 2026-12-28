import { z } from 'zod';
import { decodePublicId } from '@taskoid/domain';

import {
  DEV_ONLY_SECRET,
  ENV_EXAMPLE_SECRET,
  missingTogetherOidcKeys,
  parseTogetherOidcBlock,
  parseTokenPeppers,
  PRODUCTION_SECRET_MIN_LENGTH,
  serverEnvSchema,
  togetherOidcBlockState,
  type ServerEnvParsed,
} from '#core/config.js';
import { taggedAgentsSchema } from '#core/tagged-agent.js';
import { trustedProxyProblem } from './auth-network.js';

export { DEV_ONLY_SECRET };

const dnsLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const tailscaleOrigin = new RegExp(`^https://(?:${dnsLabel}\\.){2,}ts\\.net(?::[1-9][0-9]{0,4})?$`);
const tailscaleRequirements = {
  APP_BASE_URL: z.string().refine((value) => {
    if (!tailscaleOrigin.test(value) || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.hostname.length <= 253 && url.port !== '80' && url.origin === value;
  }, 'Expected a canonical HTTPS .ts.net origin, with a non-default Serve port if used'),
  TASKOID_TAILSCALE_OWNER_LOGIN: serverEnvSchema.shape.TASKOID_TAILSCALE_OWNER_LOGIN.unwrap(),
  TASKOID_TAILSCALE_OWNER_USER_ID: serverEnvSchema.shape.TASKOID_TAILSCALE_OWNER_USER_ID.unwrap(),
  TASKOID_TAILSCALE_WORKSPACE_ID: serverEnvSchema.shape.TASKOID_TAILSCALE_WORKSPACE_ID.unwrap(),
  TASKOID_TAILSCALE_TAGGED_AGENTS: taggedAgentsSchema,
  TASKOID_TAILSCALE_LOCALAPI_SOCKET: serverEnvSchema.shape.TASKOID_TAILSCALE_LOCALAPI_SOCKET.unwrap()
    .refine((path) => path.startsWith('/') && !path.includes('\u0000'), 'Expected an absolute Unix socket path').optional(),
};
const tailscaleSettings = z.object(tailscaleRequirements).refine(
  (settings) => settings.TASKOID_TAILSCALE_LOCALAPI_SOCKET === undefined || settings.TASKOID_TAILSCALE_TAGGED_AGENTS.size > 0,
  { path: ['TASKOID_TAILSCALE_LOCALAPI_SOCKET'], message: 'Requires TASKOID_TAILSCALE_TAGGED_AGENTS' },
);

export const readTailscaleSettings = (env: Env) => {
  if (env.TASKOID_AUTH_MODE !== 'tailscale-single-owner') return null;
  const settings = tailscaleSettings.parse(env);
  const workspaceId = decodePublicId('wsp', settings.TASKOID_TAILSCALE_WORKSPACE_ID);
  if (workspaceId === null) throw new Error('Invalid configured Tailscale workspace ID');
  const url = new URL(settings.APP_BASE_URL);
  const taggedAgents: ReadonlyMap<string, string> = settings.TASKOID_TAILSCALE_TAGGED_AGENTS;
  return {
    origin: settings.APP_BASE_URL,
    host: url.host,
    login: settings.TASKOID_TAILSCALE_OWNER_LOGIN,
    userId: settings.TASKOID_TAILSCALE_OWNER_USER_ID,
    workspaceId,
    port: env.PORT,
    taggedAgents,
    tailnetSuffix: url.hostname.split('.').slice(1).join('.'),
    localApiSocket: taggedAgents.size > 0 ? settings.TASKOID_TAILSCALE_LOCALAPI_SOCKET ?? '/var/run/tailscale/tailscaled.sock' : null,
  };
};

export type TailscaleSettings = NonNullable<ReturnType<typeof readTailscaleSettings>>;

const isDeployed = (data: Pick<ServerEnvParsed, 'VERCEL' | 'SECURE_COOKIES'>): boolean =>
  data.VERCEL !== undefined || data.SECURE_COOKIES;

const refineUpstreamSignIn = (data: ServerEnvParsed, ctx: z.RefinementCtx): void => {
  const refuse = (key: keyof ServerEnvParsed, message: string): void => {
    ctx.addIssue({ code: 'custom', path: [key], message });
  };
  const block = togetherOidcBlockState(data);
  const togetherOnly = data.SIGN_IN_POLICY === 'together-only';
  if (data.TASKOID_AUTH_MODE === 'tailscale-single-owner') {
    if (togetherOnly) refuse('SIGN_IN_POLICY', 'together-only is incompatible with tailscale-single-owner mode');
    if (block !== 'absent') refuse('TOGETHER_OIDC_ISSUER', 'The TOGETHER_OIDC_* block is incompatible with tailscale-single-owner mode');
    return;
  }
  if (block === 'partial') {
    for (const key of missingTogetherOidcKeys(data)) ctx.addIssue({ code: 'custom', path: [key], message: 'The TOGETHER_OIDC_* block is all-or-nothing' });
  }
  if (block === 'complete') {
    const parsed = parseTogetherOidcBlock(data);
    if (!parsed.success) {
      for (const { path, message } of parsed.error.issues) ctx.addIssue({ code: 'custom', path: [...path], message });
    } else if (isDeployed(data) && !parsed.data.TOGETHER_OIDC_ISSUER.startsWith('https://')) {
      refuse('TOGETHER_OIDC_ISSUER', 'TOGETHER_OIDC_ISSUER must be https outside local dev');
    }
  }
  if (!togetherOnly) return;
  if (block !== 'complete') refuse('SIGN_IN_POLICY', 'together-only requires the complete TOGETHER_OIDC_* block');
  if (data.APP_BASE_URL === undefined || !data.APP_BASE_URL.startsWith('https://')) {
    refuse('APP_BASE_URL', 'together-only requires an https APP_BASE_URL');
  }
  if (!data.SECURE_COOKIES) refuse('SECURE_COOKIES', 'together-only requires SECURE_COOKIES=true');
  if (data.TENANT_CREATION !== 'closed') refuse('TENANT_CREATION', 'together-only requires TENANT_CREATION=closed');
};

/** `localhost` play outside a production build is the one place closed registration runs without TLS. */
const refineClosedRegistration = (data: ServerEnvParsed, ctx: z.RefinementCtx): void => {
  if (data.SIGN_IN_POLICY !== 'closed-registration') return;
  const refuse = (key: keyof ServerEnvParsed, message: string): void => {
    ctx.addIssue({ code: 'custom', path: [key], message });
  };
  if (data.TASKOID_AUTH_MODE === 'tailscale-single-owner') {
    refuse('SIGN_IN_POLICY', 'closed-registration is incompatible with tailscale-single-owner mode');
    return;
  }
  if (data.TENANT_CREATION !== 'closed') refuse('TENANT_CREATION', 'closed-registration requires TENANT_CREATION=closed');
  if (isLocalPlay(data) && data.NODE_ENV !== 'production' && !isDeployed(data)) return;
  if (data.APP_BASE_URL === undefined || !data.APP_BASE_URL.startsWith('https://')) {
    refuse('APP_BASE_URL', 'closed-registration requires an https APP_BASE_URL');
  }
  if (!data.SECURE_COOKIES) refuse('SECURE_COOKIES', 'closed-registration requires SECURE_COOKIES=true');
  if (!data.AUTH_RATE_LIMIT) refuse('AUTH_RATE_LIMIT', 'closed-registration requires AUTH_RATE_LIMIT=on');
};

const refineOAuthServer = (data: ServerEnvParsed, ctx: z.RefinementCtx): void => {
  if (data.OAUTH_SERVER === 'off') return;
  const refuse = (key: keyof ServerEnvParsed, message: string): void => {
    ctx.addIssue({ code: 'custom', path: [key], message });
  };
  if (data.TASKOID_AUTH_MODE === 'tailscale-single-owner') refuse('OAUTH_SERVER', 'The OAuth server is incompatible with tailscale-single-owner mode');
  if (data.TOKEN_PEPPERS === undefined) refuse('TOKEN_PEPPERS', 'OAUTH_SERVER=on requires TOKEN_PEPPERS');
  if (isDeployed(data) && data.APP_BASE_URL !== undefined && !data.APP_BASE_URL.startsWith('https://')) {
    refuse('APP_BASE_URL', 'OAUTH_SERVER=on requires an https APP_BASE_URL outside local dev');
  }
};

export const readTogetherSettings = (env: Env) => {
  if (env.TASKOID_AUTH_MODE !== 'better-auth' || togetherOidcBlockState(env) === 'absent') return null;
  const parsed = parseTogetherOidcBlock(env);
  if (!parsed.success) throw new Error('Invalid TOGETHER_OIDC_* block');
  return {
    issuer: parsed.data.TOGETHER_OIDC_ISSUER,
    clientId: parsed.data.TOGETHER_OIDC_CLIENT_ID,
    clientSecret: parsed.data.TOGETHER_OIDC_CLIENT_SECRET,
    ownerSubject: parsed.data.TOGETHER_OIDC_OWNER_SUBJECT,
    ownerUserId: parsed.data.TOGETHER_OIDC_OWNER_USER_ID,
    requiredClaims: parsed.data.TOGETHER_OIDC_REQUIRED_CLAIMS ?? {},
    insecureIssuerAllowed: !isDeployed(env),
  };
};

const PLACEHOLDER_SECRETS: ReadonlySet<string> = new Set([DEV_ONLY_SECRET, ENV_EXAMPLE_SECRET]);
const LOOPBACK_HOSTNAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

const isLocalPlay = (data: ServerEnvParsed) =>
  data.APP_BASE_DOMAIN === 'localhost' &&
  (data.APP_BASE_URL === undefined || (URL.canParse(data.APP_BASE_URL) && LOOPBACK_HOSTNAMES.has(new URL(data.APP_BASE_URL).hostname)));

// The Docker image always sets NODE_ENV=production, so a stock `cp .env.example .env`
// stack on localhost (CI docker-smoke, local demos) stays playable; anything else
// carrying a production signal must be hardened.
const isProductionEnv = (data: ServerEnvParsed): boolean =>
  data.VERCEL !== undefined ||
  data.SECURE_COOKIES ||
  data.APP_BASE_URL?.startsWith('https://') === true ||
  (data.NODE_ENV === 'production' && !isLocalPlay(data));

const envSchema = serverEnvSchema.superRefine((data, ctx) => {
  refineUpstreamSignIn(data, ctx);
  refineClosedRegistration(data, ctx);
  refineOAuthServer(data, ctx);
  for (const message of data.AUTH_TRUSTED_PROXIES.flatMap((entry) => trustedProxyProblem(entry) ?? [])) {
    ctx.addIssue({ code: 'custom', path: ['AUTH_TRUSTED_PROXIES'], message });
  }
  if (data.TOKEN_PEPPERS !== undefined && parseTokenPeppers(data.TOKEN_PEPPERS) === null) {
    ctx.addIssue({ code: 'custom', path: ['TOKEN_PEPPERS'], message: 'TOKEN_PEPPERS must be unique comma-separated <version>:<secret of 32+ characters> entries' });
  }
  if (data.TASKOID_AUTH_MODE === 'tailscale-single-owner') {
    const settings = tailscaleSettings.safeParse(data);
    if (!settings.success) for (const { path, message } of settings.error.issues) ctx.addIssue({ code: 'custom', path: [...path], message });
    const incompatible = {
      VERCEL: data.VERCEL !== undefined || data.VERCEL_URL !== undefined || data.VERCEL_BRANCH_URL !== undefined,
      DOMAIN_PROVISIONER: data.DOMAIN_PROVISIONER !== 'noop',
      INTERNAL_PORT: data.INTERNAL_PORT !== undefined,
      INTERNAL_BACKFILL_SECRET: data.INTERNAL_BACKFILL_SECRET !== undefined,
      ROLE: data.ROLE === 'worker',
    };
    for (const [key, rejected] of Object.entries(incompatible)) {
      if (rejected) ctx.addIssue({ code: 'custom', path: [key], message: 'Incompatible with tailscale-single-owner mode' });
    }
    if ((data.KUBERNETES_SERVICE_HOST ?? '') !== '' && !data.TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK) {
      ctx.addIssue({
        code: 'custom',
        path: ['KUBERNETES_SERVICE_HOST'],
        message:
          'tailscale-single-owner trusts every loopback caller, and containers in a Kubernetes pod share loopback; ' +
          'set TASKOID_TAILSCALE_ALLOW_KUBERNETES_LOOPBACK=true only if no other container in the pod is untrusted',
      });
    }
    return;
  }
  const production = isProductionEnv(data);
  if (production && PLACEHOLDER_SECRETS.has(data.BETTER_AUTH_SECRET)) {
    ctx.addIssue({
      code: 'custom',
      path: ['BETTER_AUTH_SECRET'],
      message: 'BETTER_AUTH_SECRET must be overridden with real entropy outside local dev',
    });
  } else if (production && data.BETTER_AUTH_SECRET.length < PRODUCTION_SECRET_MIN_LENGTH) {
    ctx.addIssue({
      code: 'custom',
      path: ['BETTER_AUTH_SECRET'],
      message: `BETTER_AUTH_SECRET must be at least ${String(PRODUCTION_SECRET_MIN_LENGTH)} characters in production`,
    });
  }
  if (production && !data.SECURE_COOKIES) {
    ctx.addIssue({
      code: 'custom',
      path: ['SECURE_COOKIES'],
      message: 'SECURE_COOKIES must be true outside local dev',
    });
  }
  if (data.VERCEL !== undefined && data.DB_DRIVER !== 'neon-http') {
    ctx.addIssue({
      code: 'custom',
      path: ['DB_DRIVER'],
      message: 'DB_DRIVER must be neon-http on Vercel',
    });
  }
});

export type Env = ServerEnvParsed & { APP_BASE_URL: string };

/** Pure boundary parse (no process.exit) so both success and refusal are unit-testable. */
export const parseEnv = (source: NodeJS.ProcessEnv = process.env) => envSchema.safeParse(source);

export const loadEnv = (runtime: 'native-node' | 'serverless' = 'native-node'): Env => {
  const parsed = parseEnv();
  if (!parsed.success) {
    console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
    process.exit(1);
  }
  if (runtime === 'serverless' && parsed.data.TASKOID_AUTH_MODE === 'tailscale-single-owner') {
    throw new Error('tailscale-single-owner requires the native Node listener');
  }
  // Environment precedence for the public base URL: explicit APP_BASE_URL
  // (production alias) → the deployment's own Vercel URL (previews/staging,
  // no per-branch vars needed) → local dev.
  const APP_BASE_URL =
    parsed.data.APP_BASE_URL ??
    (parsed.data.VERCEL_URL ? `https://${parsed.data.VERCEL_URL}` : 'http://localhost:46317');
  return { ...parsed.data, APP_BASE_URL };
};
