import { createHash } from 'node:crypto';

import { apiTokenScopeSchema } from '@taskoid/domain';
import { z } from 'zod';

export { FileLockTimeoutError, tryWithFileLockSync, withFileLock } from './local-mutex.js';

export const OAUTH_CLIENT_ID = 'taskoid-cli';

export const oauthCredentialsSchema = z
  .object({
    accessToken: z.string().startsWith('tkat_'),
    refreshToken: z.string().startsWith('tkrt_'),
    grantFingerprint: z.string().regex(/^[0-9a-f]{64}$/u).optional(),
    expiresAt: z.iso.datetime(),
    clientId: z.string().min(1),
    issuer: z.url(),
    resource: z.url(),
    scopes: z.array(apiTokenScopeSchema).min(1),
    tokenEndpoint: z.url(),
    revocationEndpoint: z.url().nullable(),
  })
  .strict();

export type OAuthCredentials = z.output<typeof oauthCredentialsSchema>;

export const grantFingerprint = (oauth: OAuthCredentials): string =>
  oauth.grantFingerprint ?? createHash('sha256').update(oauth.refreshToken).digest('hex');

export const sameOrigin = (left: string, right: string): boolean =>
  URL.canParse(left) && URL.canParse(right) && new URL(left).origin === new URL(right).origin;

export interface OAuthCredentialStore {
  read: () => OAuthCredentials | null;
  write: (credentials: OAuthCredentials | null) => void;
  withLock: <T>(work: () => Promise<T>, options?: { signal?: AbortSignal }) => Promise<T>;
}
