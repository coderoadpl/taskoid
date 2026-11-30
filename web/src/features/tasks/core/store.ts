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

interface MoveOp {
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
  readonly back: MoveTarget | null;
  readonly at: number;
  readonly wipExceeded: boolean;
}

export interface TaskBoardState {
  readonly ops: readonly MoveOp[];
  readonly undo: UndoRecord | null;
  readonly restoringOpId: string | null;
  readonly failure: { readonly error: unknown } | null;
  readonly committedRev: number;
  readonly failureRev: number;
}

export interface TaskBoardStore {
  send(event: TaskBoardEvent): void;
  subscribe(listener: () => void): () => void;
  getState(): TaskBoardState;
}

type Settled = { readonly opId: string; readonly taskId: string; readonly result: MoveResult };
type PendingUndo = Omit<UndoRecord, 'version' | 'wipExceeded'>;
type SettleEvent =
  | ({ readonly type: '_moveSettled'; readonly undo: PendingUndo } & Settled)
  | ({ readonly type: '_undoSettled' } & Settled);

const moveSettled = (opId: string, result: MoveResult, undo: PendingUndo): SettleEvent => ({ type: '_moveSettled', opId, taskId: undo.taskId, result, undo });
const undoSettled = (opId: string, taskId: string, result: MoveResult): SettleEvent => ({ type: '_undoSettled', opId, taskId, result });

const initial: TaskBoardState = { ops: [], undo: null, restoringOpId: null, failure: null, committedRev: 0, failureRev: 0 };

const isPending = (ops: readonly MoveOp[], taskId: string) => ops.some((op) => op.taskId === taskId && op.committedVersion === null);

const opFor = (opId: string, taskId: string, target: MoveTarget, at: number): MoveOp =>
  ({ opId, taskId, statusId: target.statusId, category: target.category, rank: target.rank, at, committedVersion: null });

const withOpCommitted = (ops: readonly MoveOp[], opId: string, version: number) =>
  ops.map((op) => (op.opId === opId ? { ...op, committedVersion: version } : op));

const refused = (ctx: TaskBoardState, opId: string, error: unknown): TaskBoardState =>
  ({ ...ctx, ops: ctx.ops.filter((op) => op.opId !== opId), failure: { error }, failureRev: ctx.failureRev + 1 });

export interface TaskBoardDeps {
  readonly gateway: TaskBoardGateway;
  readonly generateId: () => string;
  readonly now: () => number;
}

export const createTaskBoardStore = (deps: TaskBoardDeps): TaskBoardStore => {
  const store = createStore({
    context: initial,
    on: {
      cardMoved: (ctx, event: Omit<Extract<TaskBoardEvent, { type: 'cardMoved' }>, 'type'>, enq) => {
        if (isPending(ctx.ops, event.taskId)) return;
        const opId = deps.generateId();
        enq.effect(({ send }) => {
          void deps.gateway
            .moveTask({ taskId: event.taskId, statusId: event.to.statusId, position: event.to.position, version: event.version })
            .then((result) => send(moveSettled(opId, result, { taskId: event.taskId, title: event.title, columnName: event.columnName, back: event.from, at: deps.now() })));
        });
        return {
          ...ctx,
          ops: [...ctx.ops.filter((op) => op.taskId !== event.taskId), opFor(opId, event.taskId, event.to, event.at)],
          failure: null,
        };
      },

      undoRequested: (ctx, event: { at: number }, enq) => {
        const undo = ctx.undo;
        const back = undo?.back ?? null;
        if (undo === null || back === null || ctx.restoringOpId !== null || event.at >= undo.at + UNDO_WINDOW_MS || isPending(ctx.ops, undo.taskId)) return;
        const opId = deps.generateId();
        enq.effect(({ send }) => {
          void deps.gateway
            .moveTask({ taskId: undo.taskId, statusId: back.statusId, position: back.position, version: undo.version })
            .then((result) => send(undoSettled(opId, undo.taskId, result)));
        });
        return {
          ...ctx,
          ops: [...ctx.ops.filter((op) => op.taskId !== undo.taskId), opFor(opId, undo.taskId, back, event.at)],
          restoringOpId: opId,
          failure: null,
        };
      },

      undoClosed: (ctx) => ({ ...ctx, undo: null, failure: null }),

      failureDismissed: (ctx) => ({ ...ctx, failure: null }),

      _moveSettled: (ctx, event: Settled & { undo: PendingUndo }) => {
        if (!event.result.ok) return refused(ctx, event.opId, event.result.error);
        return {
          ...ctx,
          ops: withOpCommitted(ctx.ops, event.opId, event.result.version),
          undo: { ...event.undo, version: event.result.version, wipExceeded: event.result.wipExceeded },
          committedRev: ctx.committedRev + 1,
        };
      },

      _undoSettled: (ctx, event: Settled) => {
        const restored = { ...ctx, restoringOpId: ctx.restoringOpId === event.opId ? null : ctx.restoringOpId };
        if (!event.result.ok) return refused(restored, event.opId, event.result.error);
        return {
          ...restored,
          ops: withOpCommitted(ctx.ops, event.opId, event.result.version),
          undo: ctx.undo?.taskId === event.taskId ? null : ctx.undo,
          committedRev: ctx.committedRev + 1,
        };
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
