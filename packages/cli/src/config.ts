import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, parse, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import { DEFAULT_DEV_PORT } from '@taskoid/contract';

import { oauthCredentialsSchema, tryWithFileLockSync } from './oauth-credentials.js';
import { transportSchema } from './ztab-transport.js';

export const DEFAULT_DEV_API_URL = `http://localhost:${String(DEFAULT_DEV_PORT)}`;

export const cliAuthModeSchema = z.enum(['better-auth', 'tailscale-single-owner']);

const profileSchema = z
  .object({
    token: z.string().nullable(),
    tenant: z.string().nullable(),
    authMode: cliAuthModeSchema.optional(),
    oauth: oauthCredentialsSchema.nullable().optional(),
    transport: transportSchema.optional(),
  })
  .strict();

const canonicalOriginSchema = z
  .url()
  .refine(
    (value) => URL.canParse(value) && new URL(value).origin === value,
    'must be a canonical URL origin',
  );

export const cliConfigSchema = z
  .object({
    version: z.literal(2),
    currentOrigin: canonicalOriginSchema,
    profiles: z.record(canonicalOriginSchema, profileSchema),
  })
  .strict();

const legacyConfigSchema = z
  .object({
    apiUrl: z.unknown().optional(),
    token: z.string().nullable().default(null),
    tenant: z.string().nullable().default(null),
  })
  .strict();

const packageMarkerSchema = z.object({ name: z.string() });
const recordSchema = z.record(z.string(), z.unknown());

export type CliConfig = z.output<typeof cliConfigSchema>;
export type CliProfile = z.output<typeof profileSchema>;
export type CliOriginSource = 'flag' | 'env' | 'repo' | 'stored';

export interface CliEnv {
  TASKOID_API_URL?: string | undefined;
  TASKOID_TENANT?: string | undefined;
}

export interface ResolveCliConfigInput {
  config: CliConfig;
  cwd: string;
  env: CliEnv;
  apiUrl?: string;
  tenant?: string;
}

export interface ResolvedCliConfig {
  apiUrl: string;
  origin: string;
  originSource: CliOriginSource;
  profile: CliProfile;
  tenant: string | null;
}

const configFile = join(homedir(), '.config', 'taskoid', 'config.json');

/** Every read-modify-write of the config file holds this lock, and so does a token refresh from request to save. */
export const configLockFile = (): string => join(homedir(), '.config', 'taskoid', 'oauth-refresh.lock');

const emptyConfig = (): CliConfig => ({
  version: 2,
  currentOrigin: DEFAULT_DEV_API_URL,
  profiles: {},
});

export const apiOrigin = (apiUrl: string): string => new URL(apiUrl).origin;

