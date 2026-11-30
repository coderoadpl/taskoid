import type { ShortcutScope } from '@taskoid/domain';

import type { KeyPress } from './keymap.js';
import type { PaletteMode, PickerField, RowScope } from './layer.js';

export type ShortcutsEvent =
  | { type: 'keyRequested'; press: KeyPress; scopes: readonly ShortcutScope[] }
  | { type: 'rowsChanged'; scope: RowScope; ids: readonly string[] }
  | { type: 'cursorMoved'; step: 1 | -1 }
  | { type: 'cursorSelected'; id: string }
  | { type: 'rowMarkRequested' }
  | { type: 'marksCancelled' }
  | { type: 'paletteOpened'; mode: PaletteMode; targets: readonly string[] }
  | { type: 'paletteScopeChanged'; step: 1 | -1 }
  | { type: 'pickerOpened'; field: PickerField; targets: readonly string[] }
  | { type: 'cheatSheetOpened' }
  | { type: 'layerClosed' };
