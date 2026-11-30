import { describe, expect, it } from 'vitest';

import { formatDayInput, parseDayInput } from './day-input.js';

describe('day input', () => {
  it('shows a day in the locale order, day first in both languages', () => {
    expect(formatDayInput('2026-03-07', 'pl')).toBe('07.03.2026');
    expect(formatDayInput('2026-03-07', 'en')).toBe('07/03/2026');
  });

  it('reads day-first and ISO days and never reads month-first', () => {
    expect(parseDayInput('7.3.2026')).toEqual({ kind: 'day', date: '2026-03-07' });
    expect(parseDayInput('07/03/2026')).toEqual({ kind: 'day', date: '2026-03-07' });
    expect(parseDayInput(' 2026-03-07 ')).toEqual({ kind: 'day', date: '2026-03-07' });
    expect(parseDayInput('31-12-26')).toEqual({ kind: 'day', date: '2026-12-31' });
    expect(parseDayInput('12/31/2026')).toEqual({ kind: 'invalid' });
  });

  it('rejects impossible days and keeps an empty field a cleared date', () => {
    expect(parseDayInput('29.02.2026')).toEqual({ kind: 'invalid' });
    expect(parseDayInput('29.02.2028')).toEqual({ kind: 'day', date: '2028-02-29' });
    expect(parseDayInput('01.01.0000')).toEqual({ kind: 'invalid' });
    expect(parseDayInput('tomorrow')).toEqual({ kind: 'invalid' });
    expect(parseDayInput('')).toEqual({ kind: 'empty' });
  });
});
