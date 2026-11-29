import { describe, expect, it } from 'vitest';

import { formatCalendarDate, localDate } from './due.js';
import { groupEpics, isOpenEpic, openEpicCount, targetTone } from './epic.js';

describe('epic helpers', () => {
  it('colors a target red once passed and amber within a week, only while the epic is open', () => {
    expect(targetTone('2026-11-28', 'active', '2026-11-29')).toBe('overdue');
    expect(targetTone('2026-11-29', 'planned', '2026-11-29')).toBe('soon');
    expect(targetTone('2026-12-06', 'active', '2026-11-29')).toBe('soon');
    expect(targetTone('2026-12-07', 'active', '2026-11-29')).toBe('normal');
    expect(targetTone('2026-11-01', 'completed', '2026-11-29')).toBe('normal');
    expect(targetTone('2026-11-01', 'cancelled', '2026-11-29')).toBe('normal');
  });

  it('groups epics active, planned, completed, cancelled and drops empty groups', () => {
    const epics = [{ id: 'a', state: 'completed' as const }, { id: 'b', state: 'active' as const }, { id: 'c', state: 'active' as const }];
    expect(groupEpics(epics)).toEqual([
      { state: 'active', epics: [epics[1], epics[2]] },
      { state: 'completed', epics: [epics[0]] },
    ]);
  });

  it('counts planned and active epics as open', () => {
    expect(isOpenEpic('planned')).toBe(true);
    expect(isOpenEpic('completed')).toBe(false);
    expect(openEpicCount([{ state: 'planned' }, { state: 'active' }, { state: 'cancelled' }, { state: 'completed' }])).toBe(2);
  });

  it('formats a calendar date against the local day', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    expect(localDate(now)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(formatCalendarDate('2026-12-12', now, 'en')).toBe('12 Dec');
    expect(formatCalendarDate('2027-01-03', now, 'pl')).toBe('3 sty 2027');
  });
});
