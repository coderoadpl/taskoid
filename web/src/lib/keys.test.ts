import { describe, expect, it } from 'vitest';

import { keyCaps, keysText, platformOf } from './keys.js';

describe('key caps', () => {
  it('spells the palette chord for the platform', () => {
    expect(keyCaps(['mod+k'], 'mac')).toEqual(['⌘K']);
    expect(keyCaps(['mod+k'], 'other')).toEqual(['Ctrl+K']);
  });

  it('gives each key of a sequence its own cap and names the special keys', () => {
    expect(keyCaps(['g', 'i'], 'other')).toEqual(['G', 'I']);
    expect(keyCaps(['Enter'], 'mac')).toEqual(['↵']);
    expect(keysText(['Backspace'], 'other')).toBe('⌫');
    expect(keysText(['Delete'], 'other')).toBe('Del');
    expect(keysText(['?'], 'mac')).toBe('?');
  });

  it('reads Apple platforms from the user agent', () => {
    expect(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('mac');
    expect(platformOf('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
  });
});
