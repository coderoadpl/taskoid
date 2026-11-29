import { UNDO_WINDOW_MS, type EpicsUndoState } from './store.js';

export interface UndoOffer {
  readonly id: string;
  readonly name: string;
  readonly restoring: boolean;
  readonly canUndo: boolean;
  readonly failure: { readonly error: unknown } | null;
}

export const undoOfferOf = (state: EpicsUndoState, now: number): UndoOffer | null => {
  const { deleted, restoring, failure } = state;
  if (deleted === null) return null;
  const left = deleted.at + UNDO_WINDOW_MS - now;
  if (left <= 0 && !restoring && failure === null) return null;
  return {
    id: deleted.id,
    name: deleted.name,
    restoring,
    canUndo: !restoring && left > 0,
    failure,
  };
};
