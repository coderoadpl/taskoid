import { countOf, isPreposition, matchDatePhrase, matchDayPhrase, matchTime, unitOf, weekdayOf, wordAt, type CalendarUnit, type DateContext, type Word } from './quick-add-dates.js';

export interface RecurrenceRule { freq: CalendarUnit; interval: number; byWeekday: number[]; time: string | null; basis: 'schedule' | 'completion' }
export interface RecurrenceMatch { next: number; rule: RecurrenceRule | null }

const ORDINALS: ReadonlyMap<string, number> = new Map([
  ...['drugi', 'druga', 'drugie', 'drugiego', 'other', 'second'].map((form) => [form, 2] as const),
  ...['trzeci', 'trzecia', 'trzecie', 'trzeciego', 'third'].map((form) => [form, 3] as const),
  ...['czwarty', 'czwarta', 'czwarte', 'czwartego', 'fourth'].map((form) => [form, 4] as const),
]);
const EACH = new Set(['kazdy', 'kazda', 'kazde', 'kazdego']);
const WORKDAYS = new Set(['weekday', 'workday']);
const RULE_WORDS = new Set(['weekdays', 'workdays', 'weekend', 'morning', 'evening', 'night', 'first', 'last', 'quarter',
  'pierwszy', 'pierwsza', 'pierwszego', 'ostatni', 'ostatnia', 'ostatniego', 'kwartal', 'rano', 'wieczor', 'roboczy', 'weekendu', 'pol']);
const CONTINUATIONS = new Set(['of', 'the', 'miesiaca', 'until', 'do', 'od', 'from', 'starting', 'except', 'oprocz', 'and', 'i', 'oraz', 'lub', 'or',
  'po', 'after', 'before', 'przed', 'w', 'we', 'on', 'at', 'o', 'ending', 'przez', 'roboczy', 'robocze']);
const AND = new Set(['and', 'i', 'oraz']);

const intervalOf = (fold: string | undefined) => fold === undefined ? undefined : countOf(fold) ?? ORDINALS.get(fold);
const isFollower = (fold: string | undefined) => fold !== undefined
  && (WORKDAYS.has(fold) || fold === 'fortnight' || intervalOf(fold) !== undefined || unitOf(fold) !== undefined || weekdayOf(fold, true) !== undefined || RULE_WORDS.has(fold));

interface Lead { body: number; basis: 'schedule' | 'completion' }
const leadAt = (words: readonly Word[], index: number, run: number): Lead | 'daily' | null => {
  const fold = wordAt(words, index, run)?.fold;
  const following = wordAt(words, index + 1, run)?.fold;
  if (fold === 'codziennie') return 'daily';
  if (fold === 'every!' || fold === 'co!') return { body: index + 1, basis: 'completion' };
  if (fold === 'every' || (fold === 'co' && isFollower(following))) return { body: index + 1, basis: 'schedule' };
  if ((fold === 'w' || fold === 'we') && following !== undefined && EACH.has(following) && isFollower(wordAt(words, index + 2, run)?.fold)) return { body: index + 2, basis: 'schedule' };
  if (fold !== undefined && EACH.has(fold) && isFollower(following)) return { body: index + 1, basis: 'schedule' };
  return null;
};

