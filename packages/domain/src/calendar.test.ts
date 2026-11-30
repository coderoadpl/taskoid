import { describe, expect, it } from 'vitest';

import { withDate } from './calendar.js';

describe('withDate', () => {
  it('sets a calendar date when there was none or only a date', () => {
    expect(withDate(null, '2026-12-03')).toEqual({ kind: 'date', date: '2026-12-03' });
    expect(withDate({ kind: 'date', date: '2026-11-28' }, '2026-12-03')).toEqual({ kind: 'date', date: '2026-12-03' });
  });

  it('moves a due instant to the picked day at the same local time in its own zone, across a DST change', () => {
    const due = { kind: 'instant' as const, at: '2026-10-20T07:30:00.000Z', tz: 'Europe/Warsaw' };
    expect(withDate(due, '2026-11-03')).toEqual({ kind: 'instant', at: '2026-11-03T08:30:00.000Z', tz: 'Europe/Warsaw' });
  });

  it('moves a deadline instant in its own zone, not the viewer one', () => {
    const deadline = { kind: 'instant' as const, at: '2026-11-28T22:15:00.000Z', tz: 'America/New_York' };
    expect(withDate(deadline, '2026-12-01')).toEqual({ kind: 'instant', at: '2026-12-01T22:15:00.000Z', tz: 'America/New_York' });
  });
});
