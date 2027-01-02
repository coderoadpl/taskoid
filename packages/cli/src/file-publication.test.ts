import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import type * as Fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { emptyHookSessionState, HOOK_EVENTS, hookOutboxEntrySchema } from '@taskoid/domain';
import { afterEach, expect, it, vi } from 'vitest';

const fault = vi.hoisted((): { fds: Map<number, string>; events: string[]; target: string; short: boolean; next: 'progress' | 'zero' | 'error'; directoryError: string } => ({
  fds: new Map(), events: [], target: '', short: false,
  next: 'progress', directoryError: '',
}));
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof Fs>();
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const fd = fs.openSync(...args);
      fault.fds.set(fd, String(args[0]));
      return fd;
    },
    closeSync: (fd: number) => { fault.fds.delete(fd); fs.closeSync(fd); },
    writeFileSync: (...args: Parameters<typeof fs.writeFileSync>) => {
      fault.events.push('write-file');
      fs.writeFileSync(...args);
      const options = args[2];
      if (typeof options === 'object' && options?.flush === true) fault.events.push('file-sync');
    },
    writeSync: (fd: number, data: string | NodeJS.ArrayBufferView, offset = 0, length?: number) => {
      fault.events.push('write');
      const bytes = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      const remaining = bytes.subarray(offset, length === undefined ? undefined : offset + length);
      if (fault.short && fault.fds.get(fd)?.includes(fault.target)) {
        fault.short = false;
        const inside = remaining.indexOf(Buffer.from('🧪')) + 1;
        return fs.writeSync(fd, remaining.subarray(0, Math.max(1, inside)));
      }
      if (fault.fds.get(fd)?.includes(fault.target)) {
        if (fault.next === 'zero') return 0;
        if (fault.next === 'error') throw Object.assign(new Error('fixture write failure'), { code: 'ENOSPC' });
      }
      return fs.writeSync(fd, remaining);
    },
    fsyncSync: (fd: number) => {
      const path = fault.fds.get(fd);
      const directory = path !== undefined && fs.fstatSync(fd).isDirectory();
      fault.events.push(directory ? 'directory-sync' : 'file-sync');
      if (directory && fault.directoryError !== '') throw Object.assign(new Error('fixture directory failure'), { code: fault.directoryError });
      fs.fsyncSync(fd);
    },
    renameSync: (...args: Parameters<typeof fs.renameSync>) => { fault.events.push('rename'); fs.renameSync(...args); },
    linkSync: (...args: Parameters<typeof fs.linkSync>) => { fault.events.push('link'); fs.linkSync(...args); },
  };
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fault.target = ''; fault.short = false; fault.next = 'progress'; fault.directoryError = '';
  fault.events.length = 0; fault.fds.clear();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});
const directory = () => {
  const path = mkdtempSync(join(tmpdir(), 'taskoid-publication-'));
  cleanups.push(() => rmSync(path, { recursive: true, force: true }));
  return path;
};

it.each(['progress', 'zero', 'error'] as const)('hook state never publishes a UTF-8 prefix after a short write followed by %s', async (next) => {
  const { openHookOutbox } = await import('./hook-outbox.js');
  const root = directory();
  const outbox = openHookOutbox(root);
  const scope = { origin: 'https://example.test', workspace: null, harness: 'fixture', nativeSessionId: 'fixture' };
  outbox.writeState(scope, emptyHookSessionState());
  const stateDir = join(root, 'sessions');
  const name = readdirSync(stateDir).find((file) => file.endsWith('.json'));
  if (name === undefined) throw new Error('Missing fixture state');
  const file = join(stateDir, name);
  const before = readFileSync(file);
  const state = { ...emptyHookSessionState(), threadId: '🧪-complete' };
  fault.target = '.tmp'; fault.short = true; fault.next = next; fault.events.length = 0;
  if (next === 'progress') {
    outbox.writeState(scope, state);
    expect(readFileSync(file)).toEqual(Buffer.from(`${JSON.stringify(state)}\n`));
    expect(fault.events.filter((event) => event === 'write')).toHaveLength(2);
    expect(fault.events.slice(-3)).toEqual(['file-sync', 'rename', 'directory-sync']);
  } else {
    expect(() => outbox.writeState(scope, state)).toThrow();
    expect(readFileSync(file)).toEqual(before);
    expect(fault.events).not.toContain('rename');
  }
  expect(readdirSync(stateDir)).toEqual([name]);
  expect(fault.fds.size).toBe(0);
});

