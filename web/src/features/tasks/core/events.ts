import type { Category, Position } from './board.js';

export interface MoveTarget {
  readonly statusId: string;
  readonly category: Category;
  readonly rank: string;
  readonly position: Position;
}

export type TaskBoardEvent =
  | { type: 'cardMoved'; taskId: string; title: string; columnName: string; version: number; from: MoveTarget | null; to: MoveTarget; at: number }
  | { type: 'undoRequested'; at: number }
  | { type: 'undoClosed' }
  | { type: 'failureClosed'; at: number };
