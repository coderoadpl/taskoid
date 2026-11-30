import { isTerminal, type BoardTask } from './board.js';
import type { TaskBoardEvent } from './events.js';
import { createTaskBoardStore, UNDO_WINDOW_MS, type TaskBoardDeps, type TaskBoardState } from './store.js';

export * from './board.js';
export type { MoveTarget, TaskBoardEvent } from './events.js';
export { UNDO_WINDOW_MS, type MoveResult, type TaskBoardGateway, type TaskBoardState } from './store.js';

export interface UndoOffer {
  readonly title: string;
  readonly columnName: string;
  readonly wipExceeded: boolean;
  readonly undoable: boolean;
  readonly canUndo: boolean;
}

export interface TaskBoardSelectors {
  snapshot(): TaskBoardState;
  withMoves<T extends BoardTask>(tasks: readonly T[]): (T & { readonly saving: boolean })[];
  undoOffer(now: number): UndoOffer | null;
}

export interface TaskBoardCore {
  send(event: TaskBoardEvent): void;
  subscribe(listener: () => void): () => void;
  readonly boardSelectors: TaskBoardSelectors;
}

const closedAt = (category: BoardTask['statusCategory'], current: string | null, at: number) =>
  isTerminal(category) ? current ?? new Date(at).toISOString() : null;

export const applyMoves = <T extends BoardTask>(state: TaskBoardState, tasks: readonly T[]): (T & { readonly saving: boolean })[] =>
  tasks.map((task) => {
    const op = state.ops.find((candidate) => candidate.taskId === task.id);
    if (op === undefined || (op.committedVersion !== null && task.version >= op.committedVersion)) return { ...task, saving: false };
    return {
      ...task,
      statusId: op.statusId,
      statusCategory: op.category,
      rank: op.rank,
      version: Math.max(task.version, op.committedVersion ?? task.version),
      completedAt: op.category === 'completed' ? closedAt(op.category, task.completedAt, op.at) : null,
      cancelledAt: op.category === 'cancelled' ? closedAt(op.category, task.cancelledAt, op.at) : null,
      saving: op.committedVersion === null,
    };
  });

export const undoOfferOf = (state: TaskBoardState, now: number): UndoOffer | null => {
  const undo = state.undo;
  if (undo === null || now >= undo.at + UNDO_WINDOW_MS) return null;
  return { title: undo.title, columnName: undo.columnName, wipExceeded: undo.wipExceeded, undoable: undo.back !== null, canUndo: undo.back !== null && state.restoringOpId === null };
};

export const createTaskBoardCore = (deps: TaskBoardDeps): TaskBoardCore => {
  const store = createTaskBoardStore(deps);
  return {
    send: (event) => {
      store.send(event);
    },
    subscribe: (listener) => store.subscribe(listener),
    boardSelectors: {
      snapshot: () => store.getState(),
      withMoves: (tasks) => applyMoves(store.getState(), tasks),
      undoOffer: (now) => undoOfferOf(store.getState(), now),
    },
  };
};
