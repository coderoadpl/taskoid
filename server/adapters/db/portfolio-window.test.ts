import { describe, expect, it } from 'vitest';
import { createPortfolioRepository } from './portfolio-repository.js';
import { windowRanges, type WindowRange } from './portfolio-window.js';

const HOUR_MS = 3_600_000;

const merged = (ranges: readonly WindowRange[]) => ranges.toSorted((a, b) => a.startsAt - b.startsAt).reduce<WindowRange[]>((all, range) => {
  const last = all.at(-1);
  if (last !== undefined && range.startsAt <= last.endsAt) last.endsAt = Math.max(last.endsAt, range.endsAt);
  else all.push({ ...range });
  return all;
}, []);

const span = (from: string, to: string, timezone: string) => merged(windowRanges(from, to, timezone))
  .map(({ startsAt, endsAt }) => [new Date(startsAt).toISOString(), new Date(endsAt).toISOString()]);

const hours = (from: string, to: string, timezone: string) =>
  merged(windowRanges(from, to, timezone)).reduce((total, { startsAt, endsAt }) => total + endsAt - startsAt, 0) / HOUR_MS;

const covers = (ranges: readonly WindowRange[], at: string) => ranges.some(({ startsAt, endsAt }) => Date.parse(at) >= startsAt && Date.parse(at) < endsAt);

describe('windowRanges', () => {
  it('returns one day-long range in UTC', () => {
    expect(windowRanges('2026-03-29', '2026-03-29', 'UTC')).toEqual([
      { startsAt: Date.parse('2026-03-29T00:00:00Z'), endsAt: Date.parse('2026-03-30T00:00:00Z') },
    ]);
  });

  it('shortens the Warsaw spring-forward day to 23 hours', () => {
    expect(span('2026-03-29', '2026-03-29', 'Europe/Warsaw')).toEqual([['2026-03-28T23:00:00.000Z', '2026-03-29T22:00:00.000Z']]);
    expect(hours('2026-03-29', '2026-03-29', 'Europe/Warsaw')).toBe(23);
  });

  it('keeps both occurrences of the repeated Warsaw fall-back hour on the same 25-hour day', () => {
    expect(span('2026-10-25', '2026-10-25', 'Europe/Warsaw')).toEqual([['2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z']]);
    expect(hours('2026-10-25', '2026-10-25', 'Europe/Warsaw')).toBe(25);
    const ranges = windowRanges('2026-10-25', '2026-10-25', 'Europe/Warsaw');
    expect(covers(ranges, '2026-10-25T00:30:00Z')).toBe(true);
    expect(covers(ranges, '2026-10-25T01:30:00Z')).toBe(true);
    expect(covers(windowRanges('2026-10-24', '2026-10-24', 'Europe/Warsaw'), '2026-10-25T00:30:00Z')).toBe(false);
  });

  it('follows both New York transitions', () => {
    expect(span('2026-03-08', '2026-03-08', 'America/New_York')).toEqual([['2026-03-08T05:00:00.000Z', '2026-03-09T04:00:00.000Z']]);
    expect(span('2026-11-01', '2026-11-01', 'America/New_York')).toEqual([['2026-11-01T04:00:00.000Z', '2026-11-02T05:00:00.000Z']]);
  });

  it('applies half-hour and 45-minute offsets', () => {
    expect(span('2026-06-01', '2026-06-01', 'Asia/Kolkata')).toEqual([['2026-05-31T18:30:00.000Z', '2026-06-01T18:30:00.000Z']]);
    expect(span('2026-01-15', '2026-01-15', 'Pacific/Chatham')).toEqual([['2026-01-14T10:15:00.000Z', '2026-01-15T10:15:00.000Z']]);
    expect(span('2026-04-05', '2026-04-05', 'Pacific/Chatham')).toEqual([['2026-04-04T10:15:00.000Z', '2026-04-05T11:15:00.000Z']]);
    expect(span('2026-09-27', '2026-09-27', 'Pacific/Chatham')).toEqual([['2026-09-26T11:15:00.000Z', '2026-09-27T10:15:00.000Z']]);
  });

  it('follows Southern Hemisphere daylight saving in Sydney', () => {
    expect(span('2026-04-05', '2026-04-05', 'Australia/Sydney')).toEqual([['2026-04-04T13:00:00.000Z', '2026-04-05T14:00:00.000Z']]);
    expect(span('2026-10-04', '2026-10-04', 'Australia/Sydney')).toEqual([['2026-10-03T14:00:00.000Z', '2026-10-04T13:00:00.000Z']]);
  });

  it('puts a repeated Havana midnight on the later date only', () => {
    const previous = windowRanges('2025-11-01', '2025-11-01', 'America/Havana');
    const repeated = windowRanges('2025-11-02', '2025-11-02', 'America/Havana');
    expect(covers(previous, '2025-11-02T03:45:00Z')).toBe(true);
    expect(covers(previous, '2025-11-02T04:15:00Z')).toBe(false);
    expect(covers(repeated, '2025-11-02T04:15:00Z')).toBe(true);
    expect(covers(repeated, '2025-11-02T05:15:00Z')).toBe(true);
  });

  it('finds a transition to the exact second', () => {
    expect(span('1972-01-07', '1972-01-07', 'Africa/Monrovia')).toEqual([['1972-01-07T00:44:30.000Z', '1972-01-08T00:00:00.000Z']]);
  });

  it('handles the first representable date', () => {
    expect(hours('0001-01-01', '0001-01-01', 'Europe/Warsaw')).toBe(24);
  });

  it('rejects a zone the runtime does not know', () => {
    expect(() => windowRanges('2026-01-01', '2026-01-01', 'Mars/Olympus')).toThrow(RangeError);
  });

  it('covers a 3,660-day Warsaw window contiguously in well under 50 ms', () => {
    const samples = Array.from({ length: 3 }, () => {
      const started = performance.now();
      windowRanges('2026-01-01', '2036-01-08', 'Europe/Warsaw');
      return performance.now() - started;
    });
    expect(Math.min(...samples)).toBeLessThan(50);
    expect(span('2026-01-01', '2036-01-08', 'Europe/Warsaw')).toEqual([['2025-12-31T23:00:00.000Z', '2036-01-08T23:00:00.000Z']]);
    expect(hours('2026-01-01', '2036-01-08', 'Europe/Warsaw')).toBe(3660 * 24);
  });
});

