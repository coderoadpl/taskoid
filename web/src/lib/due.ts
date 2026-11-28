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

const formatDay = (isoDate: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(`${isoDate}T00:00:00Z`));

const shortDate = (isoDate: string, today: string): string =>
  isoDate.slice(0, 4) === today.slice(0, 4)
    ? formatDay(isoDate, { day: 'numeric', month: 'short' })
    : formatDay(isoDate, { day: 'numeric', month: 'short', year: 'numeric' });

const timeOf = (spec: DueSpec): string | null =>
  spec.kind === 'instant'
    ? new Intl.DateTimeFormat('en-GB', { timeZone: spec.tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(
        new Date(spec.at),
      )
    : null;

const dateOf = (spec: DueSpec): string => (spec.kind === 'date' ? spec.date : civilDate(new Date(spec.at), spec.tz));

const todayFor = (spec: DueSpec, now: Date): string =>
  spec.kind === 'date' ? civilDate(now) : civilDate(now, spec.tz);

const daysFromToday = (spec: DueSpec, now: Date): number => dayNumber(dateOf(spec)) - dayNumber(todayFor(spec, now));

const hasPassed = (spec: DueSpec, now: Date): boolean =>
  spec.kind === 'instant' && Date.parse(spec.at) < now.getTime();

export const describeDue = (spec: DueSpec, now: Date): DueLabel => {
  const today = todayFor(spec, now);
  const date = dateOf(spec);
  const offset = daysFromToday(spec, now);
  const time = timeOf(spec);
  const withTime = (label: string) => (time === null ? label : `${label} ${time}`);

  if (offset < 0) return { urgency: 'overdue', label: shortDate(date, today) };
  if (offset === 0) return { urgency: hasPassed(spec, now) ? 'overdue' : 'today', label: withTime('Today') };
  if (offset === 1) return { urgency: 'tomorrow', label: withTime('Tomorrow') };
  if (offset <= 6) return { urgency: 'week', label: formatDay(date, { weekday: 'short', day: 'numeric', month: 'short' }) };
  return { urgency: 'later', label: shortDate(date, today) };
};

export const describeDeadline = (spec: DueSpec, now: Date): { urgent: boolean; label: string } => ({
  urgent: daysFromToday(spec, now) < 3,
  label: describeDue(spec, now).label,
});
