import { describe, expect, it } from 'vitest';

import { isComposing, isTyping, keyCaps, keysText, platformOf } from './keys.js';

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
    expect(keyCaps(['ArrowUp', 'ArrowDown', 'Tab'], 'other')).toEqual(['↑', '↓', 'Tab']);
  });

  it('reads Apple platforms from the user agent', () => {
    expect(platformOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)')).toBe('mac');
    expect(platformOf('Mozilla/5.0 (X11; Linux x86_64)')).toBe('other');
  });

  it('reads an IME composition from the flag or from the processing key code', () => {
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true }))).toBe(true);
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229 }))).toBe(true);
    expect(isComposing(new KeyboardEvent('keydown', { key: 'Escape' }))).toBe(false);
  });

  it('counts text entry as typing but not a checkbox, a button or another control that takes no text', () => {
    const input = (type: string) => Object.assign(document.createElement('input'), { type });
    for (const type of ['text', 'search', 'email', 'number', 'date']) expect(isTyping(input(type))).toBe(true);
    for (const type of ['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file']) expect(isTyping(input(type))).toBe(false);
    expect(isTyping(document.createElement('textarea'))).toBe(true);
    expect(isTyping(document.createElement('select'))).toBe(true);
    expect(isTyping(document.createElement('button'))).toBe(false);
    expect(isTyping(null)).toBe(false);
  });
});
