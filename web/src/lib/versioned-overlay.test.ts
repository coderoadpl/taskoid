import { describe, expect, it } from 'vitest';

import { emptyOverlay, followOwnWrites, newerOf, shownBase, withoutOwn, withSaved } from './versioned-overlay.js';

interface Fields { name: string; description: string }

describe('versioned overlay', () => {
  it('keeps each saved value with the version it was edited against', () => {
    const first = withSaved(emptyOverlay<Fields>(), { name: 'A' }, ['name'], 1);
    const second = withSaved(first, { description: 'B' }, ['description'], 2);
    expect(second).toEqual({ values: { name: 'A', description: 'B' }, bases: { name: 1, description: 2 } });
    expect(shownBase(second, 'name', 5)).toBe(1);
    expect(shownBase(emptyOverlay<Fields>(), 'name', 5)).toBe(5);
  });

  it('drops only the values a rejected write put there and keeps a later edit of the same field', () => {
    const rejected = { name: 'A' };
    const overlay = withSaved(withSaved(emptyOverlay<Fields>(), rejected, ['name'], 1), { description: 'B' }, ['description'], 2);
    expect(withoutOwn(overlay, rejected, ['name'])).toEqual({ values: { description: 'B' }, bases: { description: 2 } });
    const later = withSaved(overlay, { name: 'C' }, ['name'], 3);
    expect(withoutOwn(later, rejected, ['name'])).toEqual(later);
  });

  it('walks a chain of own writes to the newest version and stops at an unknown one', () => {
    expect(followOwnWrites(new Map([[1, 2], [2, 4]]), 1)).toBe(4);
    expect(followOwnWrites(new Map([[1, 2]]), 3)).toBe(3);
  });

  it('never replaces a newer or equal cached version with a confirmed write', () => {
    expect(newerOf(undefined, { version: 2, name: 'new' })).toEqual({ version: 2, name: 'new' });
    expect(newerOf({ version: 1, name: 'old' }, { version: 2, name: 'new' })).toEqual({ version: 2, name: 'new' });
    expect(newerOf({ version: 3, name: 'newer' }, { version: 2, name: 'new' })).toEqual({ version: 3, name: 'newer' });
    expect(newerOf({ version: 2, name: 'same' }, { version: 2, name: 'new' })).toEqual({ version: 2, name: 'same' });
  });
});
