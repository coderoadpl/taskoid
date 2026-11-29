import { addDays, addMonths, compareDates, isValidPlainDate, isoWeekday, type PlainDate } from './calendar.js';

export interface Word { core: string; fold: string; start: number; end: number; run: number; structural: boolean }
export interface DateContext { today: PlainDate; minutesNow: number; weekStart: number }
export interface TimeOfDay { hour: number; minute: number }
export interface DateMatch { next: number; date: PlainDate; time: TimeOfDay | null }
interface DayMatch { next: number; date: PlainDate }
interface TimeMatch { next: number; time: TimeOfDay }
type Lead = 'field' | 'preposition' | 'none';

export const foldText = (value: string) => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ł/gu, 'l');

export const wordAt = (words: readonly Word[], index: number, run: number): Word | undefined => {
  const word = words[index];
  return word && word.run === run && !word.structural ? word : undefined;
};

const table = (entries: Record<number, readonly string[]>) => new Map(Object.entries(entries).flatMap(([value, forms]) => forms.map((form) => [form, Number(value)] as const)));
const PL_WEEKDAYS = table({ 1: ['poniedzialek', 'poniedzialku'], 2: ['wtorek', 'wtorku'], 3: ['sroda', 'srode', 'srody'], 4: ['czwartek', 'czwartku'], 5: ['piatek', 'piatku'], 6: ['sobota', 'sobote', 'soboty'], 7: ['niedziela', 'niedziele', 'niedzieli'] });
const EN_WEEKDAYS = table({ 1: ['monday'], 2: ['tuesday'], 3: ['wednesday'], 4: ['thursday'], 5: ['friday'], 6: ['saturday'], 7: ['sunday'] });
const WEEKDAY_ABBREVIATIONS = table({ 1: ['pon', 'pn', 'mon'], 2: ['wt', 'tue', 'tues'], 3: ['sr', 'wed'], 4: ['czw', 'thu', 'thur', 'thurs'], 5: ['pt', 'fri'], 6: ['sob', 'sat'], 7: ['ndz', 'nd', 'niedz', 'sun'] });
const PL_MONTHS = table({ 1: ['stycznia'], 2: ['lutego'], 3: ['marca'], 4: ['kwietnia'], 5: ['maja'], 6: ['czerwca'], 7: ['lipca'], 8: ['sierpnia'], 9: ['wrzesnia'], 10: ['pazdziernika'], 11: ['listopada'], 12: ['grudnia'] });
const EN_MONTHS = table({ 1: ['january', 'jan'], 2: ['february', 'feb'], 3: ['march', 'mar'], 4: ['april', 'apr'], 5: ['may'], 6: ['june', 'jun'], 7: ['july', 'jul'], 8: ['august', 'aug'], 9: ['september', 'sep', 'sept'], 10: ['october', 'oct'], 11: ['november', 'nov'], 12: ['december', 'dec'] });
const NUMBER_WORDS = table({ 1: ['jeden', 'jedna', 'jedno', 'one'], 2: ['dwa', 'dwie', 'two'], 3: ['trzy', 'three'], 4: ['cztery', 'four'], 5: ['piec', 'five'], 6: ['szesc', 'six'], 7: ['siedem', 'seven'], 8: ['osiem', 'eight'], 9: ['dziewiec', 'nine'], 10: ['dziesiec', 'ten'] });
export type CalendarUnit = 'day' | 'week' | 'month' | 'year';
const UNITS: ReadonlyMap<string, CalendarUnit> = new Map([
  ...['dzien', 'dni', 'dnia', 'day', 'days'].map((form) => [form, 'day'] as const),
  ...['tydzien', 'tygodnie', 'tygodni', 'tygodnia', 'week', 'weeks'].map((form) => [form, 'week'] as const),
  ...['miesiac', 'miesiace', 'miesiecy', 'miesiaca', 'month', 'months'].map((form) => [form, 'month'] as const),
  ...['rok', 'lata', 'lat', 'roku', 'year', 'years'].map((form) => [form, 'year'] as const),
]);
const NEAREST = new Set(['this', 'najblizszy', 'najblizsza', 'najblizsze', 'najblizszego']);
const FOLLOWING = new Set(['next', 'przyszly', 'przyszla', 'przyszle', 'przyszlym', 'nastepny', 'nastepna', 'nastepne', 'nastepnym']);
const PREPOSITIONS = new Set(['w', 'we', 'na', 'on']);

export const weekdayOf = (fold: string, allowAbbreviation: boolean) =>
  PL_WEEKDAYS.get(fold) ?? EN_WEEKDAYS.get(fold) ?? (allowAbbreviation ? WEEKDAY_ABBREVIATIONS.get(fold) : undefined);
