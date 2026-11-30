import type { Locale } from './copy.js';

const SEPARATOR: Readonly<Record<Locale, string>> = { pl: '.', en: '/' };

export const formatDayInput = (isoDate: string, locale: Locale) => {
  const [year = '', month = '', day = ''] = isoDate.split('-');
  return [day, month, year].join(SEPARATOR[locale]);
};

export type DayInput = { kind: 'empty' } | { kind: 'day'; date: string } | { kind: 'invalid' };

const pad = (value: number, width: number) => String(value).padStart(width, '0');

const calendarDay = (year: number, month: number, day: number): DayInput => {
  const probe = new Date(Date.UTC(2000, month - 1, day));
  probe.setUTCFullYear(year);
  const real = year >= 1 && year <= 9999 && probe.getUTCMonth() === month - 1 && probe.getUTCDate() === day;
  return real ? { kind: 'day', date: `${pad(year, 4)}-${pad(month, 2)}-${pad(day, 2)}` } : { kind: 'invalid' };
};

/** Reads a typed day day-first, as both locales write it, or as ISO; a two-digit year is this century. Never month-first. */
export const parseDayInput = (text: string): DayInput => {
  const value = text.trim();
  if (value === '') return { kind: 'empty' };
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(value);
  if (iso !== null) return calendarDay(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const dayFirst = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})$/u.exec(value);
  if (dayFirst === null) return { kind: 'invalid' };
  const year = dayFirst[3] ?? '';
  return calendarDay(year.length === 2 ? 2000 + Number(year) : Number(year), Number(dayFirst[2]), Number(dayFirst[1]));
};
