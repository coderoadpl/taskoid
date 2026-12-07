import { describe, expect, it } from 'vitest';

import { createCloseRace } from './close-race.js';

describe('close race', () => {
  it('keeps at most one close listener across many settled races', async () => {
    const closing = createCloseRace();
    let peak = 0;
    for (let index = 0; index < 5_000; index += 1) {
      const raced = closing.race(Promise.resolve(index));
      peak = Math.max(peak, closing.listeners);
      expect(await raced).toBe(index);
    }
    expect(peak).toBe(1);
    expect(closing.listeners).toBe(0);
  });

  it('wakes a pending race on close, drops its listener and swallows a later rejection', async () => {
    const closing = createCloseRace();
    const failures: ((error: Error) => void)[] = [];
    const parked = new Promise<string>((_resolve, reject) => {
      failures.push(reject);
    });
    const raced = closing.race(parked);
    expect(closing.listeners).toBe(1);
    closing.close();
    expect(closing.listeners).toBe(0);
    await expect(raced).resolves.toBe('closed');
    for (const fail of failures) fail(new Error('premature close'));
    await expect(closing.race(new Promise(() => undefined))).resolves.toBe('closed');
    expect(closing.listeners).toBe(0);
  });

  it('passes a rejection through while still open', async () => {
    const closing = createCloseRace();
    await expect(closing.race(Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(closing.listeners).toBe(0);
  });

  const unprintable: unknown = { toString: () => { throw new Error('unprintable'); } };
  const bare: unknown = Object.create(null);
  it.each([
    ['a value whose toString throws', unprintable],
    ['a prototype-less object', bare],
  ])('settles on a rejection with %s without stringifying it', async (_label, value) => {
    const closing = createCloseRace();
    const failure = await closing.race(Promise.reject(value)).then(() => null, (error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure instanceof Error ? failure.cause : null).toBe(value);
    expect(closing.listeners).toBe(0);
  });
});