export const unitOf = (fold: string | undefined) => fold === undefined ? undefined : UNITS.get(fold);
export const countOf = (fold: string | undefined) => {
  if (fold === undefined) return undefined;
  if (/^[1-9][0-9]{0,3}$/u.test(fold)) return Number(fold);
  return NUMBER_WORDS.get(fold);
};
export const shiftDate = (date: PlainDate, unit: CalendarUnit, count: number) =>
  unit === 'day' ? addDays(date, count) : unit === 'week' ? addDays(date, 7 * count) : addMonths(date, unit === 'month' ? count : 12 * count);

const nearestWeekday = (today: PlainDate, weekday: number) => addDays(today, ((weekday - isoWeekday(today) + 7) % 7) || 7);
const nextWeekStart = (ctx: DateContext) => addDays(ctx.today, 7 - ((isoWeekday(ctx.today) - ctx.weekStart + 7) % 7));
const weekdayNextWeek = (ctx: DateContext, weekday: number) => addDays(nextWeekStart(ctx), (weekday - ctx.weekStart + 7) % 7);
const upcoming = (ctx: DateContext, month: number, day: number): PlainDate | null => {
  for (const year of [ctx.today.year, ctx.today.year + 1]) {
    if (!isValidPlainDate(year, month, day)) continue;
    const date = { year, month, day };
    if (compareDates(date, ctx.today) >= 0) return date;
  }
  return null;
};
const explicitOrUpcoming = (ctx: DateContext, month: number, day: number, year: number | undefined) =>
  year === undefined ? upcoming(ctx, month, day) : isValidPlainDate(year, month, day) ? { year, month, day } : null;
const yearOf = (word: Word | undefined) => word && /^[0-9]{4}$/u.test(word.fold) ? Number(word.fold) : undefined;
const dayOfMonth = (word: Word | undefined) => {
  const match = word ? /^([0-9]{1,2})(?:st|nd|rd|th)?$/u.exec(word.fold) : null;
  return match ? Number(match[1]) : undefined;
};

const MEASURES = new Set(['kg', 'dag', 'g', 'mg', 't', 'l', 'ml', 'dl', 'cl', 'm', 'cm', 'mm', 'km', 'm2', 'm3', 'szt', 'zl', 'pln', 'eur', 'usd', 'gr',
  '%', 'h', 'hr', 'hrs', 'godz', 'min', 'mins', 's', 'sec', 'sek', 'kb', 'mb', 'gb', 'tb', 'kw', 'kwh', 'oz', 'lb', 'lbs', 'ft', 'mi', 'pcs', 'kcal', 'bar', 'psi', 'nm',
  'litr', 'litra', 'litry', 'litrow', 'liter', 'liters', 'litre', 'litres', 'gram', 'grama', 'gramy', 'gramow', 'grams', 'kilo',
  'metr', 'metra', 'metry', 'metrow', 'meter', 'meters', 'metre', 'metres', 'tona', 'tony', 'ton', 'tons', 'cal', 'cale', 'cali', 'inch', 'inches', 'foot', 'feet',
  'mila', 'mile', 'mil', 'miles', 'cent', 'centy', 'centow', 'cents', 'euro', 'proc', 'percent', 'zloty', 'zlote', 'zlotych', 'zlotego', 'zlotowki', 'zlotowek',
  'hour', 'hours', 'minute', 'minutes', 'second', 'seconds', 'day', 'days', 'dzien', 'dni', 'dnia', 'week', 'weeks', 'month', 'months', 'year', 'years', 'rok', 'roku', 'lat', 'lata',
  'cup', 'cups', 'can', 'cans', 'pack', 'packs', 'piece', 'pieces', 'bottle', 'bottles', 'serving', 'servings', 'spoon', 'spoons', 'tablespoons', 'teaspoons']);
const METRIC_PREFIXED = /^(?:mill?i|cent[iy]|dec[iy]|kilo|dek[ae]|deca|hekto|hecto)(?:litr|liter|litre|metr|meter|metre|gram)/u;
const MEASURE_STEMS = ['godzin', 'minut', 'sekund', 'tygodni', 'miesiac', 'miesiec',
  'szklan', 'lyzk', 'tablet', 'kapsul', 'porcj', 'opakow', 'butel', 'puszk', 'sztuk', 'procent', 'dolar', 'dollar', 'grosz', 'funt', 'pound', 'ounce', 'uncj'];
const isMeasure = (fold: string) => MEASURES.has(fold) || METRIC_PREFIXED.test(fold) || MEASURE_STEMS.some((stem) => fold.startsWith(stem));

