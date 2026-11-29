import { createStore } from '@xstate/store';

import type { Category, Position } from './board.js';
import type { MoveTarget, TaskBoardEvent } from './events.js';

export const UNDO_WINDOW_MS = 10_000;

export type MoveResult =
  | { readonly ok: true; readonly version: number; readonly wipExceeded: boolean }
  | { readonly ok: false; readonly error: unknown };

export interface TaskBoardGateway {
  moveTask(input: { readonly taskId: string; readonly statusId: string; readonly position: Position; readonly version: number }): Promise<MoveResult>;
}

export interface MoveOp {
  readonly opId: string;
  readonly taskId: string;
  readonly statusId: string;
  readonly category: Category;
  readonly rank: string;
  readonly at: number;
  readonly committedVersion: number | null;
}

interface UndoRecord {
  readonly taskId: string;
  readonly title: string;
  readonly columnName: string;
  readonly version: number;
  readonly back: MoveTarget;
  readonly at: number;
  readonly wipExceeded: boolean;
}

export interface TaskBoardState {
  readonly ops: readonly MoveOp[];
  readonly undo: UndoRecord | null;
  readonly restoring: boolean;
  readonly failure: { readonly error: unknown } | null;
  readonly committedRev: number;
}

export interface TaskBoardStore {
  send(event: TaskBoardEvent): void;
  subscribe(listener: () => void): () => void;
  getState(): TaskBoardState;
}

type Settled = { readonly opId: string; readonly result: MoveResult };
type PendingUndo = Omit<UndoRecord, 'version' | 'wipExceeded'>;
type SettleEvent =
  | ({ readonly type: '_moveSettled'; readonly undo: PendingUndo } & Settled)
  | ({ readonly type: '_undoSettled' } & Settled);

const moveSettled = (opId: string, result: MoveResult, undo: PendingUndo): SettleEvent => ({ type: '_moveSettled', opId, result, undo });
const undoSettled = (opId: string, result: MoveResult): SettleEvent => ({ type: '_undoSettled', opId, result });

const initial: TaskBoardState = { ops: [], undo: null, restoring: false, failure: null, committedRev: 0 };

const isPending = (ops: readonly MoveOp[], taskId: string) => ops.some((op) => op.taskId === taskId && op.committedVersion === null);

const opFor = (opId: string, taskId: string, target: MoveTarget, at: number): MoveOp =>
  ({ opId, taskId, statusId: target.statusId, category: target.category, rank: target.rank, at, committedVersion: null });

const withOpCommitted = (ops: readonly MoveOp[], opId: string, version: number) =>
  ops.map((op) => (op.opId === opId ? { ...op, committedVersion: version } : op));

export const createTaskBoardStore = (deps: { readonly gateway: TaskBoardGateway; readonly generateId: () => string }): TaskBoardStore => {
  const store = createStore({
    context: initial,
    on: {
      cardMoved: (ctx, event: Omit<Extract<TaskBoardEvent, { type: 'cardMoved' }>, 'type'>, enq) => {
        if (isPending(ctx.ops, event.taskId)) return;
        const opId = deps.generateId();
        enq.effect(({ send }) => {
          void deps.gateway
            .moveTask({ taskId: event.taskId, statusId: event.to.statusId, position: event.to.position, version: event.version })
            .then((result) => send(moveSettled(opId, result, { taskId: event.taskId, title: event.title, columnName: event.columnName, back: event.from, at: event.at })));
        });
        return {
          ...ctx,
          ops: [...ctx.ops.filter((op) => op.taskId !== event.taskId), opFor(opId, event.taskId, event.to, event.at)],
          failure: null,
        };
      },

      undoRequested: (ctx, event: { at: number }, enq) => {
        const undo = ctx.undo;
        if (undo === null || ctx.restoring || event.at >= undo.at + UNDO_WINDOW_MS || isPending(ctx.ops, undo.taskId)) return;
        const opId = deps.generateId();
        enq.effect(({ send }) => {
          void deps.gateway
            .moveTask({ taskId: undo.taskId, statusId: undo.back.statusId, position: undo.back.position, version: undo.version })
            .then((result) => send(undoSettled(opId, result)));
        });
        return {
          ...ctx,
          ops: [...ctx.ops.filter((op) => op.taskId !== undo.taskId), opFor(opId, undo.taskId, undo.back, event.at)],
          restoring: true,
          failure: null,
        };
      },

      undoClosed: (ctx) => ({ ...ctx, undo: null, failure: null }),

      _moveSettled: (ctx, event: Settled & { undo: PendingUndo }) => {
        if (!event.result.ok) return { ...ctx, ops: ctx.ops.filter((op) => op.opId !== event.opId), failure: { error: event.result.error } };
        return {
          ...ctx,
          ops: withOpCommitted(ctx.ops, event.opId, event.result.version),
          undo: { ...event.undo, version: event.result.version, wipExceeded: event.result.wipExceeded },
          restoring: false,
          committedRev: ctx.committedRev + 1,
        };
      },

      _undoSettled: (ctx, event: Settled) => {
        if (!event.result.ok) return { ...ctx, ops: ctx.ops.filter((op) => op.opId !== event.opId), restoring: false, failure: { error: event.result.error } };
        return { ...ctx, ops: withOpCommitted(ctx.ops, event.opId, event.result.version), undo: null, restoring: false, committedRev: ctx.committedRev + 1 };
      },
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
