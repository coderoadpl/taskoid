import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

interface FsError extends Error { code: string }
const configFile = '/test-home/.config/taskoid/config.json';
const saved = {
  version: 2 as const,
  currentOrigin: 'https://one.example',
  profiles: { 'https://one.example': { token: 'live-token', tenant: 'acme' } },
};

const createHarness = () => {
  const files = new Map<string, string>();
  const descriptors = new Map<number, string>();
  let nextFd = 1;
  const mkdirSync = vi.fn();
  const readFileSync = vi.fn((path: string) => {
    const content = files.get(path);
    if (content !== undefined) return content;
    const error: FsError = Object.assign(new Error('missing'), { code: 'ENOENT' });
    throw error;
  });
  const openSync = vi.fn((path: string, flags: string | number) => {
    const fd = nextFd++;
    if (flags === 'wx') files.set(path, '');
    descriptors.set(fd, path);
    return fd;
  });
  const closeSync = vi.fn((fd: number) => { descriptors.delete(fd); });
  const writeSync = vi.fn((fd: number, bytes: Buffer, offset: number, length: number) => {
    const path = descriptors.get(fd);
    if (path === undefined) throw new Error('Missing fixture descriptor');
    files.set(path, (files.get(path) ?? '') + bytes.subarray(offset, offset + length).toString('utf8'));
    return length;
  });
  const renameSync = vi.fn((from: string, to: string) => {
    const content = files.get(from);
    if (content === undefined) throw new Error('missing temporary file');
    files.set(to, content); files.delete(from);
  });
  const rmSync = vi.fn((path: string) => { files.delete(path); });
  return { files, descriptors, mkdirSync, readFileSync, openSync, closeSync, writeSync, renameSync, rmSync };
};

// loadConfigWith() resets the module registry to swap fs mocks; pinning the stateless
// contract as a mock keeps it out of that reset, so it loads once, before the tests.
vi.mock('@taskoid/contract', (importOriginal) => importOriginal());
beforeAll(() => import('@taskoid/contract'));
const loadConfigWith = async (harness: ReturnType<typeof createHarness>) => {
  vi.doMock('node:fs', () => ({
    ...harness,
    constants: { O_RDONLY: 0, O_NOFOLLOW: 1, O_NONBLOCK: 2 },
    lstatSync: () => ({ isSymbolicLink: () => false, isDirectory: () => true }),
    realpathSync: (path: string) => path,
    fsyncSync: vi.fn(),
  }));
  vi.doMock('node:os', () => ({ homedir: () => '/test-home' }));
  vi.resetModules();
  return import('./config.js');
};
afterEach(() => {
  vi.doUnmock('node:fs'); vi.doUnmock('node:os'); vi.resetModules();
});

describe('config filesystem failure behavior', () => {
  it('surfaces non-ENOENT read errors without writing', async () => {
    const harness = createHarness();
    harness.readFileSync.mockImplementationOnce(() => {
      const error: FsError = Object.assign(new Error('permission denied'), { code: 'EACCES' });
      throw error;
    });
    const config = await loadConfigWith(harness);
    expect(() => config.loadConfig()).toThrow('taskoid: could not read ~/.config/taskoid/config.json');
    expect(harness.writeSync).not.toHaveBeenCalled();
    expect(harness.renameSync).not.toHaveBeenCalled();
  });

  it('preserves the token-bearing file and removes the temporary file after a write failure', async () => {
    const harness = createHarness(); const original = JSON.stringify(saved);
    harness.files.set(configFile, original);
    harness.writeSync.mockImplementationOnce((fd: number) => {
      const path = harness.descriptors.get(fd);
      if (path === undefined) throw new Error('Missing fixture descriptor');
      harness.files.set(path, 'partial'); throw new Error('disk full');
    });
    const config = await loadConfigWith(harness);
    expect(() => config.saveConfig(saved)).toThrow(expect.objectContaining({ publication: 'unpublished' }));
    expect(harness.writeSync).toHaveBeenCalledTimes(1);
    expect(harness.files.get(configFile)).toBe(original);
    expect([...harness.files.keys()]).toEqual([configFile]);
    expect(harness.descriptors.size).toBe(0);
    expect(harness.rmSync).toHaveBeenCalledTimes(1);
    expect(harness.renameSync).not.toHaveBeenCalled();
  });

  it('preserves the token-bearing file and removes the temporary file after a rename failure', async () => {
    const harness = createHarness(); const original = JSON.stringify(saved);
    harness.files.set(configFile, original);
    harness.renameSync.mockImplementationOnce(() => { throw new Error('rename denied'); });
    const config = await loadConfigWith(harness);
    expect(() => config.saveConfig(saved)).toThrow(expect.objectContaining({ publication: 'unknown' }));
    expect(harness.renameSync).toHaveBeenCalledTimes(1);
    expect(harness.files.get(configFile)).toBe(original);
    expect([...harness.files.keys()]).toEqual([configFile]);
    expect(harness.descriptors.size).toBe(0);
    expect(harness.rmSync).toHaveBeenCalledTimes(1);
  });
});
