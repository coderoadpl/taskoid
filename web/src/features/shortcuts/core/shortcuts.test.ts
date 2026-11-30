import { describe, expect, it } from 'vitest';

import type { ShortcutScope } from '@taskoid/domain';

import { createShortcutsCore, fuzzyMatch, rankByFuzzy, rankGroups, resolveKey, SEQUENCE_TIMEOUT_MS, type KeyPress } from './index.js';

const press = (key: string, at = 0, extra: Partial<KeyPress> = {}): KeyPress => ({
  key, meta: false, ctrl: false, alt: false, shift: false, repeat: false, composing: false, typing: false, at, mac: false, ...extra,
});

const LIST: readonly ShortcutScope[] = ['global', 'list'];

const typeKeys = (keys: readonly (string | KeyPress)[], scopes: readonly ShortcutScope[] = LIST) => {
  const core = createShortcutsCore();
  return keys.map((key, index) => {
    core.send({ type: 'keyRequested', press: typeof key === 'string' ? press(key, index * 100) : key, scopes });
    return core.shortcutsSelectors.snapshot().matched;
  });
};

describe('keyboard layer: sequences', () => {
  it('fires a two-key sequence and nothing on its first key', () => {
    expect(typeKeys(['g', 'i'])).toEqual([null, 'goInbox']);
    expect(typeKeys(['g', 't', 'g', 'u', 'g', 'b'])).toEqual([null, 'goToday', null, 'goUpcoming', null, 'goBoard']);
  });

  it('drops a sequence whose second key comes after the timeout', () => {
    expect(typeKeys([press('g', 0), press('i', SEQUENCE_TIMEOUT_MS + 1)])).toEqual([null, null]);
    expect(typeKeys([press('g', 0), press('i', SEQUENCE_TIMEOUT_MS)])).toEqual([null, 'goInbox']);
  });

  it('swallows the key that breaks a sequence and keeps g o silent while the Overview is unavailable', () => {
    expect(typeKeys(['g', 'e', 'e'])).toEqual([null, null, 'complete']);
    expect(typeKeys(['g', 'o'])).toEqual([null, null]);
  });

  it('fires single keys only in the scopes that declare them', () => {
    expect(typeKeys(['q', '/', '?', 'x', 'o', 'Enter', 'e', 's', 'p', 'd', 'l', 'a', 'm', 'Backspace', 'Delete', 'j', 'k'])).toEqual([
      'quickAdd', 'search', 'cheatSheet', 'select', 'open', 'open', 'complete', 'status', 'priority', 'due', 'labels', 'assignee', 'move', 'delete', 'delete', 'next', 'previous',
    ]);
    expect(typeKeys(['x', 'e', 'j'], ['global'])).toEqual([null, null, null]);
    expect(typeKeys(['x', 'Enter', 'e'], ['global', 'inspector'])).toEqual([null, null, 'complete']);
  });

  it('opens the palette with Cmd+K on a Mac and Ctrl+K elsewhere, but not with the other modifier, both, Alt or Shift', () => {
    expect(typeKeys([press('k', 0, { meta: true, mac: true }), press('K', 1, { ctrl: true })])).toEqual(['palette', 'palette']);
    expect(typeKeys([
      press('k', 0, { ctrl: true, mac: true }),
      press('k', 1, { meta: true }),
      press('k', 2, { meta: true, ctrl: true, mac: true }),
      press('k', 3, { ctrl: true, alt: true }),
      press('K', 4, { ctrl: true, shift: true }),
    ])).toEqual([null, null, null, null, null]);
  });

  it('opens the palette while a g sequence is pending', () => {
    expect(typeKeys(['g', press('k', 100, { ctrl: true })])).toEqual([null, 'palette']);
    expect(typeKeys(['g', press('k', 100, { meta: true, mac: true }), 'i'])).toEqual([null, 'palette', null]);
  });

  it('cycles focus with F6 even from a field, but not with a modifier', () => {
    expect(typeKeys([press('F6', 0), press('F6', 1, { typing: true }), press('F6', 2, { shift: true }), press('F6', 3, { ctrl: true })]))
      .toEqual(['cycleFocus', 'cycleFocus', null, null]);
  });

  it('never fires a letter with an undeclared modifier', () => {
    expect(typeKeys([
      press('e', 0, { ctrl: true }),
      press('E', 1, { shift: true }),
      press('e', 2, { alt: true }),
      press('Enter', 3, { shift: true }),
      press('Backspace', 4, { ctrl: true }),
    ])).toEqual([null, null, null, null, null]);
  });

  it('lets Shift spell a symbol and reads Caps Lock letters as plain ones', () => {
    expect(typeKeys([press('?', 0, { shift: true }), press('E', 1)])).toEqual(['cheatSheet', 'complete']);
  });

  it('repeats only the bindings that declare it', () => {
    expect(typeKeys([press('j', 0), press('j', 1, { repeat: true }), press('e', 2, { repeat: true })])).toEqual(['next', 'next', null]);
  });
});