const atomicWriteConfig = (config: CliConfig): void => {
  const configDir = dirname(configFile);
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const tempFile = join(configDir, `.config.json.${String(process.pid)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tempFile, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
      mode: 0o600,
    });
    renameSync(tempFile, configFile);
  } catch (error) {
    rmSync(tempFile, { force: true });
    throw error;
  }
};

const legacyOrigin = (apiUrl: unknown): string => {
  const parsed = z.url().safeParse(apiUrl);
  return parsed.success ? apiOrigin(parsed.data) : DEFAULT_DEV_API_URL;
};

const legacyProfiles = (legacy: z.output<typeof legacyConfigSchema>): CliConfig => {
  const origin = legacyOrigin(legacy.apiUrl);
  return cliConfigSchema.parse({
    version: 2,
    currentOrigin: origin,
    profiles: {
      [origin]: {
        token: legacy.token,
        tenant: legacy.tenant,
      },
    },
  });
};

const readConfigText = (): string | null => {
  try {
    return readFileSync(configFile, 'utf8');
  } catch (error) {
    const parsed = z.object({ code: z.string().optional() }).safeParse(error);
    if (parsed.success && parsed.data.code === 'ENOENT') return null;
    throw new Error(
      `taskoid: could not read ~/.config/taskoid/config.json: ${String(error)}`,
    );
  }
};

const migrateLegacyConfig = (legacy: z.output<typeof legacyConfigSchema>, text: string, persist: boolean): CliConfig => {
  const migrated = legacyProfiles(legacy);
  if (!persist) return migrated;
  let latest = migrated;
  tryWithFileLockSync(configLockFile(), () => {
    if (readConfigText() !== text) {
      latest = loadConfig({ persistMigration: false });
      return;
    }
    atomicWriteConfig(migrated);
    console.error(
      `taskoid: migrated ~/.config/taskoid/config.json to per-origin profiles (${migrated.currentOrigin})`,
    );
  });
  return latest;
};

export const readConfigQuietly = (): CliConfig => {
  try {
    const raw: unknown = JSON.parse(readFileSync(configFile, 'utf8'));
    const current = cliConfigSchema.safeParse(raw);
    if (current.success) return current.data;
    const legacy = legacyConfigSchema.safeParse(raw);
    return legacy.success ? legacyProfiles(legacy.data) : emptyConfig();
  } catch {
    return emptyConfig();
  }
};

export const loadConfig = ({ persistMigration = true }: { persistMigration?: boolean } = {}): CliConfig => {
  const text = readConfigText();
  if (text === null) return emptyConfig();

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `taskoid: invalid ~/.config/taskoid/config.json: malformed JSON (${String(error)})`,
    );
  }

  const current = cliConfigSchema.safeParse(raw);
  if (current.success) return current.data;

  const record = recordSchema.safeParse(raw);
  if (record.success && Object.hasOwn(record.data, 'version')) {
    if (record.data['version'] !== 2) return emptyConfig();
    throw new Error(
      `taskoid: invalid ~/.config/taskoid/config.json: ${current.error.issues
        .map((issue) => issue.message)
        .join('; ')}`,
    );
  }
  if (record.success && Object.hasOwn(record.data, 'profiles')) return emptyConfig();

  const legacy = legacyConfigSchema.safeParse(raw);
  if (legacy.success) return migrateLegacyConfig(legacy.data, text, persistMigration);

  throw new Error(
    `taskoid: invalid ~/.config/taskoid/config.json: ${current.error.issues
      .map((issue) => issue.message)
      .join('; ')}`,
  );
};

export const saveConfig = (config: CliConfig): void => {
  atomicWriteConfig(cliConfigSchema.parse(config));
};

export const isTaskoidRepo = (cwd: string): boolean => {
  let directory = resolve(cwd);
  const root = parse(directory).root;
  while (true) {
    try {
      const marker: unknown = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
      const parsed = packageMarkerSchema.safeParse(marker);
      if (parsed.success && parsed.data.name === 'taskoid') return true;
    } catch {}
    if (directory === root) return false;
    directory = dirname(directory);
  }
};

export const resolveCliConfig = (input: ResolveCliConfigInput): ResolvedCliConfig => {
  const apiSelection =
    input.apiUrl !== undefined
      ? { apiUrl: input.apiUrl, originSource: 'flag' as const }
      : input.env.TASKOID_API_URL !== undefined
        ? { apiUrl: input.env.TASKOID_API_URL, originSource: 'env' as const }
        : isTaskoidRepo(input.cwd)
          ? { apiUrl: DEFAULT_DEV_API_URL, originSource: 'repo' as const }
          : { apiUrl: input.config.currentOrigin, originSource: 'stored' as const };
  const origin = apiOrigin(apiSelection.apiUrl);
  const profile = input.config.profiles[origin] ?? { token: null, tenant: null };
  const tenant = input.tenant ?? input.env.TASKOID_TENANT ?? profile.tenant;
  return { ...apiSelection, origin, profile, tenant };
};

export const updateOriginProfile = (
  config: CliConfig,
  origin: string,
  patch: Partial<CliProfile>,
  setCurrent: boolean,
): CliConfig => {
  const profile = config.profiles[origin] ?? { token: null, tenant: null };
  return cliConfigSchema.parse({
    ...config,
    currentOrigin: setCurrent ? origin : config.currentOrigin,
    profiles: {
      ...config.profiles,
      [origin]: { ...profile, ...patch },
    },
  });
};
