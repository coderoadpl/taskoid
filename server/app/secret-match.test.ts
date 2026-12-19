import { describe, expect, it } from 'vitest';

import { secretMatches } from './secret-match.js';

const expected = 'backfill-secret-fixture-of-sufficient-length';

describe('secretMatches', () => {
  it('accepts the exact secret', () => {
    expect(secretMatches(expected, expected)).toBe(true);
  });

  it.each([
    ['a missing header', undefined],
    ['an empty header', ''],
    ['a shorter prefix', expected.slice(0, -1)],
    ['a longer value', `${expected}x`],
    ['a same-length mismatch', `${expected.slice(0, -1)}X`],
  ])('refuses %s', (_label, provided) => {
    expect(secretMatches(provided, expected)).toBe(false);
  });
});
