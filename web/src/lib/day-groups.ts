import { intlLocale, translator, type Locale } from './copy.js';
import { dateOf, type DueSpec } from './due.js';

interface Dated {
  due: DueSpec | null;
  deadline: DueSpec | null;
}

const DAY_MS = 86_400_000;

export const shiftDay = (isoDate: string, days: number): string =>
  new Date(Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

const startsAt = (spec: DueSpec | null): number =>
  spec?.kind === 'instant' ? Date.parse(spec.at) : Number.POSITIVE_INFINITY;

const byTime = <T extends Dated>(tasks: readonly T[]): T[] =>
  tasks.map((task, index) => ({ task, index }))
    .sort((a, b) => startsAt(a.task.due) - startsAt(b.task.due) || a.index - b.index)
    .map(({ task }) => task);

export interface TodayGroups<T> {
  overdue: T[];
  today: T[];
}

/** PRD §7.2: due today, overdue, or deadline today; an overdue task stays overdue, never moved onto today. */
export const groupToday = <T extends Dated>(tasks: readonly T[], today: string): TodayGroups<T> => {
  const overdue: T[] = [];
  const due: T[] = [];
  for (const task of tasks) {
    const dueDay = task.due === null ? null : dateOf(task.due);
    if (dueDay !== null && dueDay < today) overdue.push(task);
    else if (dueDay === today || (task.deadline !== null && dateOf(task.deadline) === today)) due.push(task);
  }
  return { overdue: byTime(overdue), today: byTime(due) };
};

export interface AgendaDay<T> {
  day: string;
  tasks: T[];
}

export const groupAgenda = <T extends Dated>(tasks: readonly T[], today: string, days = 7): AgendaDay<T>[] =>
  Array.from({ length: days }, (_, offset) => {
    const day = shiftDay(today, offset);
    return { day, tasks: byTime(tasks.filter((task) => task.due !== null && dateOf(task.due) === day)) };
  });

/** A unique id per task across lists that may overlap (Today reads due and deadline separately). */
export const mergeById = <T extends { id: string }>(...lists: readonly (readonly T[])[]): T[] => {
  const seen = new Map<string, T>();
  for (const list of lists) for (const task of list) if (!seen.has(task.id)) seen.set(task.id, task);
  return [...seen.values()];
};

export const dayHeading = (isoDate: string, today: string, locale: Locale): string => {
  const t = translator(locale);
  const label = new Intl.DateTimeFormat(intlLocale(locale), { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${isoDate}T00:00:00Z`));
  if (isoDate === today) return `${t('dueToday')} · ${label}`;
  if (isoDate === shiftDay(today, 1)) return `${t('dueTomorrow')} · ${label}`;
  return label;
};
