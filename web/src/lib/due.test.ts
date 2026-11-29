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

  it('keeps the time of an instant on every day when asked, for a preview', () => {
    const at = (iso: string) => ({ kind: 'instant' as const, at: iso, tz: 'Europe/Warsaw' });
    expect(describeDue(at('2026-12-04T13:30:00.000Z'), NOW).label).toBe('Fri 4 Dec');
    expect(describeDue(at('2026-12-04T13:30:00.000Z'), NOW, 'en', { alwaysTime: true }).label).toBe('Fri 4 Dec 14:30');
    expect(describeDue(at('2026-12-20T08:00:00.000Z'), NOW, 'pl', { alwaysTime: true }).label).toBe('20 gru 09:00');
    expect(describeDue(at('2026-11-20T08:00:00.000Z'), NOW, 'en', { alwaysTime: true })).toEqual({ urgency: 'overdue', label: '20 Nov 09:00' });
    expect(describeDue(date('2026-12-04'), NOW, 'en', { alwaysTime: true }).label).toBe('Fri 4 Dec');
  });

  it('marks an instant that already passed today as overdue', () => {
    const at = new Date(2026, 10, 28, 9, 30).toISOString();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;

    expect(describeDue({ kind: 'instant', at, tz }, NOW)).toEqual({ urgency: 'overdue', label: 'Today 09:30' });
  });

  it('counts the days of an instant in its own zone, whatever the browser zone', () => {
    const now = new Date('2026-11-28T23:30:00Z');
    const tokyoTomorrowMorning = { kind: 'instant' as const, at: '2026-11-29T00:00:00Z', tz: 'Asia/Tokyo' };
    const honoluluToday = { kind: 'instant' as const, at: '2026-11-29T08:00:00Z', tz: 'Pacific/Honolulu' };

    expect(describeDue(tokyoTomorrowMorning, now)).toEqual({ urgency: 'today', label: 'Today 09:00' });
    expect(describeDue(honoluluToday, now)).toEqual({ urgency: 'today', label: 'Today 22:00' });
  });
});

describe('describeDeadline', () => {
  it('turns urgent inside three days and stays calm beyond', () => {
    expect(describeDeadline(date('2026-11-30'), NOW)).toEqual({ urgent: true, label: 'Mon 30 Nov' });
    expect(describeDeadline(date('2026-12-01'), NOW)).toEqual({ urgent: false, label: 'Tue 1 Dec' });
  });
});

describe('Polish task dates', () => {
  it('uses Polish relative labels and formats an absolute date in Polish', () => {
    const now = new Date('2026-02-10T12:00:00Z');
    expect(describeDue({ kind: 'date', date: '2026-02-10' }, now, 'pl').label).toBe('Dziś');
    expect(describeDue({ kind: 'date', date: '2026-02-11' }, now, 'pl').label).toBe('Jutro');
    expect(describeDeadline({ kind: 'date', date: '2026-02-20' }, now, 'pl').label).toBe('20 lut');
  });
});
