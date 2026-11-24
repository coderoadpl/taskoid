import { appError, type AppError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type { Status } from './status.js';

type Category = Status['category'];
export type TaskAction = 'complete' | 'cancel' | 'reopen' | 'backlog' | 'unstarted' | 'started';
const open = { complete: 'completed', cancel: 'cancelled', reopen: null, backlog: 'backlog', unstarted: 'unstarted', started: 'started' } as const;
const terminal = { complete: null, cancel: null, reopen: 'unstarted', backlog: null, unstarted: null, started: null } as const;
export const TASK_TRANSITIONS = { backlog: open, unstarted: open, started: open, completed: terminal, cancelled: terminal } as const;
export const taskTransition = (category: Category, action: TaskAction, at: string): Result<{ statusCategory: Category; completedAt: string | null; cancelledAt: string | null }, AppError> => {
  const target = TASK_TRANSITIONS[category][action];
  if (target === null) return err(appError('conflict', 'Invalid task transition', { category, action }));
  return ok({ statusCategory: target, completedAt: target === 'completed' ? at : null, cancelledAt: target === 'cancelled' ? at : null });
};
export const isTerminalCategory = (category: Category) => category === 'completed' || category === 'cancelled';
export const taskStatusAction = (from: Category, to: Category): TaskAction =>
  isTerminalCategory(from) && !isTerminalCategory(to) ? 'reopen' : to === 'completed' ? 'complete' : to === 'cancelled' ? 'cancel' : to;
