import { randomUUID } from 'node:crypto';
import {
  chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  encodePublicId, decodePublicId, hookLogKey, withHookLogState,
  type HookOutboxEntry, type HookSessionState,
} from '@taskoid/domain';
import { z } from 'zod';

import { digestSchema, diskRecord, hookDigest, initialDelivery, MAX_RECORD_BYTES, readSession, reloadEntry, scanOutbox, sessionFile, type Delivery, type QueuedEntry } from './hook-inventory.js';
import { tryLocalMutex } from './local-mutex.js';
import { assertRealDirectory } from './safe-file.js';

export { hookDigest } from './hook-inventory.js';

const LOCK_RETRY_MS = 10;

type Env = Readonly<Record<string, string | undefined>>;

export const defaultOutboxDir = (env: Env, home: string): string => {
  const explicit = env['TASKOID_OUTBOX_DIR']?.trim();
  if (explicit !== undefined && explicit !== '') return explicit;
  const state = env['XDG_STATE_HOME']?.trim();
  return join(state !== undefined && state !== '' ? state : join(home, '.local', 'state'), 'taskoid', 'outbox');
};

export interface HookStateScope { origin: string; workspace: string | null; harness: string; nativeSessionId: string }

const destinationRecordSchema = z.object({
  authFingerprint: z.string().optional(),
  retryAt: z.number().int().optional(),
  failures: z.number().int().nonnegative(),
});
type DestinationRecord = z.infer<typeof destinationRecordSchema>;

type Inventory = ReturnType<typeof scanOutbox>;

export interface HookOutbox {
  installationId: string;
  enqueue: (entry: HookOutboxEntry, aliases?: readonly string[], pending?: Delivery['pending'], credential?: string, snapshot?: Inventory) => 'queued' | 'duplicate' | 'full';
  list: () => QueuedEntry[];
  checkpoint: (queued: QueuedEntry, next: Delivery) => void;
  recover: () => Inventory;
  blocked: (scope: HookStateScope, snapshot: Inventory) => boolean;
  reload: (queued: QueuedEntry) => QueuedEntry | null;
  publish: (queued: QueuedEntry) => void;
  rotate: (destinations: string[]) => string[];
  remove: (queued: QueuedEntry) => void;
  readState: (scope: HookStateScope) => HookSessionState;
  writeState: (scope: HookStateScope, state: HookSessionState) => void;
  withMetadata: <T>(deadline: number, now: () => number, update: () => T, signal?: AbortSignal) => Promise<{ value: T } | null>;
  tryLock: (name: string) => (() => void) | null;
  readDestination: (destination: string) => DestinationRecord;
  writeDestination: (destination: string, record: DestinationRecord) => void;
}

export const hookDestination = (origin: string, workspace: string | null): string => `${origin}|${workspace ?? ''}`;