const numericDate = (words: readonly Word[], index: number, run: number, ctx: DateContext, lead: Lead): PlainDate | null => {
  const word = wordAt(words, index, run);
  if (!word) return null;
  const iso = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/u.exec(word.fold);
  if (iso) return explicitOrUpcoming(ctx, Number(iso[2]), Number(iso[3]), Number(iso[1]));
  const dotted = /^([0-9]{1,2})\.([0-9]{1,2})(?:\.([0-9]{4}))?$/u.exec(word.fold);
  if (!dotted) return null;
  const year = dotted[3] === undefined ? undefined : Number(dotted[3]);
  if (year === undefined) {
    if (lead !== 'field' && isMeasure(wordAt(words, index + 1, run)?.fold ?? '')) return null;
    if (lead === 'none' && (dotted[2] ?? '').length < 2 && matchTime(words, index + 1, run) === null) return null;
  }
  return explicitOrUpcoming(ctx, Number(dotted[2]), Number(dotted[1]), year);
};

const monthNameDate = (words: readonly Word[], index: number, run: number, ctx: DateContext): DayMatch | null => {
  const first = wordAt(words, index, run);
  const second = wordAt(words, index + 1, run);
  if (!first || !second) return null;
  const leadingDay = dayOfMonth(first);
  const viaOf = second.fold === 'of' ? index + 2 : index + 1;
  const monthAfterDay = leadingDay === undefined ? undefined : PL_MONTHS.get(wordAt(words, viaOf, run)?.fold ?? '') ?? EN_MONTHS.get(wordAt(words, viaOf, run)?.fold ?? '');
  if (leadingDay !== undefined && monthAfterDay !== undefined) {
    const year = yearOf(wordAt(words, viaOf + 1, run));
    const date = explicitOrUpcoming(ctx, monthAfterDay, leadingDay, year);
    return date ? { next: viaOf + (year === undefined ? 1 : 2), date } : null;
  }
  const leadingMonth = EN_MONTHS.get(first.fold);
  const trailingDay = dayOfMonth(second);
  if (leadingMonth === undefined || trailingDay === undefined) return null;
  const year = yearOf(wordAt(words, index + 2, run));
  const date = explicitOrUpcoming(ctx, leadingMonth, trailingDay, year);
  return date ? { next: index + (year === undefined ? 2 : 3), date } : null;
};

const relativeDate = (words: readonly Word[], index: number, run: number, ctx: DateContext): DayMatch | null => {
  const lead = wordAt(words, index, run)?.fold;
  if (lead !== 'za' && lead !== 'in') return null;
  const amount = wordAt(words, index + 1, run)?.fold;
  const bareUnit = lead === 'za' ? unitOf(amount) : undefined;
  if (bareUnit !== undefined && amount !== undefined && ['dzien', 'tydzien', 'miesiac', 'rok'].includes(amount)) return { next: index + 2, date: shiftDate(ctx.today, bareUnit, 1) };
  const count = lead === 'in' && (amount === 'a' || amount === 'an') ? 1 : countOf(amount);
  const unit = unitOf(wordAt(words, index + 2, run)?.fold);
  return count !== undefined && unit !== undefined ? { next: index + 3, date: shiftDate(ctx.today, unit, count) } : null;
};

const matchDay = (words: readonly Word[], index: number, run: number, ctx: DateContext, lead: Lead): DayMatch | null => {
  const word = wordAt(words, index, run);
  if (!word) return null;
  const fold = word.fold;
  if (['dzis', 'dzisiaj', 'today'].includes(fold)) return { next: index + 1, date: ctx.today };
  if (['jutro', 'tomorrow', 'tmrw'].includes(fold)) return { next: index + 1, date: addDays(ctx.today, 1) };
  if (fold === 'pojutrze') return { next: index + 1, date: addDays(ctx.today, 2) };
  if (fold === 'day' && wordAt(words, index + 1, run)?.fold === 'after' && wordAt(words, index + 2, run)?.fold === 'tomorrow') return { next: index + 3, date: addDays(ctx.today, 2) };
  const relative = relativeDate(words, index, run, ctx);
  if (relative) return relative;
  const following = wordAt(words, index + 1, run)?.fold;
  if (FOLLOWING.has(fold) && following !== undefined) {
    if (['week', 'tygodniu'].includes(following)) return { next: index + 2, date: nextWeekStart(ctx) };
    if (['month', 'miesiacu'].includes(following)) return { next: index + 2, date: addMonths({ ...ctx.today, day: 1 }, 1) };
    const weekday = weekdayOf(following, true);
    if (weekday !== undefined) return { next: index + 2, date: weekdayNextWeek(ctx, weekday) };
  }
  if (NEAREST.has(fold) && following !== undefined) {
    const weekday = weekdayOf(following, true);
    if (weekday !== undefined) return { next: index + 2, date: nearestWeekday(ctx.today, weekday) };
  }
  const weekday = weekdayOf(fold, lead !== 'none');
  if (weekday !== undefined) return { next: index + 1, date: nearestWeekday(ctx.today, weekday) };
  const numeric = numericDate(words, index, run, ctx, lead);
  if (numeric) return { next: index + 1, date: numeric };
  return monthNameDate(words, index, run, ctx);
};

