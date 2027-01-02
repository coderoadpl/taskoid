import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync, closeSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  emptyHookSessionState, encodePublicId, decodePublicId, hookOutboxEntrySchema, hookSessionStateSchema,
  type HookOutboxEntry, type HookSessionState,
} from '@taskoid/domain';
import { z } from 'zod';

const HOOK_OUTBOX_MAX_ENTRIES = 1000;
const LOCK_STALE_MS = 2000;
const LOCK_RETRY_MS = 10;

type Env = Readonly<Record<string, string | undefined>>;

export const defaultOutboxDir = (env: Env, home: string): string => {
  const explicit = env['TASKOID_OUTBOX_DIR']?.trim();
  if (explicit !== undefined && explicit !== '') return explicit;
  const state = env['XDG_STATE_HOME']?.trim();
  return join(state !== undefined && state !== '' ? state : join(home, '.local', 'state'), 'taskoid', 'outbox');
};

export interface QueuedEntry { id: string; entry: HookOutboxEntry }

export interface HookStateScope { origin: string; workspace: string | null; harness: string; nativeSessionId: string }

const destinationRecordSchema = z.object({
  authFingerprint: z.string().optional(),
  retryAt: z.number().int().optional(),
  failures: z.number().int().nonnegative(),
});
type DestinationRecord = z.infer<typeof destinationRecordSchema>;

export interface HookOutbox {
  installationId: string;
  enqueue: (entry: HookOutboxEntry, aliases?: readonly string[]) => 'queued' | 'duplicate' | 'full';
  list: () => QueuedEntry[];
  remove: (id: string) => void;
  readState: (scope: HookStateScope) => HookSessionState;
  writeState: (scope: HookStateScope, state: HookSessionState) => void;
  withStateLock: <T>(scope: HookStateScope, deadline: number, now: () => number, update: () => T, signal?: AbortSignal) => Promise<{ value: T } | null>;
  tryLock: (name: string) => (() => void) | null;
  readDestination: (destination: string) => DestinationRecord;
  writeDestination: (destination: string, record: DestinationRecord) => void;
}

export const hookDigest = (text: string): string => createHash('sha256').update(text).digest('hex');
export const hookDestination = (origin: string, workspace: string | null): string => `${origin}|${workspace ?? ''}`;

const privateDir = (path: string): void => {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
};

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && 'code' in error && error.code === code;

type ReadOutcome = { kind: 'value'; value: unknown } | { kind: 'malformed' } | { kind: 'unreadable' };
const readJson = (path: string): ReadOutcome => {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return { kind: 'unreadable' };
  }
  try {
    return { kind: 'value', value: JSON.parse(text) };
  } catch {
    return { kind: 'malformed' };
  }
};

const syncDirectoryWhereSupported = (directory: string): void => {
  const descriptor = openSync(directory, 'r');
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
};

