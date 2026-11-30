import { SHORTCUTS } from '@taskoid/domain';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { Platform } from '../../lib/keys.js';
import { INTER_LATIN_RANGE } from '../../theme/taskoid-theme.js';
import { Kbd } from '../../components/ui/Kbd.js';

const covered = INTER_LATIN_RANGE.split(',').map((range) => {
  const [from = '', to = from] = range.trim().replace('U+', '').split('-');
  return [Number.parseInt(from, 16), Number.parseInt(to, 16)] as const;
});

const isCovered = (codepoint: number) => covered.some(([from, to]) => codepoint >= from && codepoint <= to);

const EXTRA_KEYS = ['Enter', 'Backspace', 'Delete', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'shift+Enter', 'alt+x', 'mod+shift+k', 'F6'];

describe('Kbd', () => {
  it('never emits a codepoint outside the loaded Inter latin range, on any platform', () => {
    const sequences = [...SHORTCUTS.flatMap((binding) => binding.keys), ...EXTRA_KEYS.map((key) => [key])];
    for (const platform of ['mac', 'other'] satisfies Platform[]) {
      for (const keys of sequences) {
        const { container, unmount } = render(<Kbd keys={keys} platform={platform} />);
        const outside = [...(container.textContent ?? '')].filter((char) => !isCovered(char.codePointAt(0) ?? 0));
        expect(outside, `${platform} ${keys.join(' ')}`).toEqual([]);
        unmount();
      }
    }
  });

  it('draws the keys the font lacks as labelled glyphs', () => {
    const { getByRole, getAllByRole } = render(<Kbd keys={['mod+Backspace', 'Enter']} platform="mac" />);
    expect(getAllByRole('img').map((glyph) => glyph.getAttribute('aria-label'))).toEqual(['Command', 'Backspace', 'Enter']);
    expect(getByRole('img', { name: 'Enter' }).closest('kbd')).not.toBeNull();
  });
});
