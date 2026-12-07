import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  emptyHookSessionState, hookOutboxEntrySchema, hookSessionStateSchema,
  type HookHarness, type HookOutboxEntry, type HookSessionState,
} from '@taskoid/domain';

const HOOK_OUTBOX_MAX_ENTRIES = 1000;

type Env = Readonly<Record<string, string | undefined>>;

export const defaultOutboxDir = (env: Env, home: string): string => {
  const explicit = env['TASKOID_OUTBOX_DIR']?.trim();
  if (explicit !== undefined && explicit !== '') return explicit;
  const state = env['XDG_STATE_HOME']?.trim();
  return join(state !== undefined && state !== '' ? state : join(home, '.local', 'state'), 'taskoid', 'outbox');
};

export interface QueuedEntry { id: string; entry: HookOutboxEntry }

export interface HookOutbox {
  enqueue: (entry: HookOutboxEntry) => 'queued' | 'duplicate';
  list: () => QueuedEntry[];
  remove: (id: string) => void;
  readState: (harness: HookHarness, nativeSessionId: string) => HookSessionState;
  writeState: (harness: HookHarness, nativeSessionId: string, state: HookSessionState) => void;
}

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');

const privateDir = (path: string): void => {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
};

const hasCode = (error: unknown, code: string): boolean => error instanceof Error && 'code' in error && error.code === code;

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
};

const writePrivate = (directory: string, name: string, value: unknown, replace: boolean): boolean => {
  const temp = join(directory, `.${name}.${String(process.pid)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(temp, `${JSON.stringify(value)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    if (replace) {
      renameSync(temp, join(directory, name));
      return true;
    }
    linkSync(temp, join(directory, name));
    return true;
  } catch (error) {
    if (hasCode(error, 'EEXIST')) return false;
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
};

export const openHookOutbox = (root: string): HookOutbox => {
  const entries = join(root, 'entries');
  const sessions = join(root, 'sessions');
  privateDir(root);
  privateDir(entries);
  privateDir(sessions);
  const sessionFile = (harness: HookHarness, nativeSessionId: string) => `${digest(`${harness}|${nativeSessionId}`)}.json`;
  const list = (): QueuedEntry[] => readdirSync(entries)
    .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
    .flatMap((name) => {
      const parsed = hookOutboxEntrySchema.safeParse(readJson(join(entries, name)));
      if (parsed.success) return [{ id: name.slice(0, -'.json'.length), entry: parsed.data }];
      rmSync(join(entries, name), { force: true });
      return [];
    })
    .sort((left, right) => left.entry.sequence - right.entry.sequence || left.id.localeCompare(right.id));
  const remove = (id: string) => { rmSync(join(entries, `${id}.json`), { force: true }); };
  return {
    enqueue: (entry) => {
      const written = writePrivate(entries, `${digest(entry.key)}.json`, entry, false);
      if (written) {
        const queued = list();
        for (const stale of queued.slice(0, Math.max(0, queued.length - HOOK_OUTBOX_MAX_ENTRIES))) remove(stale.id);
      }
      return written ? 'queued' : 'duplicate';
    },
    list,
    remove,
    readState: (harness, nativeSessionId) => {
      const parsed = hookSessionStateSchema.safeParse(readJson(join(sessions, sessionFile(harness, nativeSessionId))));
      return parsed.success ? parsed.data : emptyHookSessionState();
    },
    writeState: (harness, nativeSessionId, state) => {
      writePrivate(sessions, sessionFile(harness, nativeSessionId), state, true);
    },
  };
};
