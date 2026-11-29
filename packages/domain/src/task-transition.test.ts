import { expect, it } from 'vitest';
import { statusCategorySchema } from './status.js';
import { taskTransition, TASK_TRANSITIONS, taskStatusAction, isTerminalCategory, isLegalCategoryMove } from './task-transition.js';

it('every category and action is allowed with its documented effect or rejected', () => {
  const at = '2026-11-24T12:00:00.000Z';
  for (const category of statusCategorySchema.options) {
    for (const action of ['complete', 'cancel', 'reopen', 'backlog', 'unstarted', 'started'] as const) {
      const terminal = category === 'completed' || category === 'cancelled';
      const allowed = terminal ? action === 'reopen' : action !== 'reopen';
      const result = taskTransition(category, action, at);
      expect(result.ok).toBe(allowed);
      if (allowed) {
        const target = action === 'complete' ? 'completed' : action === 'cancel' ? 'cancelled' : action === 'reopen' ? 'unstarted' : action;
        expect(result).toEqual({ ok: true, value: { statusCategory: target, completedAt: target === 'completed' ? at : null, cancelledAt: target === 'cancelled' ? at : null } });
        expect(TASK_TRANSITIONS[category][action]).toBe(target);
      } else expect(result).toMatchObject({ ok: false, error: { code: 'conflict' } });
    }
    expect(isTerminalCategory(category)).toBe(['completed', 'cancelled'].includes(category));
    for (const to of statusCategorySchema.options) expect(taskStatusAction(category, to)).toBe(isTerminalCategory(category) && !isTerminalCategory(to) ? 'reopen' : to === 'completed' ? 'complete' : to === 'cancelled' ? 'cancel' : to);
  }
});

it('reopen targets every non-terminal category and rejects terminal targets', () => {
  for (const target of statusCategorySchema.options) {
    const result = taskTransition('completed', 'reopen', '2026-11-24T00:00:00.000Z', target);
    expect(result.ok).toBe(!isTerminalCategory(target));
    if (result.ok) expect(result.value).toEqual({ statusCategory: target, completedAt: null, cancelledAt: null });
  }
});

it('a board move is legal unless it jumps between the two terminal categories', () => {
  for (const from of statusCategorySchema.options) {
    for (const to of statusCategorySchema.options) {
      const crossesTerminals = from !== to && isTerminalCategory(from) && isTerminalCategory(to);
      expect(isLegalCategoryMove(from, to), `${from} -> ${to}`).toBe(!crossesTerminals);
    }
  }
});
