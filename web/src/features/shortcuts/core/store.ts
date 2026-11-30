import { createStore } from '@xstate/store';
import type { ShortcutId, ShortcutScope } from '@taskoid/domain';

import type { ShortcutsEvent } from './events.js';
import { PALETTE_MODES, type PaletteMode, type PickerField, type RowScope } from './layer.js';
import { resolveKey, type KeyPress, type PendingSequence } from './keymap.js';

export type Layer =
  | { readonly kind: 'none' }
  | { readonly kind: 'palette'; readonly mode: PaletteMode; readonly targets: readonly string[] }
  | { readonly kind: 'picker'; readonly field: PickerField; readonly targets: readonly string[] }
  | { readonly kind: 'cheatSheet' };

export interface ShortcutsState {
  readonly pending: PendingSequence | null;
  readonly matched: ShortcutId | null;
  readonly rows: { readonly scope: RowScope | null; readonly ids: readonly string[] };
  readonly cursor: string | null;
  readonly cursorIndex: number;
  readonly marked: readonly string[];
  readonly layer: Layer;
}

export interface ShortcutsStore {
  send(event: ShortcutsEvent): void;
  subscribe(listener: () => void): () => void;
  getState(): ShortcutsState;
}

const CLOSED: Layer = { kind: 'none' };

const initial: ShortcutsState = {
  pending: null,
  matched: null,
  rows: { scope: null, ids: [] },
  cursor: null,
  cursorIndex: -1,
  marked: [],
  layer: CLOSED,
};

const followRows = (state: ShortcutsState, scope: RowScope, ids: readonly string[]): ShortcutsState => {
  const kept = state.cursor === null ? -1 : ids.indexOf(state.cursor);
  const index = kept >= 0 || state.cursor === null || ids.length === 0 ? kept : Math.min(state.cursorIndex, ids.length - 1);
  const present = new Set(ids);
  return {
    ...state,
    rows: { scope, ids },
    cursor: index < 0 ? null : ids[index] ?? null,
    cursorIndex: index,
    marked: state.marked.filter((id) => present.has(id)),
  };
};

const stepped = (state: ShortcutsState, step: 1 | -1): ShortcutsState => {
  const { ids } = state.rows;
  if (ids.length === 0) return state;
  const index = state.cursor === null ? (step === 1 ? 0 : ids.length - 1) : Math.min(Math.max(state.cursorIndex + step, 0), ids.length - 1);
  return { ...state, cursor: ids[index] ?? null, cursorIndex: index };
};

export const createShortcutsStore = (): ShortcutsStore => {
  const store = createStore({
    context: initial,
    on: {
      keyRequested: (ctx, event: { press: KeyPress; scopes: readonly ShortcutScope[] }): ShortcutsState => {
        const result = resolveKey(ctx.pending, event.press, event.scopes);
        return {
          ...ctx,
          pending: result.kind === 'pending' ? result.pending : null,
          matched: result.kind === 'matched' ? result.id : null,
        };
      },
      rowsChanged: (ctx, event: { scope: RowScope; ids: readonly string[] }) => followRows(ctx, event.scope, event.ids),
      cursorMoved: (ctx, event: { step: 1 | -1 }) => stepped(ctx, event.step),
      cursorSelected: (ctx, event: { id: string }): ShortcutsState => {
        const index = ctx.rows.ids.indexOf(event.id);
        return index < 0 ? ctx : { ...ctx, cursor: event.id, cursorIndex: index };
      },
      rowMarkRequested: (ctx): ShortcutsState => {
        const { cursor } = ctx;
        if (cursor === null) return ctx;
        return { ...ctx, marked: ctx.marked.includes(cursor) ? ctx.marked.filter((id) => id !== cursor) : [...ctx.marked, cursor] };
      },
      marksCancelled: (ctx): ShortcutsState => (ctx.marked.length === 0 ? ctx : { ...ctx, marked: [] }),
      paletteOpened: (ctx, event: { mode: PaletteMode; targets: readonly string[] }): ShortcutsState =>
        ({ ...ctx, pending: null, layer: { kind: 'palette', mode: event.mode, targets: event.targets } }),
      paletteScopeChanged: (ctx, event: { step: 1 | -1 }): ShortcutsState => {
        if (ctx.layer.kind !== 'palette') return ctx;
        const index = PALETTE_MODES.indexOf(ctx.layer.mode);
        const mode = PALETTE_MODES[(index + event.step + PALETTE_MODES.length) % PALETTE_MODES.length] ?? ctx.layer.mode;
        return { ...ctx, layer: { ...ctx.layer, mode } };
      },
      pickerOpened: (ctx, event: { field: PickerField; targets: readonly string[] }): ShortcutsState =>
        event.targets.length === 0 ? ctx : { ...ctx, pending: null, layer: { kind: 'picker', field: event.field, targets: event.targets } },
      cheatSheetOpened: (ctx): ShortcutsState => ({ ...ctx, pending: null, layer: { kind: 'cheatSheet' } }),
      layerClosed: (ctx): ShortcutsState => (ctx.layer.kind === 'none' ? ctx : { ...ctx, layer: CLOSED }),
    },
  });
  return {
    send: (event) => {
      store.send(event);
    },
    subscribe: (listener) => {
      const subscription = store.subscribe(listener);
      return () => subscription.unsubscribe();
    },
    getState: () => store.getSnapshot().context,
  };
};