describe('keyboard layer: typing and IME', () => {
  it('never fires while the user types in a field', () => {
    const typing = { typing: true };
    expect(typeKeys([press('q', 0, typing), press('g', 1, typing), press('i', 2, typing), press('?', 3, typing), press('Backspace', 4, typing)]))
      .toEqual([null, null, null, null, null]);
  });

  it('still opens the palette from a field, but never during an IME composition', () => {
    expect(typeKeys([press('k', 0, { ctrl: true, typing: true })])).toEqual(['palette']);
    expect(typeKeys([press('k', 0, { ctrl: true, composing: true }), press('e', 1, { composing: true }), press('Process', 2)])).toEqual([null, null, null]);
  });

  it('lets a composition end a pending sequence without firing it', () => {
    expect(typeKeys([press('g', 0), press('i', 1, { composing: true }), press('i', 2)])).toEqual([null, null, null]);
  });

  it('reads the chord of a key without touching the pending sequence', () => {
    expect(resolveKey(null, press('Escape'), LIST)).toEqual({ kind: 'ignored' });
    expect(resolveKey(null, press('g', 5), LIST)).toEqual({ kind: 'pending', pending: { keys: ['g'], at: 5 } });
  });
});

describe('keyboard layer: rows', () => {
  const core = () => {
    const instance = createShortcutsCore();
    instance.send({ type: 'rowsChanged', scope: 'list', ids: ['a', 'b', 'c', 'd'] });
    return instance;
  };

  it('moves the cursor with j/k inside the list and starts at either end', () => {
    const down = core();
    down.send({ type: 'cursorMoved', step: 1 });
    expect(down.shortcutsSelectors.snapshot().cursor).toBe('a');
    for (let step = 0; step < 5; step += 1) down.send({ type: 'cursorMoved', step: 1 });
    expect(down.shortcutsSelectors.snapshot().cursor).toBe('d');
    const up = core();
    up.send({ type: 'cursorMoved', step: -1 });
    expect(up.shortcutsSelectors.snapshot().cursor).toBe('d');
  });

  it('keeps the cursor on its task across a refetch that reorders the list', () => {
    const instance = core();
    instance.send({ type: 'cursorSelected', id: 'b' });
    instance.send({ type: 'rowsChanged', scope: 'list', ids: ['d', 'c', 'b', 'a'] });
    expect(instance.shortcutsSelectors.snapshot()).toMatchObject({ cursor: 'b', cursorIndex: 2 });
    instance.send({ type: 'cursorMoved', step: 1 });
    expect(instance.shortcutsSelectors.snapshot().cursor).toBe('a');
  });

  it('moves the cursor to the row that took the place of a task that left the list', () => {
    const instance = core();
    instance.send({ type: 'cursorSelected', id: 'c' });
    instance.send({ type: 'rowsChanged', scope: 'list', ids: ['a', 'b', 'd'] });
    expect(instance.shortcutsSelectors.snapshot().cursor).toBe('d');
    instance.send({ type: 'rowsChanged', scope: 'list', ids: ['a'] });
    expect(instance.shortcutsSelectors.snapshot().cursor).toBe('a');
    instance.send({ type: 'rowsChanged', scope: 'list', ids: [] });
    expect(instance.shortcutsSelectors.snapshot().cursor).toBeNull();
  });

  it('marks rows with x, aims actions at the marks before the cursor and drops marks that left the list', () => {
    const instance = core();
    instance.send({ type: 'cursorSelected', id: 'a' });
    expect(instance.shortcutsSelectors.targets()).toEqual(['a']);
    instance.send({ type: 'rowMarkRequested' });
    instance.send({ type: 'cursorSelected', id: 'c' });
    instance.send({ type: 'rowMarkRequested' });
    expect(instance.shortcutsSelectors.targets()).toEqual(['a', 'c']);
    instance.send({ type: 'rowMarkRequested' });
    expect(instance.shortcutsSelectors.targets()).toEqual(['a']);
    instance.send({ type: 'rowsChanged', scope: 'list', ids: ['b', 'c'] });
    expect(instance.shortcutsSelectors.targets()).toEqual(['c']);
    instance.send({ type: 'marksCancelled' });
    expect(instance.shortcutsSelectors.snapshot().marked).toEqual([]);
  });

  it('opens one layer at a time and opens a picker only with a target', () => {
    const instance = core();
    instance.send({ type: 'pickerOpened', field: 'priority', targets: [] });
    expect(instance.shortcutsSelectors.snapshot().layer).toEqual({ kind: 'none' });
    instance.send({ type: 'pickerOpened', field: 'priority', targets: ['a'] });
    expect(instance.shortcutsSelectors.snapshot().layer).toEqual({ kind: 'picker', field: 'priority', targets: ['a'] });
    instance.send({ type: 'paletteOpened', mode: 'tasks', targets: ['INB-1'] });
    expect(instance.shortcutsSelectors.snapshot().layer).toEqual({ kind: 'palette', mode: 'tasks', targets: ['INB-1'] });
    instance.send({ type: 'cheatSheetOpened' });
    expect(instance.shortcutsSelectors.snapshot().layer).toEqual({ kind: 'cheatSheet' });
    instance.send({ type: 'layerClosed' });
    expect(instance.shortcutsSelectors.snapshot().layer).toEqual({ kind: 'none' });
  });

  it('cycles the palette scope both ways, keeps the targets taken at open and leaves other layers alone', () => {
    const instance = core();
    instance.send({ type: 'paletteScopeChanged', step: 1 });
    expect(instance.shortcutsSelectors.snapshot().layer).toEqual({ kind: 'none' });
    instance.send({ type: 'paletteOpened', mode: 'everything', targets: ['INB-1'] });
    const modes = [1, 1, 1, -1, -1].map((step) => {
      instance.send({ type: 'paletteScopeChanged', step: step === 1 ? 1 : -1 });
      const { layer } = instance.shortcutsSelectors.snapshot();
      return layer.kind === 'palette' ? `${layer.mode}:${layer.targets.join(',')}` : layer.kind;
    });
    expect(modes).toEqual(['tasks:INB-1', 'commands:INB-1', 'everything:INB-1', 'commands:INB-1', 'tasks:INB-1']);
  });
});