describe('createPortfolioRepository timezone guard', () => {
  const query = { from: '2026-12-01', to: '2026-12-07' };
  const options = {
    projectIds: null, at: '2026-12-07T10:00:00Z', withTicks: true, includeSensitive: true, withTasks: true, withEpics: true,
  };
  const emptyRow = (timezone: string) => ({
    timezone, today: '2026-12-07', projects: [], epics: [], tasks: [], activity: [], ticks: [],
  });

  it('retries once when the tenant timezone changes between the window preflight and the read', async () => {
    const responses = [
      { rows: [{ timezone: 'UTC' }] },
      { rows: [emptyRow('America/New_York')] },
      { rows: [emptyRow('America/New_York')] },
    ];
    let calls = 0;
    const repo = createPortfolioRepository({
      execute: async () => responses[calls++] ?? { rows: [] },
    });
    const result = await repo.read('t-1', query, options);
    expect(result.timezone).toBe('America/New_York');
    expect(calls).toBe(3);
  });

  it('fails closed when the workspace timezone changes on every retry attempt', async () => {
    const zones = ['UTC', 'Europe/Warsaw', 'America/New_York', 'Asia/Tokyo'];
    let calls = 0;
    const repo = createPortfolioRepository({
      execute: async () => {
        const timezone = zones[calls++] ?? 'UTC';
        return { rows: [calls === 1 ? { timezone } : emptyRow(timezone)] };
      },
    });
    await expect(repo.read('t-1', query, options)).rejects.toThrow('Workspace timezone changed repeatedly during portfolio read');
    expect(calls).toBe(4);
  });
});