interface Body { next: number; freq: CalendarUnit; interval: number; byWeekday: number[] }
const weekdayList = (words: readonly Word[], index: number, run: number): Body | null => {
  const first = weekdayOf(wordAt(words, index, run)?.fold ?? '', true);
  if (first === undefined) return null;
  const days = [first];
  let next = index + 1;
  for (;;) {
    const joiner = AND.has(wordAt(words, next, run)?.fold ?? '') ? 1 : 0;
    const day = weekdayOf(wordAt(words, next + joiner, run)?.fold ?? '', true);
    if (day === undefined) break;
    if (!days.includes(day)) days.push(day);
    next += joiner + 1;
  }
  return { next, freq: 'week', interval: 1, byWeekday: days.sort((a, b) => a - b) };
};
const bodyAt = (words: readonly Word[], index: number, run: number): Body | null => {
  const fold = wordAt(words, index, run)?.fold;
  const interval = intervalOf(fold);
  const countedUnit = unitOf(wordAt(words, index + 1, run)?.fold);
  if (interval !== undefined && countedUnit !== undefined) return { next: index + 2, freq: countedUnit, interval, byWeekday: [] };
  if (fold === 'fortnight') return { next: index + 1, freq: 'week', interval: 2, byWeekday: [] };
  if (fold !== undefined && WORKDAYS.has(fold)) return { next: index + 1, freq: 'week', interval: 1, byWeekday: [1, 2, 3, 4, 5] };
  const unit = unitOf(fold);
  if (unit !== undefined) return { next: index + 1, freq: unit, interval: 1, byWeekday: [] };
  return weekdayList(words, index, run);
};
const completionAt = (words: readonly Word[], index: number, run: number): Body | null => {
  const interval = countOf(wordAt(words, index, run)?.fold);
  const unit = unitOf(wordAt(words, index + 1, run)?.fold);
  if (interval === undefined || unit === undefined || wordAt(words, index + 2, run)?.fold !== 'po' || wordAt(words, index + 3, run)?.fold !== 'ukonczeniu') return null;
  return { next: index + 4, freq: unit, interval, byWeekday: [] };
};

const onlyFollowers = (words: readonly Word[], from: number, to: number) =>
  words.slice(from, to).every((word, offset) => isFollower(word.fold) || (offset === 0 && isPreposition(word.fold) && to - from > 1));
const startsDate = (words: readonly Word[], index: number, ctx: DateContext) => {
  const day = matchDayPhrase(words, index, ctx);
  if (day) return !onlyFollowers(words, index, day.next);
  const match = matchDatePhrase(words, index, ctx);
  return match !== null && !onlyFollowers(words, index, match.next);
};
const RULE_BOUNDS = new Set(['until', 'do', 'od', 'from', 'starting', 'except', 'oprocz', 'ending', 'before', 'przed', 'after', 'po']);
const RULE_ANCHORS = new Set(['on']);
const unrecognized = (words: readonly Word[], index: number, run: number, ctx: DateContext, body = index + 1): RecurrenceMatch => {
  let next = index + 1;
  while (wordAt(words, next, run)) {
    if (next === body || RULE_BOUNDS.has(words[next - 1]?.fold ?? '') || RULE_ANCHORS.has(words[next]?.fold ?? '')) next = Math.max(next + 1, matchDatePhrase(words, next, ctx)?.next ?? 0);
    else if (startsDate(words, next, ctx)) break;
    else next++;
  }
  return { next, rule: null };
};

const finish = (words: readonly Word[], body: Body, basis: RecurrenceRule['basis'], start: number, bodyStart: number, run: number, ctx: DateContext): RecurrenceMatch => {
  const time = matchTime(words, body.next, run);
  const next = time?.next ?? body.next;
  const after = wordAt(words, next, run)?.fold;
  if (after !== undefined && (CONTINUATIONS.has(after) || isFollower(after))) return unrecognized(words, start, run, ctx, bodyStart);
  const clock = time ? `${String(time.time.hour).padStart(2, '0')}:${String(time.time.minute).padStart(2, '0')}` : null;
  return { next, rule: { freq: body.freq, interval: body.interval, byWeekday: body.byWeekday, time: clock, basis } };
};

export const matchRecurrence = (words: readonly Word[], index: number, ctx: DateContext): RecurrenceMatch | null => {
  const run = words[index]?.run ?? -1;
  const completion = completionAt(words, index, run);
  if (completion) return finish(words, completion, 'completion', index, index, run, ctx);
  if (wordAt(words, index, run)?.fold === 'po' && wordAt(words, index + 1, run)?.fold === 'ukonczeniu') return unrecognized(words, index, run, ctx);
  const lead = leadAt(words, index, run);
  if (lead === null) return null;
  if (lead === 'daily') return finish(words, { next: index + 1, freq: 'day', interval: 1, byWeekday: [] }, 'schedule', index, index + 1, run, ctx);
  const body = bodyAt(words, lead.body, run);
  return body ? finish(words, body, lead.basis, index, lead.body, run, ctx) : unrecognized(words, index, run, ctx, lead.body);
};