const clock = (hour: number, minute: number): TimeOfDay | null => hour <= 23 && minute <= 59 ? { hour, minute } : null;
const meridiem = (hour: number, minute: number, suffix: string): TimeOfDay | null =>
  hour < 1 || hour > 12 ? null : clock((hour % 12) + (suffix === 'pm' ? 12 : 0), minute);
const twelveHour = (words: readonly Word[], index: number, run: number): TimeMatch | null => {
  const word = wordAt(words, index, run);
  const joined = word ? /^([0-9]{1,2})(?::([0-9]{2}))?(am|pm)$/u.exec(word.fold) : null;
  if (joined) {
    const time = meridiem(Number(joined[1]), Number(joined[2] ?? 0), joined[3] ?? '');
    return time ? { next: index + 1, time } : null;
  }
  const split = word ? /^([0-9]{1,2})(?::([0-9]{2}))?$/u.exec(word.fold) : null;
  const suffix = wordAt(words, index + 1, run)?.fold;
  if (!split || (suffix !== 'am' && suffix !== 'pm')) return null;
  const time = meridiem(Number(split[1]), Number(split[2] ?? 0), suffix);
  return time ? { next: index + 2, time } : null;
};
const twentyFourHour = (word: Word | undefined, separators: RegExp): TimeOfDay | null => {
  const match = word ? separators.exec(word.fold) : null;
  return match ? clock(Number(match[1]), Number(match[2] ?? 0)) : null;
};
const NAMED_TIMES: ReadonlyMap<string, TimeOfDay> = new Map([['noon', { hour: 12, minute: 0 }], ['midnight', { hour: 0, minute: 0 }]]);

export const matchTime = (words: readonly Word[], index: number, run: number, afterDay = false): TimeMatch | null => {
  const word = wordAt(words, index, run);
  if (!word) return null;
  const named = afterDay ? NAMED_TIMES.get(word.fold) : undefined;
  if (named) return { next: index + 1, time: named };
  if (word.fold === 'o' || word.fold === 'at') {
    const skip = word.fold === 'o' && ['godz', 'godzinie'].includes(wordAt(words, index + 1, run)?.fold ?? '') ? 2 : 1;
    const target = wordAt(words, index + skip, run);
    const namedTarget = word.fold === 'at' && target ? NAMED_TIMES.get(target.fold) : undefined;
    if (namedTarget) return { next: index + 2, time: namedTarget };
    const atMeridian = word.fold === 'at' ? twelveHour(words, index + 1, run) : null;
    if (atMeridian) return atMeridian;
    const time = twentyFourHour(target, word.fold === 'o' ? /^([0-9]{1,2})(?:[:.]([0-9]{2}))?$/u : /^([0-9]{1,2})(?::([0-9]{2}))?$/u);
    return time ? { next: index + skip + 1, time } : null;
  }
  const meridian = twelveHour(words, index, run);
  if (meridian) return meridian;
  const bare = twentyFourHour(word, /^([0-9]{1,2}):([0-9]{2})$/u);
  return bare ? { next: index + 1, time: bare } : null;
};

const matchDayWithPreposition = (words: readonly Word[], index: number, run: number, ctx: DateContext, prefixed: boolean): DayMatch | null => {
  const first = wordAt(words, index, run);
  if (first && PREPOSITIONS.has(first.fold)) {
    const inner = matchDay(words, index + 1, run, ctx, prefixed ? 'field' : 'preposition');
    if (inner) return inner;
  }
  return matchDay(words, index, run, ctx, prefixed ? 'field' : 'none');
};

export const isPreposition = (fold: string | undefined) => fold !== undefined && PREPOSITIONS.has(fold);
export const matchDayPhrase = (words: readonly Word[], index: number, ctx: DateContext) => matchDayWithPreposition(words, index, words[index]?.run ?? -1, ctx, false);

export const matchDatePhrase = (words: readonly Word[], index: number, ctx: DateContext, prefixed = false): DateMatch | null => {
  const run = words[index]?.run ?? -1;
  const day = matchDayWithPreposition(words, index, run, ctx, prefixed);
  if (day) {
    const time = matchTime(words, day.next, run, true);
    return time ? { next: time.next, date: day.date, time: time.time } : { next: day.next, date: day.date, time: null };
  }
  const time = matchTime(words, index, run);
  if (!time) return null;
  const after = matchDayWithPreposition(words, time.next, run, ctx, false);
  if (after) return { next: after.next, date: after.date, time: time.time };
  const passed = time.time.hour * 60 + time.time.minute <= ctx.minutesNow;
  return { next: time.next, date: passed ? addDays(ctx.today, 1) : ctx.today, time: time.time };
};
