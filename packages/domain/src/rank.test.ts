import { expect, it } from 'vitest';
import { generateKeyBetween, rankSchema } from './rank.js';

it('a generated key sorts strictly between its anchors and is never equal to either', () => {
  const failures: { seed: number; insertion: number; before: string | null; after: string | null; key: string }[] = [];
  for (let seed = 1; seed <= 24; seed++) {
    let random = seed;
    const keys: string[] = [];
    for (let insertion = 0; insertion < 1000; insertion++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const index = random % (keys.length + 1);
      const before = keys[index - 1] ?? null;
      const after = keys[index] ?? null;
      const key = generateKeyBetween(before, after);
      const valid = rankSchema.safeParse(key).success && (before === null || key > before) && (after === null || key < after);
      if (!valid) failures.push({ seed, insertion, before, after, key });
      keys.splice(index, 0, key);
    }
    expect(new Set(keys).size, String(seed)).toBe(keys.length);
  }
  expect(failures).toEqual([]);
});
it('supports repeated inserts at either boundary and rejects invalid anchors', () => {
  let lower = generateKeyBetween(null, null);
  let upper = lower;
  for (let i = 0; i < 1000; i++) {
    const first = generateKeyBetween(null, lower);
    const last = generateKeyBetween(upper, null);
    expect(first < lower).toBe(true); expect(last > upper).toBe(true);
    lower = first; upper = last;
  }
  for (const [a, b] of [['V', 'V'], ['z', 'V'], ['0', null], ['!', null], [null, '0']] as const) expect(() => generateKeyBetween(a, b)).toThrow();
});

it('integer growth bounds 10000 sequential appends and prepends on both new and migrated ranks', () => {
  for (const seed of [generateKeyBetween(null, null), 'V', 'k', 's', 'w', 'y', 'z', 'zzzzV']) {
    let first = seed;
    let last = seed;
    const failures: { iteration: number; first: string; last: string; lower: string; upper: string }[] = [];
    for (let i = 0; i < 10000; i++) {
      const lower = generateKeyBetween(null, first);
      const upper = generateKeyBetween(last, null);
      const validLower = rankSchema.safeParse(lower).success;
      const validUpper = rankSchema.safeParse(upper).success;
      if (!(lower < first && upper > last && validLower && validUpper)) failures.push({ iteration: i, first, last, lower, upper });
      first = lower;
      last = upper;
    }
    expect(failures, seed).toEqual([]);
    expect(Math.max(first.length, last.length)).toBeLessThanOrEqual(seed === 'V0V' ? 6 : 35);
  }
});

it('keeps fractional insertion compatible with historical and extreme integer keys', () => {
  for (const [before, after] of [['V', 'k'], ['z', 'zV'], ['V0V', 'V1V'], ['00000000000000000000000000000001', null], [null, '000000000000000000000000000000001'], ['z'.repeat(33), null]] as const) {
    const key = generateKeyBetween(before, after);
    expect(rankSchema.safeParse(key).success).toBe(true);
    if (before !== null) expect(key > before).toBe(true);
    if (after !== null) expect(key < after).toBe(true);
  }
});
