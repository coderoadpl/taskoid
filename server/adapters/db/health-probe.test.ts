import { EventEmitter } from 'node:events';

import pg from 'pg';
import { afterEach, expect, it, vi } from 'vitest';

import { createNodeHealthProbe } from './health-probe.js';

const fixture = vi.hoisted(() => {
  const state: {
    connect: (() => Promise<unknown>) | undefined;
    query: ((text: string) => Promise<{ rows: unknown[] }>) | undefined;
    texts: string[];
  } = { connect: undefined, query: undefined, texts: [] };
  return { ...state, release: vi.fn(), end: vi.fn(async () => undefined) };
});
vi.mock('pg', () => ({ default: { Pool: class {
  idleCount = 0; totalCount = 0; waitingCount = 0;
  constructor(readonly options: { max?: number } = {}) {}
  on() { return this; }
  async connect() { return fixture.connect?.() ?? new Client(); }
  end = fixture.end;
} } }));
class Client extends EventEmitter {
  release = fixture.release;
  async query(input: string | { text: string }) {
    const text = typeof input === 'string' ? input : input.text;
    fixture.texts.push(text);
    if (fixture.query !== undefined) return fixture.query(text);
    return { rows: text.includes('to_regclass') ? [{ present: false }] : [] };
  }
}
const deferred = <T>() => {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
};
const setup = () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const main = new pg.Pool({ max: 1 });
  const probe = createNodeHealthProbe('postgresql://fixture:fixture@localhost/fixture', main, 'drizzle', () => undefined);
  const sample = () => {
    if (probe.health.sample === undefined) throw new Error('Missing sample');
    return probe.health.sample();
  };
  return { main, probe, sample };
};
afterEach(() => {
  vi.useRealTimers(); fixture.connect = undefined; fixture.query = undefined;
  fixture.texts.length = 0; fixture.release.mockClear(); fixture.end.mockClear();
});

it('bounds a late checkout, shares the result while draining and destroys the late client without SQL', async () => {
  const gate = deferred<Client>(); fixture.connect = () => gate.promise;
  const { probe, sample } = setup();
  const first = sample(); expect(sample()).toBe(first);
  await vi.advanceTimersByTimeAsync(1_499);
  expect(fixture.release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await expect(first).resolves.toEqual({ database: 'down' });
  expect(sample()).toBe(first);
  gate.resolve(new Client());
  await probe.close();
  expect(fixture.release).toHaveBeenCalledExactlyOnceWith(true);
  expect(fixture.texts).toEqual([]);
  expect(fixture.end).toHaveBeenCalledTimes(1);
});

it.each(['deadline', 'shutdown'] as const)('destroys a checked-out stalled query once on %s and observes its late result', async (cause) => {
  const gate = deferred<{ rows: unknown[] }>();
  fixture.query = (text) => text === 'SELECT 1' ? gate.promise : Promise.resolve({ rows: [] });
  const { probe, sample } = setup();
  const first = sample();
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.texts.at(-1)).toBe('SELECT 1');
  const closing = cause === 'shutdown' ? probe.close() : undefined;
  if (cause === 'deadline') await vi.advanceTimersByTimeAsync(1_500);
  await expect(first).resolves.toEqual({ database: 'down' });
  expect(fixture.release).toHaveBeenCalledExactlyOnceWith(true);
  gate.resolve({ rows: [] });
  await closing;
  await probe.close();
  expect(fixture.texts).not.toContain('COMMIT');
  expect(fixture.release).toHaveBeenCalledTimes(1);
});

it('refuses saturated main-pool demand without creating a health waiter', async () => {
  const { main, probe, sample } = setup();
  Object.defineProperties(main, { totalCount: { value: 1 }, idleCount: { value: 0 } });
  await expect(sample()).resolves.toEqual({ database: 'down' });
  expect(fixture.texts).toEqual([]);
  await probe.close();
  expect(fixture.end).not.toHaveBeenCalled();
});

it('returns a fresh sample after release, and preserves pending-ledger classification', async () => {
  const { probe, sample } = setup();
  expect(await sample()).toMatchObject({ database: 'up', migrations: { state: 'pending' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(await probe.health.pingDatabase()).toBe(true);
  expect(await probe.health.migrationStatus()).toMatchObject({ state: 'pending' });
  await probe.close(); await probe.close();
  expect(await sample()).toEqual({ database: 'down' });
  expect(fixture.release.mock.calls.every(([destroy]) => destroy === false)).toBe(true);
  expect(fixture.end).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
