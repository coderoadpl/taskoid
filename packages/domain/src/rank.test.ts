import { expect, it } from 'vitest';
import { generateKeyBetween, rankSchema } from './rank.js';

it('a generated key sorts strictly between its anchors and is never equal to either', () => {
  for (let seed = 1; seed <= 24; seed++) {
    let random = seed;
    const keys: string[] = [];
    for (let insertion = 0; insertion < 1000; insertion++) {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      const index = random % (keys.length + 1);
      const before = keys[index - 1] ?? null;
      const after = keys[index] ?? null;
      const key = generateKeyBetween(before, after);
      expect(rankSchema.safeParse(key).success).toBe(true);
      if (before !== null) expect(key > before).toBe(true);
      if (after !== null) expect(key < after).toBe(true);
      keys.splice(index, 0, key);
    }
    expect(new Set(keys).size).toBe(keys.length);
  }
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
