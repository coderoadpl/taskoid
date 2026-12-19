import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { apiTokenScopeSchema } from '@taskoid/domain';
import { z } from 'zod';

import { osCode } from './safe-file.js';

export const OAUTH_CLIENT_ID = 'taskoid-cli';

export const oauthCredentialsSchema = z
  .object({
    accessToken: z.string().startsWith('tkat_'),
    refreshToken: z.string().startsWith('tkrt_'),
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

export const sameOrigin = (left: string, right: string): boolean =>
  URL.canParse(left) && URL.canParse(right) && new URL(left).origin === new URL(right).origin;

export interface OAuthCredentialStore {
  read: () => OAuthCredentials | null;
  write: (credentials: OAuthCredentials | null) => void;
  withLock: <T>(work: () => Promise<T>) => Promise<T>;
}

interface FileLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  pollMs?: number;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const lockAgeMs = (path: string): number | null => {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return null;
  }
};

const tryAcquire = (path: string): boolean => {
  try {
    writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if (osCode(error) === 'EEXIST') return false;
    throw error;
  }
};

export const withFileLock = async <T>(path: string, work: () => Promise<T>, options: FileLockOptions = {}): Promise<T> => {
  const { timeoutMs = 15_000, staleMs = 30_000, pollMs = 50 } = options;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  while (!tryAcquire(path)) {
    const age = lockAgeMs(path);
    if (age !== null && age > staleMs) {
      rmSync(path, { force: true });
      continue;
    }
    if (Date.now() >= deadline) throw new Error('Timed out waiting for another taskoid process to refresh the OAuth session');
    await sleep(pollMs);
  }
  try {
    return await work();
  } finally {
    rmSync(path, { force: true });
  }
};
