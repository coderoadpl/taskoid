import { z } from 'zod';
import { decodePublicId } from '@taskoid/domain';

import { DEV_ONLY_SECRET, serverEnvSchema, type ServerEnvParsed } from '#core/config.js';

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
};
const tailscaleSettings = z.object(tailscaleRequirements);

export const readTailscaleSettings = (env: Env) => {
  if (env.TASKOID_AUTH_MODE !== 'tailscale-single-owner') return null;
  const settings = tailscaleSettings.parse(env);
  const workspaceId = decodePublicId('wsp', settings.TASKOID_TAILSCALE_WORKSPACE_ID);
  if (workspaceId === null) throw new Error('Invalid configured Tailscale workspace ID');
  return {
    origin: settings.APP_BASE_URL,
    host: new URL(settings.APP_BASE_URL).host,
    login: settings.TASKOID_TAILSCALE_OWNER_LOGIN,
    userId: settings.TASKOID_TAILSCALE_OWNER_USER_ID,
    workspaceId,
    port: env.PORT,
  };
};

export type TailscaleSettings = NonNullable<ReturnType<typeof readTailscaleSettings>>;

// Production hardening: outside local dev the schema refuses dev-only config.
// "Deployed" = running on Vercel (VERCEL set) OR hardened cookies on (a
// self-host prod turns SECURE_COOKIES on), so local dev and the smoke/e2e
// harnesses (neither set) are never subject to these rules.
const envSchema = serverEnvSchema.superRefine((data, ctx) => {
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
    return;
  }
  const deployed = data.VERCEL !== undefined || data.SECURE_COOKIES;
  if (deployed && data.BETTER_AUTH_SECRET === DEV_ONLY_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['BETTER_AUTH_SECRET'],
      message: 'BETTER_AUTH_SECRET must be overridden with real entropy outside local dev',
    });
  }
  if (deployed && !data.SECURE_COOKIES) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['SECURE_COOKIES'],
      message: 'SECURE_COOKIES must be true outside local dev',
    });
  }
  if (data.VERCEL !== undefined && data.DB_DRIVER !== 'neon-http') {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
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
