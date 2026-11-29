import { type EpicsUndoState } from './store.js';

export const UNDO_WINDOW_MS = 10_000;

export interface UndoOffer {
  readonly id: string;
  readonly name: string;
  readonly remainingMs: number | null;
  readonly restoring: boolean;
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
    remainingMs: restoring || failure !== null ? null : Math.min(left, UNDO_WINDOW_MS),
    restoring,
    failure,
  };
};