it.each(['progress', 'zero', 'error'] as const)('an exclusive hook record completes every byte or publishes nothing after %s', async (next) => {
  const { openHookOutbox } = await import('./hook-outbox.js');
  const root = directory(); const outbox = openHookOutbox(root);
  const entry = hookOutboxEntrySchema.parse({ version: 2, key: 'fixture', sequence: 1, createdAt: '2027-01-02T00:00:00.000Z',
    origin: 'https://example.test', workspace: null, harness: 'claude-code', event: HOOK_EVENTS[0], nativeSessionId: 'fixture',
    threadId: '🧪-complete', agentId: null, upsert: {}, parent: null, workLogEvent: null });
  fault.target = '.tmp'; fault.short = true; fault.next = next; fault.events.length = 0;
  if (next === 'progress') {
    expect(outbox.enqueue(entry)).toBe('queued');
    const [name] = readdirSync(join(root, 'entries'));
    if (name === undefined) throw new Error('Missing published fixture');
    expect(readFileSync(join(root, 'entries', name))).toEqual(Buffer.from(`${JSON.stringify(entry)}\n`));
    expect(fault.events.slice(-3)).toEqual(['file-sync', 'link', 'directory-sync']);
    expect(outbox.enqueue(entry)).toBe('duplicate');
  } else {
    expect(() => outbox.enqueue(entry)).toThrow();
    expect(readdirSync(join(root, 'entries'))).toEqual([]);
    expect(fault.events).not.toContain('link');
    fault.next = 'progress'; expect(outbox.enqueue(entry)).toBe('queued');
  }
  expect(fault.fds.size).toBe(0);
});

it.each(['EIO', 'EINVAL'] as const)('a post-publication directory %s is explicit and preserves visible config', async (code) => {
  const home = directory(); vi.stubEnv('HOME', home); vi.resetModules();
  const { saveConfig, cliConfigSchema } = await import('./config.js');
  const config = { version: 2 as const, currentOrigin: 'https://example.test', profiles: {} };
  fault.directoryError = code;
  expect(() => saveConfig(config)).toThrow(expect.objectContaining({ publication: 'visible-uncertain' }));
  expect(cliConfigSchema.parse(JSON.parse(readFileSync(join(home, '.config', 'taskoid', 'config.json'), 'utf8')))).toEqual(config);
  expect(fault.fds.size).toBe(0);
});

it.each(['config', 'import'] as const)('%s replacement requests file and directory barriers around rename', async (kind) => {
  const home = directory();
  const dir = join(home, '.config', 'taskoid');
  mkdirSync(dir, { recursive: true });
  fault.events.length = 0;
  if (kind === 'config') {
    vi.stubEnv('HOME', home); vi.resetModules();
    const { saveConfig } = await import('./config.js');
    saveConfig({ version: 2, currentOrigin: 'https://example.test', profiles: {} });
  } else {
    const { fileTodoistImportReceipts, emptyTodoistReceipts } = await import('./todoist-import-receipts.js');
    fileTodoistImportReceipts(join(dir, 'receipt.json')).save(emptyTodoistReceipts());
  }
  const rename = fault.events.indexOf('rename');
  expect(rename).toBeGreaterThan(fault.events.indexOf('file-sync'));
  expect(fault.events.indexOf('file-sync')).toBeGreaterThanOrEqual(0);
  expect(fault.events.slice(rename + 1)).toContain('directory-sync');
  expect(fault.fds.size).toBe(0);
});