const writePrivate = (directory: string, name: string, value: unknown, replace: boolean): boolean => {
  const temp = join(directory, `.${name}.${String(process.pid)}.${randomUUID()}.tmp`);
  let owned = false;
  try {
    const descriptor = openSync(temp, 'wx', 0o600);
    owned = true;
    try {
      const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
      for (let offset = 0; offset < bytes.length;) {
        const count = writeSync(descriptor, bytes, offset, bytes.length - offset, null);
        if (!Number.isInteger(count) || count <= 0 || count > bytes.length - offset) throw new Error('Incomplete file write');
        offset += count;
      }
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    if (replace) renameSync(temp, join(directory, name));
    else {
      try { linkSync(temp, join(directory, name)); } catch (error) {
        if (hasCode(error, 'EEXIST')) return false;
        throw error;
      }
    }
    syncDirectoryWhereSupported(directory);
    return true;
  } finally {
    if (owned) rmSync(temp, { force: true });
  }
};

const installationSchema = z.object({ installationId: z.string() });
const readInstallationId = (root: string): string => {
  const path = join(root, 'installation.json');
  const known = (): string | 'unreadable' | 'invalid' => {
    const read = readJson(path);
    if (read.kind !== 'value') return read.kind === 'unreadable' ? 'unreadable' : 'invalid';
    const parsed = installationSchema.safeParse(read.value);
    return parsed.success && decodePublicId('ins', parsed.data.installationId) !== null ? parsed.data.installationId : 'invalid';
  };
  const existing = known();
  if (existing !== 'unreadable' && existing !== 'invalid') return existing;
  const fresh = encodePublicId('ins', randomUUID());
  if (fresh === null) throw new Error('could not encode an installation id');
  if (writePrivate(root, 'installation.json', { installationId: fresh }, existing === 'invalid') && existing === 'unreadable') return fresh;
  const settled = known();
  return settled === 'unreadable' || settled === 'invalid' ? fresh : settled;
};

export const openHookOutbox = (root: string): HookOutbox => {
  const entries = join(root, 'entries');
  const sessions = join(root, 'sessions');
  const locks = join(root, 'locks');
  const destinations = join(root, 'destinations');
  for (const directory of [root, entries, sessions, locks, destinations]) privateDir(directory);
  const installationId = readInstallationId(root);
  const sessionFile = (scope: HookStateScope) =>
    `${hookDigest([scope.origin, scope.workspace ?? '', installationId, scope.harness, scope.nativeSessionId].join('|'))}.json`;
  const destinationFile = (destination: string) => `${hookDigest(destination)}.json`;

  const tryLock = (name: string): (() => void) | null => {
    const path = join(locks, `${hookDigest(name)}.lock`);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        closeSync(openSync(path, 'wx', 0o600));
        return () => { rmSync(path, { force: true }); };
      } catch (error) {
        if (!hasCode(error, 'EEXIST')) throw error;
        try {
          if (Date.now() - statSync(path).mtimeMs < LOCK_STALE_MS) return null;
          rmSync(path, { force: true });
        } catch (stat) {
          if (!hasCode(stat, 'ENOENT')) throw stat;
        }
      }
    }
    return null;
  };

  const readValidEntry = (name: string): HookOutboxEntry | 'unreadable' | null => {
    const read = readJson(join(entries, name));
    if (read.kind === 'unreadable') return 'unreadable';
    const parsed = read.kind === 'value' ? hookOutboxEntrySchema.safeParse(read.value) : null;
    if (parsed?.success === true) return parsed.data;
    rmSync(join(entries, name), { force: true });
    return null;
  };
  const list = (): QueuedEntry[] => readdirSync(entries)
    .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
    .flatMap((name) => {
      const entry = readValidEntry(name);
      return entry === null || entry === 'unreadable' ? [] : [{ id: name.slice(0, -'.json'.length), entry }];
    })
    .sort((left, right) => left.entry.sequence - right.entry.sequence || left.id.localeCompare(right.id));
  const remove = (id: string) => { rmSync(join(entries, `${id}.json`), { force: true }); };
  const readDestination = (destination: string): DestinationRecord => {
    const read = readJson(join(destinations, destinationFile(destination)));
    const parsed = read.kind === 'value' ? destinationRecordSchema.safeParse(read.value) : null;
    return parsed?.success === true ? parsed.data : { failures: 0 };
  };
  const makeRoom = (): boolean => {
    if (readdirSync(entries).filter((name) => name.endsWith('.json') && !name.startsWith('.')).length < HOOK_OUTBOX_MAX_ENTRIES) return true;
    const queued = list();
    if (queued.length < HOOK_OUTBOX_MAX_ENTRIES) return true;
    const blocked = new Map<string, boolean>();
    const parked = queued.filter(({ entry }) => {
      const destination = hookDestination(entry.origin, entry.workspace);
      const known = blocked.get(destination) ?? readDestination(destination).authFingerprint !== undefined;
      blocked.set(destination, known);
      return known;
    });
    const excess = queued.length - HOOK_OUTBOX_MAX_ENTRIES + 1;
    if (parked.length < excess) return false;
    for (const stale of parked.slice(0, excess)) remove(stale.id);
    return true;
  };

  return {
    installationId,
    enqueue: (entry, aliases = []) => {
      if (aliases.some((alias) => {
        const known = readValidEntry(`${hookDigest(alias)}.json`);
        return known !== null && known !== 'unreadable' && known.key === alias;
      })) return 'duplicate';
      if (!makeRoom()) return 'full';
      return writePrivate(entries, `${hookDigest(entry.key)}.json`, entry, false) ? 'queued' : 'duplicate';
    },
    list,
    remove,
    readState: (scope) => {
      const read = readJson(join(sessions, sessionFile(scope)));
      const parsed = read.kind === 'value' ? hookSessionStateSchema.safeParse(read.value) : null;
      return parsed?.success === true ? parsed.data : emptyHookSessionState();
    },
    writeState: (scope, state) => {
      writePrivate(sessions, sessionFile(scope), state, true);
    },
    withStateLock: async (scope, deadline, now, update, signal) => {
      const name = `state|${sessionFile(scope)}`;
      for (;;) {
        if (signal?.aborted === true) return null;
        const release = tryLock(name);
        if (release !== null) {
          try {
            return { value: update() };
          } finally {
            release();
          }
        }
        const left = deadline - now();
        if (left <= 0) return null;
        try {
          await sleep(Math.min(LOCK_RETRY_MS, left), undefined, signal === undefined ? undefined : { signal });
        } catch {
          return null;
        }
      }
    },
    tryLock,
    readDestination,
    writeDestination: (destination, record) => {
      writePrivate(destinations, destinationFile(destination), record, true);
    },
  };
};
