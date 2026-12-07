export interface PlainDate { year: number; month: number; day: number }
export interface LocalMoment { date: PlainDate; hour: number; minute: number }

const DAY_MS = 86_400_000;
const pad = (value: number, width = 2) => String(value).padStart(width, '0');
// Date.UTC reads years 0-99 as 1900-1999.
const utcMs = (year: number, month: number, day: number, hour = 0, minute = 0, second = 0) => {
  const at = new Date(0);
  at.setUTCFullYear(year, month - 1, day);
  return at.setUTCHours(hour, minute, second, 0);
};
const toEpochDay = (date: PlainDate) => Math.floor(utcMs(date.year, date.month, date.day) / DAY_MS);
const fromEpochDay = (epochDay: number): PlainDate => {
  const at = new Date(epochDay * DAY_MS);
  return { year: at.getUTCFullYear(), month: at.getUTCMonth() + 1, day: at.getUTCDate() };
};

export const formatPlainDate = (date: PlainDate) => `${pad(date.year, 4)}-${pad(date.month)}-${pad(date.day)}`;
export const daysInMonth = (year: number, month: number) => new Date(utcMs(year, month + 1, 0)).getUTCDate();
export const isValidPlainDate = (year: number, month: number, day: number) =>
  Number.isInteger(year) && year >= 1970 && year <= 9999 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
export const addDays = (date: PlainDate, days: number) => fromEpochDay(toEpochDay(date) + days);
export const addMonths = (date: PlainDate, months: number): PlainDate => {
  const total = date.year * 12 + date.month - 1 + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  return { year, month, day: Math.min(date.day, daysInMonth(year, month)) };
};
export const compareDates = (a: PlainDate, b: PlainDate) => toEpochDay(a) - toEpochDay(b);
export const isoWeekday = (date: PlainDate) => ((new Date(toEpochDay(date) * DAY_MS).getUTCDay() + 6) % 7) + 1;

const formatters = new Map<string, Intl.DateTimeFormat>();
const formatterFor = (timezone: string) => {
  const cached = formatters.get(timezone);
  if (cached) return cached;
  const created = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', era: 'short', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  formatters.set(timezone, created);
  return created;
};

export const zonedMoment = (epochMs: number, timezone: string): LocalMoment & { second: number } => {
  const parts = Object.fromEntries(formatterFor(timezone).formatToParts(new Date(epochMs)).map((part) => [part.type, part.value]));
  const year = Number(parts['year'] ?? 1970);
  return { date: { year: parts['era'] === 'BC' ? 1 - year : year, month: Number(parts['month'] ?? 1), day: Number(parts['day'] ?? 1) }, hour: Number(parts['hour'] ?? 0) % 24, minute: Number(parts['minute'] ?? 0), second: Number(parts['second'] ?? 0) };
};

const offsetAt = (epochMs: number, timezone: string) => {
  const local = zonedMoment(epochMs, timezone);
  const wall = utcMs(local.date.year, local.date.month, local.date.day, local.hour, local.minute, local.second);
  return wall - Math.floor(epochMs / 1000) * 1000;
};

// A wall time inside a DST gap does not exist; it resolves with the offset in force before the
// gap, which lands that many minutes later on the clock. A repeated wall time takes its first instant.
export const zonedEpochMs = (moment: LocalMoment, timezone: string): number => {
  const wall = utcMs(moment.date.year, moment.date.month, moment.date.day, moment.hour, moment.minute);
  const offsets = [...new Set([offsetAt(wall - DAY_MS, timezone), offsetAt(wall, timezone), offsetAt(wall + DAY_MS, timezone)])];
  const matches = offsets.map((offset) => wall - offset).filter((candidate) => {
    const local = zonedMoment(candidate, timezone);
    return compareDates(local.date, moment.date) === 0 && local.hour === moment.hour && local.minute === moment.minute;
  });
  return matches.length > 0 ? Math.min(...matches) : wall - offsetAt(wall - DAY_MS, timezone);
};

export const instantIso = (epochMs: number) => new Date(epochMs).toISOString();
export type CalendarSpec = { kind: 'date'; date: string } | { kind: 'instant'; at: string; tz: string };

export const localDateOf = (spec: CalendarSpec) =>
  spec.kind === 'date' ? spec.date : formatPlainDate(zonedMoment(Date.parse(spec.at), spec.tz).date);

export const withDate = (current: CalendarSpec | null, date: string): CalendarSpec => {
  if (current === null || current.kind === 'date') return { kind: 'date', date };
  const { hour, minute } = zonedMoment(Date.parse(current.at), current.tz);
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return { kind: 'instant', at: instantIso(zonedEpochMs({ date: { year, month, day }, hour, minute }, current.tz)), tz: current.tz };
};
