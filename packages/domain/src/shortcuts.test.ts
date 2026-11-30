import { describe, expect, it } from 'vitest';

import { availableShortcuts, SHORTCUT_IDS, SHORTCUTS, shortcutById, shortcutCollisions, type ShortcutBinding } from './shortcuts.js';

describe('shortcut table', () => {
  it('lists every id exactly once', () => {
    expect(SHORTCUTS.map((binding) => binding.id)).toEqual([...SHORTCUT_IDS]);
  });

  it('keeps every key sequence unique within each scope', () => {
    expect(shortcutCollisions()).toEqual([]);
  });

  it('reports a binding that repeats or begins another one in a shared scope', () => {
    const clash: ShortcutBinding[] = [
      { id: 'goInbox', keys: [['g', 'i']], scopes: ['global'], labelKey: 'shortcutGoInbox', available: true },
      { id: 'quickAdd', keys: [['g']], scopes: ['global', 'list'], labelKey: 'shortcutQuickAdd', available: true },
      { id: 'select', keys: [['g', 'i']], scopes: ['board'], labelKey: 'shortcutSelect', available: true },
    ];
    expect(shortcutCollisions(clash)).toEqual(['goInbox/quickAdd: g i ~ g']);
  });

  it('keeps the Overview binding in the table but unavailable until the Overview lands', () => {
    expect(shortcutById('goOverview')).toMatchObject({ keys: [['g', 'o']], available: false });
    expect(availableShortcuts().map((binding) => binding.id)).not.toContain('goOverview');
  });

  it('names a label key after its id and declares only the mod modifier', () => {
    for (const binding of SHORTCUTS) {
      expect(binding.labelKey.toLowerCase()).toBe(`shortcut${binding.id}`.toLowerCase());
      for (const key of binding.keys.flat()) expect(key.includes('+') ? key.startsWith('mod+') : true).toBe(true);
    }
  });
});
