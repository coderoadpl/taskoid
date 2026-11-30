import { describe, expect, it } from 'vitest';

import { INTER_LATIN_EXT_RANGE, INTER_LATIN_RANGE } from '../../theme/taskoid-theme.js';
import { copy } from '../../lib/copy.js';

const covered = [INTER_LATIN_RANGE, INTER_LATIN_EXT_RANGE].flatMap((ranges) => ranges.split(',')).map((range) => {
  const [from = '', to = from] = range.trim().replace('U+', '').split('-');
  return [Number.parseInt(from, 16), Number.parseInt(to, 16)] as const;
});

const isCovered = (codepoint: number) => covered.some(([from, to]) => codepoint >= from && codepoint <= to);

describe('copy catalogs', () => {
  it('use only codepoints the loaded Inter latin and latin-ext faces cover', () => {
    for (const [locale, catalog] of Object.entries(copy)) {
      for (const [key, text] of Object.entries(catalog)) {
        expect([...text].filter((char) => !isCovered(char.codePointAt(0) ?? 0)), `${locale}.${key}`).toEqual([]);
      }
    }
  });
});
