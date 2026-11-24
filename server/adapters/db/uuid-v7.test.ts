import { afterEach, describe, expect, it, vi } from 'vitest';

import { createUuidV7Generator } from './uuid-v7.js';

const millis = 1_800_000_000_000;

afterEach(() => vi.restoreAllMocks());

describe('UUIDv7 IdGenerator', () => {
  it('uses the RFC 9562 48-bit Unix-millisecond timestamp, version 7 and variant 10', () => {
    vi.spyOn(Date, 'now').mockReturnValue(millis);
    const ids = createUuidV7Generator();
    const invalid = Array.from({ length: 10_000 }, () => ids.nextId()).filter((id) =>
      !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)
      || Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16) !== millis);
    expect(invalid).toEqual([]);
  });

  it('stays strictly ordered and unique within a millisecond and across clock rollback', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(millis);
    const ids = createUuidV7Generator();
    const generated = Array.from({ length: 10_000 }, () => ids.nextId());
    clock.mockReturnValue(millis - 1000);
    generated.push(ids.nextId());
    clock.mockReturnValue(millis + 1000);
    generated.push(ids.nextId());
    expect(new Set(generated).size).toBe(generated.length);
    expect([...generated].sort()).toEqual(generated);
  });

  it('seeds separate generators with independent cryptographic randomness', () => {
    vi.spyOn(Date, 'now').mockReturnValue(millis);
    const generated = Array.from({ length: 100 }, () => createUuidV7Generator().nextId());
    expect(new Set(generated).size).toBe(generated.length);
  });
});
