import { createStore } from '@xstate/store';

import { type EpicsEvent } from './events.js';

export const UNDO_WINDOW_MS = 10_000;

export type GatewayResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: unknown };

export interface EpicsGateway {
  restoreEpic(input: { readonly id: string }): Promise<GatewayResult>;
}

interface DeletedEpic {
  readonly id: string;
  readonly name: string;
  readonly at: number;
}

export interface EpicsUndoState {
  readonly deleted: DeletedEpic | null;
  readonly restoring: boolean;
  readonly failure: { readonly error: unknown } | null;
  readonly committedRev: number;
}

export interface EpicsStore {
  send(event: EpicsEvent): void;
  subscribe(listener: () => void): () => void;
  getState(): EpicsUndoState;
}

type SettleEvent =
  | { readonly type: '_restored'; readonly id: string }
  | { readonly type: '_restoreFailed'; readonly id: string; readonly error: unknown };

const settle = (id: string, result: GatewayResult): SettleEvent =>
  result.ok ? { type: '_restored', id } : { type: '_restoreFailed', id, error: result.error };

const initial: EpicsUndoState = { deleted: null, restoring: false, failure: null, committedRev: 0 };

export const createEpicsStore = (deps: { readonly gateway: EpicsGateway }): EpicsStore => {
  const store = createStore({
    context: initial,
    on: {
      epicRemoveSucceeded: (ctx, event: { id: string; name: string; at: number }) => ({
        ...ctx,
        deleted: { id: event.id, name: event.name, at: event.at },
        restoring: false,
        failure: null,
      }),

      undoRequested: (ctx, event: { at: number }, enq) => {
        const deleted = ctx.deleted;
        if (deleted === null || ctx.restoring || event.at >= deleted.at + UNDO_WINDOW_MS) return;
        enq.effect(({ send }) => {
          void deps.gateway
            .restoreEpic({ id: deleted.id })
            .then((result) => send(settle(deleted.id, result)));
        });
        return { ...ctx, restoring: true, failure: null };
      },

      undoClosed: (ctx) => ({ ...ctx, deleted: null, restoring: false, failure: null }),

      _restored: (ctx, event: { id: string }) => ({
        ...ctx,
        ...(ctx.deleted?.id === event.id ? { deleted: null, restoring: false, failure: null } : {}),
        committedRev: ctx.committedRev + 1,
      }),

      _restoreFailed: (ctx, event: { id: string; error: unknown }) =>
        ctx.deleted?.id === event.id ? { ...ctx, restoring: false, failure: { error: event.error } } : ctx,
    },
  });

  return {
    send: (event) => {
      store.send(event);
    },
    subscribe: (listener) => {
      const subscription = store.subscribe(() => {
        listener();
      });
      return () => {
        subscription.unsubscribe();
      };
    },
    getState: () => store.getSnapshot().context,
  };
};
