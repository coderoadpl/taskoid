import { intlLocale, translator, type Locale } from './copy.js';

export type DueSpec = { kind: 'date'; date: string } | { kind: 'instant'; at: string; tz: string };

type DueUrgency = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later';

export interface DueLabel {
  urgency: DueUrgency;
  label: string;
}

const DAY_MS = 86_400_000;

const civilDate = (instant: Date, timeZone?: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);

const dayNumber = (isoDate: string): number => Math.round(Date.parse(`${isoDate}T00:00:00Z`) / DAY_MS);

const formatDay = (locale: Locale, isoDate: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat(intlLocale(locale), { ...options, timeZone: 'UTC' }).format(new Date(`${isoDate}T00:00:00Z`));

const shortDate = (locale: Locale, isoDate: string, today: string): string =>
  isoDate.slice(0, 4) === today.slice(0, 4)
    ? formatDay(locale, isoDate, { day: 'numeric', month: 'short' })
    : formatDay(locale, isoDate, { day: 'numeric', month: 'short', year: 'numeric' });

const timeOf = (locale: Locale, spec: DueSpec): string | null =>
  spec.kind === 'instant'
    ? new Intl.DateTimeFormat(intlLocale(locale), { timeZone: spec.tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(
        new Date(spec.at),
      )
    : null;

export const dateOf = (spec: DueSpec): string => (spec.kind === 'date' ? spec.date : civilDate(new Date(spec.at), spec.tz));

const todayFor = (spec: DueSpec, now: Date): string =>
  spec.kind === 'date' ? civilDate(now) : civilDate(now, spec.tz);

const daysFromToday = (spec: DueSpec, now: Date): number => dayNumber(dateOf(spec)) - dayNumber(todayFor(spec, now));

const hasPassed = (spec: DueSpec, now: Date): boolean =>
  spec.kind === 'instant' && Date.parse(spec.at) < now.getTime();

export const describeDue = (spec: DueSpec, now: Date, locale: Locale = 'en', { alwaysTime = false } = {}): DueLabel => {
  const today = todayFor(spec, now);
  const date = dateOf(spec);
  const offset = daysFromToday(spec, now);
  const time = timeOf(locale, spec);
  const t = translator(locale);
  const withTime = (label: string) => (time === null ? label : `${label} ${time}`);
  const dayLabel = (label: string) => (alwaysTime ? withTime(label) : label);

  if (offset < 0) return { urgency: 'overdue', label: dayLabel(shortDate(locale, date, today)) };
  if (offset === 0) return { urgency: hasPassed(spec, now) ? 'overdue' : 'today', label: withTime(t('dueToday')) };
  if (offset === 1) return { urgency: 'tomorrow', label: withTime(t('dueTomorrow')) };
  if (offset <= 6) return { urgency: 'week', label: dayLabel(formatDay(locale, date, { weekday: 'short', day: 'numeric', month: 'short' })) };
  return { urgency: 'later', label: dayLabel(shortDate(locale, date, today)) };
};

export const describeDeadline = (spec: DueSpec, now: Date, locale: Locale = 'en'): { urgent: boolean; label: string } => ({
  urgent: daysFromToday(spec, now) < 3,
  label: describeDue(spec, now, locale).label,
});

export const localDate = (now: Date): string => civilDate(now);

export const formatCalendarDate = (isoDate: string, now: Date, locale: Locale = 'en'): string =>
  shortDate(locale, isoDate, civilDate(now));
