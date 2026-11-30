import { createShortcutsCore } from './core/index.js';

export { chordOf, rankByFuzzy, SEQUENCE_TIMEOUT_MS, type KeyPress, type Layer, type PaletteMode, type PickerField, type Ranked, type RowScope, type ShortcutsState } from './core/index.js';

const core = createShortcutsCore();

export const send = core.send;
export const subscribe = core.subscribe;
export const shortcutsSelectors = core.shortcutsSelectors;