const privateDir = (path: string): void => {
  assertRealDirectory(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
};

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && 'code' in error && error.code === code;

type ReadOutcome = { kind: 'missing' } | { kind: 'value'; value: unknown } | { kind: 'malformed' } | { kind: 'unreadable' };
const readJson = (path: string): ReadOutcome => {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    return { kind: hasCode(error, 'ENOENT') ? 'missing' : 'unreadable' };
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
  let read = readJson(path);
  if (read.kind === 'missing') {
    const fresh = encodePublicId('ins', randomUUID());
    if (fresh === null) throw new Error('could not encode an installation id');
    if (writePrivate(root, 'installation.json', { installationId: fresh }, false)) return fresh;
    read = readJson(path);
  }
  const known = read.kind === 'value' ? installationSchema.safeParse(read.value) : null;
  if (known?.success !== true || decodePublicId('ins', known.data.installationId) === null) throw new Error('Invalid hook installation');
  return known.data.installationId;
};

export const openHookOutbox = (root: string): HookOutbox => {
  const entries = join(root, 'entries');
  const sessions = join(root, 'sessions');
  const locks = join(root, 'locks');
  const destinations = join(root, 'destinations');
  for (const directory of [root, entries, sessions, locks, destinations]) privateDir(directory);
  const installationId = readInstallationId(root);
  const nameOf = (scope: HookStateScope) => sessionFile(scope, installationId);
  const destinationFile = (destination: string) => `${hookDigest(destination)}.json`;

  const tryLock = (name: string): (() => void) | null => {
    if (readdirSync(locks).some((leaf) => leaf.endsWith('.lock'))) return null;
    const stripe = name === 'metadata' ? name : `delivery-${hookDigest(name).slice(0, 2)}`;
    return tryLocalMutex(join(locks, `${stripe}.sqlite`));
  };
  const list = () => scanOutbox(root).records;
  const checkpoint = (queued: QueuedEntry, next: Delivery) => {
    const record = diskRecord({ ...queued, delivery: next });
    if (Buffer.byteLength(JSON.stringify(record)) >= MAX_RECORD_BYTES) throw new Error('Hook checkpoint too large');
    const legacy = join(entries, `${queued.id}.json`);
    const name = `${queued.id}.v3`;
    if (queued.delivery.parked === 'legacy' && lstatSync(legacy, { throwIfNoEntry: false }) !== undefined) {
      renameSync(legacy, join(entries, name));
      syncDirectoryWhereSupported(entries);
    }
    if (!writePrivate(entries, name, record, true)) throw new Error('Hook checkpoint failed');
    queued.delivery = next;
  };
  const readState = (scope: HookStateScope) => readSession(root, nameOf(scope));
  const writeState = (scope: HookStateScope, state: HookSessionState) => {
    if (!writePrivate(sessions, nameOf(scope), state, true)) throw new Error('Hook session save failed');
  };
  const publish = ({ entry, delivery: { stage } }: QueuedEntry, states?: Inventory['states']) => {
    const name = nameOf(entry);
    const parent = stage.kind === 'upsert' && stage.createdParent === true;
    const workLogId = parent ? stage.parentId : 'logId' in stage ? stage.logId : null;
    if (workLogId === null) return;
    const state = states?.get(name) ?? readState(entry);
    const key = hookLogKey(entry.threadId, parent ? null : entry.agentId);
    if ((state.logs[key]?.workLogSequence ?? 0) >= entry.sequence) return;
    const next = withHookLogState(state, key, { workLogId, workLogSequence: entry.sequence });
    writeState(entry, next);
    states?.set(name, next);
  };
  const recover = () => {
    const snapshot = scanOutbox(root, true);
    const { states, records, blocked } = snapshot;
    // Finish admissions before publishing any recovered bindings: the pending digest covers the old state.
    for (const queued of records) {
      const name = nameOf(queued.entry);
      if (queued.entry.upsert['installationId'] !== installationId) blocked.add(name);
      const { pending } = queued.delivery;
      if (pending === null || blocked.has(name)) continue;
      try {
        if (pending.before === hookDigest(JSON.stringify(states.get(name)))) writeState(queued.entry, pending.after);
        else syncDirectoryWhereSupported(sessions);
        states.set(name, pending.after);
        checkpoint(queued, { ...queued.delivery, pending: null });
      } catch { blocked.add(name); }
    }
    for (const queued of records) {
      const name = nameOf(queued.entry);
      if (blocked.has(name)) continue;
      try { publish(queued, states); } catch { blocked.add(name); }
    }
    return snapshot;
  };
  const rotate = (destinations: string[]) => {
    if (destinations.length < 2) return destinations;
    const file = 'cursor.json';
    const read = readJson(join(root, file));
    const last = read.kind === 'value' ? digestSchema.safeParse(read.value).data : undefined;
    const index = (destinations.findIndex((destination) => hookDigest(destination) === last) + 1) % destinations.length;
    const ordered = destinations.slice(index).concat(destinations.slice(0, index));
    const first = ordered[0];
    if (first !== undefined) writePrivate(root, file, hookDigest(first), true);
    return ordered;
  };
  const readDestination = (destination: string): DestinationRecord => {
    const read = readJson(join(destinations, destinationFile(destination)));
    const parsed = read.kind === 'value' ? destinationRecordSchema.safeParse(read.value) : null;
    return parsed?.success === true ? parsed.data : { failures: 0 };
  };

  return {
    installationId,
    enqueue: (entry, aliases = [], pending = null, credential, snapshot) => {
      const { ids, summary, free } = snapshot ?? scanOutbox(root);
      const id = hookDigest(entry.key);
      if (ids.has(id) || aliases.some((alias) => ids.has(hookDigest(alias)))) return 'duplicate';
      const delivery = { ...initialDelivery(credential), pending };
      const queued = { id, entry, delivery };
      const record = diskRecord(queued);
      const bytes = Buffer.byteLength(JSON.stringify(record)) + 1;
      if (summary.full || bytes > free || bytes > MAX_RECORD_BYTES - 4096) return 'full';
      // Old flushers only scan .json. The session update travels with the admission until both are visible.
      if (!writePrivate(entries, `${id}.v3`, record, false)) throw new Error('Hook admission failed');
      if (pending !== null) {
        writeState(entry, pending.after);
        checkpoint(queued, { ...delivery, pending: null });
      }
      snapshot?.records.push(queued);
      return 'queued';
    },
    list, checkpoint, recover, readState, writeState, publish, rotate,
    reload: (queued) => reloadEntry(root, queued),
    blocked: (scope, snapshot) => snapshot.blocked.has(nameOf(scope)),
    remove: ({ id, delivery }) => {
      if (delivery.stage.kind !== 'ack') throw new Error('Unconfirmed hook');
      rmSync(join(entries, `${id}.v3`));
      syncDirectoryWhereSupported(entries);
    },
    withMetadata: async (deadline, now, update, signal) => {
      for (;;) {
        if (signal?.aborted === true) return null;
        const release = tryLock('metadata');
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
