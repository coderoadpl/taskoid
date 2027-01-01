import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
  withLock: <T>(work: () => Promise<T>, options?: { signal?: AbortSignal }) => Promise<T>;
}

interface FileLockOptions {
  timeoutMs?: number;
  staleMs?: number;
  pollMs?: number;
  signal?: AbortSignal | undefined;
}

const abortReason = (signal: AbortSignal): Error =>
  signal.reason instanceof Error ? signal.reason : new DOMException('The operation was aborted', 'AbortError');

const sleep = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
  if (signal === undefined) {
    setTimeout(resolve, ms);
    return;
  }
  if (signal.aborted) {
    reject(abortReason(signal));
    return;
  }
  const onAbort = () => {
    clearTimeout(timer);
    reject(abortReason(signal));
  };
  const timer = setTimeout(() => {
    signal.removeEventListener('abort', onAbort);
    resolve();
  }, ms);
  signal.addEventListener('abort', onAbort, { once: true });
});

const lockAgeMs = (path: string): number | null => {
  try {
    return Date.now() - statSync(path).mtimeMs;
  } catch {
    return null;
  }
};

const tryAcquire = (path: string, owner: string): boolean => {
  try {
    writeFileSync(path, owner, { flag: 'wx', mode: 0o600 });
    return true;
  } catch (error) {
    if (osCode(error) === 'EEXIST') return false;
    throw error;
  }
};

const LOCK_STALE_MS = 30_000;

/** Another live process kept the lock for the whole bounded wait, so the work never ran. */
export class FileLockTimeoutError extends Error {}

/** One attempt, after removing a lock that outlived every live holder. */
const acquireOnce = (path: string, owner: string, staleMs: number): boolean => {
  if (tryAcquire(path, owner)) return true;
  const age = lockAgeMs(path);
  if (age === null || age <= staleMs) return false;
  rmSync(path, { force: true });
  return tryAcquire(path, owner);
};

const newOwner = (): string => `${String(process.pid)} ${randomUUID()}`;

/** A holder that outlived the stale limit may find the lock of its successor here and must leave it. */
const release = (path: string, owner: string): void => {
  let holder: string;
  try {
    holder = readFileSync(path, 'utf8');
  } catch (error) {
    if (osCode(error) === 'ENOENT') return;
    throw error;
  }
  if (holder === owner) rmSync(path, { force: true });
};

/** For synchronous callers that can skip their work: runs it only when the lock is free right now. */
export const tryWithFileLockSync = (path: string, work: () => void): boolean => {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const owner = newOwner();
  if (!acquireOnce(path, owner, LOCK_STALE_MS)) return false;
  try {
    work();
    return true;
  } finally {
    release(path, owner);
  }
};

export const withFileLock = async <T>(path: string, work: () => Promise<T>, options: FileLockOptions = {}): Promise<T> => {
  const { timeoutMs = 15_000, staleMs = LOCK_STALE_MS, pollMs = 50, signal } = options;
  if (signal?.aborted) throw abortReason(signal);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const deadline = Date.now() + timeoutMs;
  const owner = newOwner();
  while (!acquireOnce(path, owner, staleMs)) {
    if (Date.now() >= deadline) {
      throw new FileLockTimeoutError(
        'Timed out waiting for another taskoid process that is updating the stored sign-in, so the config file was not changed; try again in 30 seconds',
      );
    }
    await sleep(pollMs, signal);
  }
  try {
    return await work();
  } finally {
    release(path, owner);
  }
};