describe('palette filtering', () => {
  it('finds a task by ref or title, ignoring case and Polish diacritics', () => {
    expect(fuzzyMatch('kam14', 'KAM-14')).toMatchObject({ indices: [0, 1, 2, 4, 5] });
    expect(fuzzyMatch('zolta', 'Żółta łódź')).toMatchObject({ indices: [0, 1, 2, 3, 4] });
    expect(fuzzyMatch('lodz', 'Żółta łódź')).toMatchObject({ indices: [6, 7, 8, 9] });
    expect(fuzzyMatch('xyz', 'Kamper')).toBeNull();
    expect(fuzzyMatch('Complete or reopen', 'Complete or reopen')).toMatchObject({ indices: [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 12, 13, 14, 15, 16, 17] });
    expect(fuzzyMatch('comre', 'Complete or reopen')).toMatchObject({ indices: [0, 1, 2, 12, 13] });
    expect(fuzzyMatch('jęz eng', 'Język: English')?.indices).toHaveLength(6);
    expect(fuzzyMatch('  ', 'Kamper')).toEqual({ score: 0, indices: [] });
  });

  it('ranks a contiguous word-start hit above a scattered one and keeps the input order on ties', () => {
    const items = ['Settings', 'Set due date', 'Assign to me', 'Upcoming', 'Go to Today'];
    expect(rankByFuzzy(items, 'set', (item) => [item]).map((ranked) => ranked.item)).toEqual(['Settings', 'Set due date']);
    expect(rankByFuzzy(items, 'to', (item) => [item]).map((ranked) => ranked.item)).toEqual(['Go to Today', 'Assign to me']);
    expect(rankByFuzzy(items, '', (item) => [item]).map((ranked) => ranked.item)).toEqual(items);
  });

  it('matches on the best of several fields and reports which one', () => {
    const tasks = [{ ref: 'KAM-14', title: 'Book the ferry' }, { ref: 'INB-2', title: 'Kamper insurance' }];
    const ranked = rankByFuzzy(tasks, 'kam', (task) => [task.ref, task.title]);
    expect(ranked.map((entry) => [entry.item.ref, entry.field])).toEqual([['KAM-14', 0], ['INB-2', 1]]);
  });

  it('puts the group with the best hit first and keeps the given group order when nothing is typed', () => {
    const items = [
      { group: 'Commands', label: 'Keyboard shortcuts' },
      { group: 'Commands', label: 'Delete the task' },
      { group: 'Views', label: 'Inbox' },
      { group: 'Views', label: 'Board' },
    ];
    const ranked = (query: string, limit = 30) => rankGroups(items, query, (item) => [item.label], limit).map((entry) => `${entry.group}: ${entry.items.map((item) => item.label).join(', ')}`);
    expect(ranked('Board')).toEqual(['Views: Board', 'Commands: Keyboard shortcuts']);
    expect(ranked('', 1)).toEqual(['Commands: Keyboard shortcuts', 'Views: Inbox']);
  });
});
