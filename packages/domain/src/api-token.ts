import { z } from 'zod';

export const API_TOKEN_ENVS = ['live', 'test', 'self'] as const;
export const apiTokenEnvSchema = z.enum(API_TOKEN_ENVS);
export type ApiTokenEnv = z.infer<typeof apiTokenEnvSchema>;

export const API_TOKEN_SCOPES = [
  'profile:read', 'workspace:read',
  'projects:read', 'projects:create', 'projects:update', 'projects:archive',
  'tasks:read', 'tasks:create', 'tasks:update', 'tasks:complete', 'tasks:delete',
  'comments:read', 'comments:create', 'comments:update', 'comments:delete',
  'attachments:read', 'attachments:write', 'attachments:delete',
  'labels:read', 'labels:write', 'fields:read', 'fields:write', 'views:read', 'views:write',
  'sprints:read', 'sprints:write', 'epics:read', 'epics:write', 'templates:read', 'templates:write',
  'worklogs:read', 'worklogs:write', 'proposals:read', 'proposals:create',
  'audit:read', 'changes:read', 'import:run', 'export:run', 'sensitive:read',
] as const;
export const apiTokenScopeSchema = z.enum(API_TOKEN_SCOPES);
export type ApiTokenScope = z.infer<typeof apiTokenScopeSchema>;

export const PAT_ISSUE_SCOPE = 'pat:issue';
export const OAUTH_SCOPES = [...API_TOKEN_SCOPES, PAT_ISSUE_SCOPE] as const;
export const oauthScopeSchema = z.enum(OAUTH_SCOPES);
export type OAuthScope = z.infer<typeof oauthScopeSchema>;

export const apiTokenScopesSchema = z.array(apiTokenScopeSchema).min(1).max(API_TOKEN_SCOPES.length)
  .refine((scopes) => new Set(scopes).size === scopes.length, 'Scopes must be unique');

export const API_TOKEN_DEFAULT_DAYS = 90;
export const API_TOKEN_MAX_DAYS_CEILING = 365;
export const API_TOKEN_DEFAULT_OVERLAP_SECONDS = 3600;
export const API_TOKEN_MAX_OVERLAP_SECONDS = 86_400;

export const apiTokenSelectorSchema = z.string().regex(/^[0-9a-f]{24}$/);
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PREFIX = 'taskoid_';
const VERSION = '_v1_';
export const API_TOKEN_LENGTH = 93;
export const API_TOKEN_PATTERN = /^taskoid_(live|test|self)_v1_[0-9a-f]{24}_[A-Za-z0-9_-]{43}_[0-9a-f]{8}$/;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export const crc32 = (text: string): number => {
  let crc = 0xffffffff;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) throw new Error('crc32 expects ASCII input');
    crc = (CRC_TABLE[(crc ^ code) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

export interface ApiTokenParts {
  env: ApiTokenEnv;
  selector: string;
  secret: string;
}

export const formatApiToken = ({ env, selector, secret }: ApiTokenParts): string => {
  if (!apiTokenSelectorSchema.safeParse(selector).success || !SECRET_PATTERN.test(secret)) {
    throw new Error('Invalid API token parts');
  }
  const body = `${PREFIX}${env}${VERSION}${selector}_${secret}`;
  return `${body}_${crc32(body).toString(16).padStart(8, '0')}`;
};

export const looksLikeApiToken = (value: string): boolean => value.startsWith(PREFIX);

export const parseApiToken = (raw: string): ApiTokenParts | null => {
  if (raw.length !== API_TOKEN_LENGTH || !API_TOKEN_PATTERN.test(raw)) return null;
  const env = apiTokenEnvSchema.safeParse(raw.slice(8, 12));
  if (!env.success) return null;
  const selector = raw.slice(16, 40);
  const secret = raw.slice(41, 84);
  const body = raw.slice(0, 84);
  const checksum = raw.slice(85);
  if (crc32(body).toString(16).padStart(8, '0') !== checksum) return null;
  return { env: env.data, selector, secret };
};

export const apiTokenDisplayPrefix = (env: ApiTokenEnv, selector: string): string =>
  `${PREFIX}${env}${VERSION}${selector.slice(0, 6)}…`;

export const API_TOKEN_KINDS = ['personal', 'agent'] as const;
export type ApiTokenKind = (typeof API_TOKEN_KINDS)[number];
