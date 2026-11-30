import type { ShortcutsEvent } from './events.js';
import { createShortcutsStore, type ShortcutsState } from './store.js';

export type { ShortcutsEvent } from './events.js';
export type { PaletteMode, PickerField, RowScope } from './layer.js';
export { fuzzyMatch, rankByFuzzy, rankGroups, type FuzzyMatch, type Ranked } from './fuzzy.js';
export { chordOf, resolveKey, SEQUENCE_TIMEOUT_MS, type KeyPress } from './keymap.js';
export type { Layer, ShortcutsState } from './store.js';

export interface ShortcutsCore {
  send(event: ShortcutsEvent): void;
  subscribe(listener: () => void): () => void;
  readonly shortcutsSelectors: {
    snapshot(): ShortcutsState;
    targets(): readonly string[];
  };
}

/** Rung 2: the pending key sequence, the row cursor and selection, and which keyboard layer is open outlive any one render and are shared by the list, the board, the inspector and the palette. */
export const createShortcutsCore = (): ShortcutsCore => {
  const store = createShortcutsStore();
  return {
    send: store.send,
    subscribe: store.subscribe,
    shortcutsSelectors: {
      snapshot: () => store.getState(),
      targets: () => {
        const { marked, cursor } = store.getState();
        return marked.length > 0 ? marked : cursor === null ? [] : [cursor];
      },
    },
  };
};
