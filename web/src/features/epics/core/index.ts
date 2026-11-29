import { type EpicsEvent } from './events.js';
import { undoOfferOf, type UndoOffer } from './selectors.js';
import { createEpicsStore, type EpicsGateway, type EpicsUndoState } from './store.js';

export type { EpicsEvent } from './events.js';
export { type UndoOffer } from './selectors.js';
export { UNDO_WINDOW_MS } from './store.js';
export type { EpicsGateway, GatewayResult } from './store.js';

export interface EpicsDescriptors<TInvalidates> {
  readonly invalidates: TInvalidates;
}

export interface EpicsCoreDeps<TInvalidates> {
  readonly gateway: EpicsGateway;
  readonly descriptors: EpicsDescriptors<TInvalidates>;
}

export interface EpicsSelectors<TInvalidates> {
  readonly invalidates: TInvalidates;
  snapshot(): EpicsUndoState;
  undoOffer(now: number): UndoOffer | null;
}

export interface EpicsCore<TInvalidates> {
  send(event: EpicsEvent): void;
  subscribe(listener: () => void): () => void;
  readonly epicsSelectors: EpicsSelectors<TInvalidates>;
}

export const createEpicsCore = <TInvalidates>(deps: EpicsCoreDeps<TInvalidates>): EpicsCore<TInvalidates> => {
  const store = createEpicsStore({ gateway: deps.gateway });
  return {
    send: (event) => {
      store.send(event);
    },
    subscribe: (listener) => store.subscribe(listener),
    epicsSelectors: {
      invalidates: deps.descriptors.invalidates,
      snapshot: () => store.getState(),
      undoOffer: (now) => undoOfferOf(store.getState(), now),
    },
  };
};
