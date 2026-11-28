import { describe, expect, it } from 'vitest';

import { describeDeadline, describeDue } from './due.js';

const NOW = new Date(2026, 10, 28, 12, 0);
const date = (iso: string) => ({ kind: 'date' as const, date: iso });

describe('describeDue', () => {
  it('names today, tomorrow and the next six days in words', () => {
    expect(describeDue(date('2026-11-28'), NOW)).toEqual({ urgency: 'today', label: 'Today' });
    expect(describeDue(date('2026-11-29'), NOW)).toEqual({ urgency: 'tomorrow', label: 'Tomorrow' });
    expect(describeDue(date('2026-12-02'), NOW)).toEqual({ urgency: 'week', label: 'Wed 2 Dec' });
  });

  it('shows a short date for overdue and later days, with the year only when it differs', () => {
    expect(describeDue(date('2026-11-26'), NOW)).toEqual({ urgency: 'overdue', label: '26 Nov' });
    expect(describeDue(date('2026-12-20'), NOW)).toEqual({ urgency: 'later', label: '20 Dec' });
    expect(describeDue(date('2027-01-12'), NOW)).toEqual({ urgency: 'later', label: '12 Jan 2027' });
    expect(describeDue(date('2025-11-26'), NOW)).toEqual({ urgency: 'overdue', label: '26 Nov 2025' });
  });

  it('adds the wall-clock time of an instant in its own time zone', () => {
    const at = new Date(2026, 10, 28, 18, 0).toISOString();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

    expect(describeDue({ kind: 'instant', at, tz }, NOW)).toEqual({ urgency: 'today', label: 'Today 18:00' });
  });
});

describe('describeDeadline', () => {
  it('turns urgent inside three days and stays calm beyond', () => {
    expect(describeDeadline(date('2026-11-30'), NOW)).toEqual({ urgent: true, label: 'Mon 30 Nov' });
    expect(describeDeadline(date('2026-12-01'), NOW)).toEqual({ urgent: false, label: 'Tue 1 Dec' });
  });
});
