import { readFileSync } from 'node:fs';

import {
  apiTokenCreateInputSchema,
  apiTokenIdSchema,
  apiTokenRevokeInputSchema,
  apiTokenRotateInputSchema,
  apiTokenStatus,
  type ApiTokenCreateInput,
  type ApiTokenRotateInput,
  type ApiTokenWire,
} from '@taskoid/contract';
import { apiTokenDisplayPrefix, err, ok, parseApiToken, validation, type AppError, type Result } from '@taskoid/domain';
import { z } from 'zod';

export interface TokenSecretSource {
  token: string | boolean | undefined;
  tokenFile: string | undefined;
  tokenEnv: string | undefined;
  env: NodeJS.ProcessEnv;
  stdin: { isTTY: boolean; read: () => string };
}

export interface ApiTokenSecret {
  secret: string;
  prefix: string;
}

export const ISSUED_TOKEN_WARNING =
  'This is the only time Taskoid shows this token. Store it in a secret manager now: the server keeps only a digest.';

const sourceText = (source: TokenSecretSource): string | undefined => {
  if (source.tokenFile !== undefined) return readFileSync(source.tokenFile, 'utf8');
  if (source.tokenEnv !== undefined) return source.env[source.tokenEnv];
  return source.stdin.isTTY ? undefined : source.stdin.read();
};

export const readApiTokenSecret = (source: TokenSecretSource): Result<ApiTokenSecret, AppError> => {
  const fromStdin = source.token !== undefined && source.token !== false;
  const chosen = [fromStdin, source.tokenFile !== undefined, source.tokenEnv !== undefined].filter(Boolean).length;
  if (chosen !== 1) return err(validation('Choose exactly one of --token (stdin), --token-file or --token-env'));
  if (typeof source.token === 'string' && source.token !== '-') {
    return err(validation('Never pass an API token as an argument: pipe it to --token on stdin, or use --token-file or --token-env'));
  }
  let raw: string | undefined;
  try {
    raw = sourceText(source);
  } catch {
    return err(validation('Could not read the API token'));
  }
  if (raw === undefined || raw.trim() === '') {
    return err(validation(fromStdin ? 'Pipe the API token on stdin, for example: pbpaste | taskoid login --token' : 'The API token source is empty'));
  }
  const secret = raw.trim();
  const parts = parseApiToken(secret);
  return parts === null ? err(validation('The value is not a Taskoid API token')) : ok({ secret, prefix: apiTokenDisplayPrefix(parts.env, parts.selector) });
};

const optionalNumber = (value: string | undefined) => value === undefined ? {} : { value: Number(value) };
const splitList = (values: readonly string[] | undefined): string[] => (values ?? []).flatMap((value) => value.split(',')).map((value) => value.trim()).filter((value) => value !== '');

export const tokenCreateOptionsSchema = z.object({
  name: z.string(),
  scope: z.array(z.string()).optional(),
  project: z.string().optional(),
  expiresInDays: z.string().optional(),
  agentKind: z.string().optional(),
  agentHost: z.string().optional(),
});
export type TokenCreateOptions = z.output<typeof tokenCreateOptionsSchema>;

export const tokenProjectRefs = (options: TokenCreateOptions): string[] => splitList(options.project === undefined ? [] : [options.project]);

export const tokenCreateInput = (options: TokenCreateOptions, projectIds: readonly string[]): Result<ApiTokenCreateInput, AppError> => {
  const expires = optionalNumber(options.expiresInDays);
  const parsed = apiTokenCreateInputSchema.safeParse({
    name: options.name,
    scopes: splitList(options.scope),
    projectAccess: projectIds.length === 0 ? { mode: 'all_including_future' } : { mode: 'listed', projectIds },
    ...('value' in expires ? { expiresInDays: expires.value } : {}),
    ...(options.agentKind === undefined && options.agentHost === undefined ? {} : { agent: { kind: options.agentKind, host: options.agentHost } }),
  });
  return parsed.success ? ok(parsed.data) : err(validation('Invalid CLI arguments', parsed.error.flatten()));
};

export const tokenRotateOptionsSchema = z.object({
  scope: z.array(z.string()).optional(),
  expiresInDays: z.string().optional(),
  overlapSeconds: z.string().optional(),
  compromised: z.boolean().optional(),
});

export const tokenRotateInput = (options: z.output<typeof tokenRotateOptionsSchema>): Result<ApiTokenRotateInput, AppError> => {
  const expires = optionalNumber(options.expiresInDays);
  const overlap = optionalNumber(options.overlapSeconds);
  const scopes = splitList(options.scope);
  const parsed = apiTokenRotateInputSchema.safeParse({
    ...(scopes.length === 0 ? {} : { scopes }),
    ...('value' in expires ? { expiresInDays: expires.value } : {}),
    ...('value' in overlap ? { overlapSeconds: overlap.value } : {}),
    ...(options.compromised === true ? { compromised: true } : {}),
  });
  return parsed.success ? ok(parsed.data) : err(validation('Invalid CLI arguments', parsed.error.flatten()));
};

export const tokenRevokeArgsSchema = z.object({ id: apiTokenIdSchema, input: apiTokenRevokeInputSchema });

const accessText = (token: ApiTokenWire): string =>
  token.projectAccess.mode === 'listed' ? `projects ${token.projectAccess.projectIds.join(',')}` : 'all projects';

export const tokenLine = (token: ApiTokenWire, now: Date): string => [
  token.id,
  token.displayPrefix,
  token.name,
  apiTokenStatus(token, now),
  token.scopes.join(','),
  accessText(token),
  `expires ${token.expiresAt}`,
  `last used ${token.lastUsedAt ?? 'never'}`,
].join('\t');

export const tokenListLines = (items: readonly ApiTokenWire[], now: Date): string =>
  items.length === 0 ? 'no API tokens' : items.map((token) => tokenLine(token, now)).join('\n');
