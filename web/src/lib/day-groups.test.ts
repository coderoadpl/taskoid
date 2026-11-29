import { describe, expect, it } from 'vitest';

import { dayHeading, groupAgenda, groupToday, mergeById, shiftDay } from './day-groups.js';
import type { DueSpec } from './due.js';

const day = (date: string): DueSpec => ({ kind: 'date', date });
const at = (iso: string, tz = 'Europe/Warsaw'): DueSpec => ({ kind: 'instant', at: iso, tz });
const task = (id: string, due: DueSpec | null, deadline: DueSpec | null = null) => ({ id, due, deadline });
const ids = (tasks: readonly { id: string }[]) => tasks.map(({ id }) => id);

describe('shiftDay', () => {
  it('crosses month and year ends on the calendar, not by clock hours', () => {
    expect(shiftDay('2026-11-29', 6)).toBe('2026-12-05');
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2027-03-01', -1)).toBe('2027-02-28');
  });
});

describe('groupToday (PRD §7.2)', () => {
  const today = '2026-11-29';

  it('splits overdue from today, keeps a deadline-today task and drops later dues', () => {
    const groups = groupToday([
      task('later', day('2026-11-30')),
      task('overdue', day('2026-11-20')),
      task('today', day('2026-11-29')),
      task('deadline', null, day('2026-11-29')),
      task('later-with-deadline-today', day('2026-12-02'), day('2026-11-29')),
      task('overdue-with-deadline-today', day('2026-11-28'), day('2026-11-29')),
    ], today);
    expect(ids(groups.overdue)).toEqual(['overdue', 'overdue-with-deadline-today']);
    expect(ids(groups.today)).toEqual(['today', 'deadline', 'later-with-deadline-today']);
  });

  it('reads an instant on the day of its own zone and orders timed tasks first, by time', () => {
    const groups = groupToday([
      task('untimed', day('2026-11-29')),
      task('evening', at('2026-11-29T17:00:00.000Z')),
      task('warsaw-early', at('2026-11-28T23:30:00.000Z')),
      task('new-york-yesterday', at('2026-11-29T03:00:00.000Z', 'America/New_York')),
    ], today);
    expect(ids(groups.today)).toEqual(['warsaw-early', 'evening', 'untimed']);
    expect(ids(groups.overdue)).toEqual(['new-york-yesterday']);
  });
});

describe('groupAgenda', () => {
  it('lists every one of the seven days, empty ones too, with their tasks', () => {
    const days = groupAgenda([task('b', day('2026-12-01')), task('a', at('2026-11-30T09:00:00.000Z')), task('outside', day('2026-12-06'))], '2026-11-29');
    expect(days.map(({ day: date }) => date)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    expect(days.map(({ tasks }) => ids(tasks))).toEqual([[], ['a'], ['b'], [], [], [], []]);
  });
});

describe('mergeById', () => {
  it('keeps the first copy of a task both lists return', () => {
    expect(mergeById([{ id: '1', n: 1 }, { id: '2', n: 1 }], [{ id: '2', n: 2 }, { id: '3', n: 2 }])).toEqual([{ id: '1', n: 1 }, { id: '2', n: 1 }, { id: '3', n: 2 }]);
  });
});

describe('dayHeading', () => {
  it('names today and tomorrow and dates the rest in the UI language', () => {
    expect(dayHeading('2026-11-29', '2026-11-29', 'en')).toBe('Today · Sun 29 Nov');
    expect(dayHeading('2026-11-30', '2026-11-29', 'en')).toBe('Tomorrow · Mon 30 Nov');
    expect(dayHeading('2026-12-01', '2026-11-29', 'en')).toBe('Tue 1 Dec');
    expect(dayHeading('2026-11-30', '2026-11-29', 'pl')).toBe('Jutro · pon., 30 lis');
  });
});
