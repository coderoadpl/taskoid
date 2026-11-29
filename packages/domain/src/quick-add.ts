import { z } from 'zod';
import { addDays, formatPlainDate, instantIso, isValidPlainDate, isoWeekday, zonedEpochMs, zonedMoment, type PlainDate } from './calendar.js';
import { dateSpecSchema } from './task.js';
import { timezoneSchema } from './workspace.js';
import { foldText, matchDatePhrase, wordAt, type DateContext, type DateMatch, type TimeOfDay, type Word } from './quick-add-dates.js';
import { matchRecurrence, type RecurrenceRule } from './quick-add-recurrence.js';
import { scanQuickAdd, unescapeQuoted, type ScanToken } from './quick-add-scan.js';

export const QUICK_ADD_PARSER_VERSION = '1';
export const QUICK_ADD_TEXT_MAX = 2000;
export const quickAddLocaleSchema = z.enum(['pl', 'en']);
export const quickAddReferenceInstantSchema = z.iso.datetime({ offset: true }).refine((value) => {
  const year = new Date(Date.parse(value)).getUTCFullYear();
  return year >= 1970 && year <= 9999;
}, 'Reference instant must fall between 1970 and 9999');
export const quickAddOptionsSchema = z.object({
  referenceInstant: quickAddReferenceInstantSchema, timezone: timezoneSchema, locale: quickAddLocaleSchema, weekStart: z.number().int().min(1).max(7).default(1),
}).strict();
export type QuickAddOptions = z.input<typeof quickAddOptionsSchema>;

const spanFields = { start: z.number().int().nonnegative(), end: z.number().int().nonnegative(), text: z.string() };
export const recurrenceRuleSchema = z.object({
  freq: z.enum(['day', 'week', 'month', 'year']), interval: z.number().int().min(1).max(9999),
  byWeekday: z.array(z.number().int().min(1).max(7)), time: z.string().regex(/^[0-2][0-9]:[0-5][0-9]$/u).nullable(), basis: z.enum(['schedule', 'completion']),
}).strict();
export const quickAddDateFieldSchema = z.enum(['due', 'deadline', 'start']);
export const quickAddAssigneeSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('me') }).strict(), z.object({ kind: z.literal('agent'), name: z.string().min(1) }).strict()]);
const priorityTokenSchema = z.object({ kind: z.literal('priority'), ...spanFields, priority: z.number().int().min(1).max(4) }).strict();
const namedTokenSchema = <K extends 'project' | 'section' | 'label'>(kind: K) => z.object({ kind: z.literal(kind), ...spanFields, name: z.string().min(1) }).strict();
const dateTokenSchema = z.object({ kind: z.literal('date'), ...spanFields, field: quickAddDateFieldSchema, value: dateSpecSchema }).strict();
const durationTokenSchema = z.object({ kind: z.literal('duration'), ...spanFields, minutes: z.number().int().min(1).max(100000) }).strict();
const assigneeTokenSchema = z.object({ kind: z.literal('assignee'), ...spanFields, target: quickAddAssigneeSchema }).strict();
const recurrenceTokenSchema = z.object({ kind: z.literal('recurrence'), ...spanFields, recognized: z.boolean(), rule: recurrenceRuleSchema.nullable() }).strict();
export const quickAddTokenSchema = z.discriminatedUnion('kind', [
  priorityTokenSchema, namedTokenSchema('project'), namedTokenSchema('section'), namedTokenSchema('label'), dateTokenSchema, durationTokenSchema, assigneeTokenSchema, recurrenceTokenSchema,
]);
export type QuickAddToken = z.infer<typeof quickAddTokenSchema>;
export const quickAddWarningSchema = z.object({ code: z.enum(['duplicate', 'date_not_recognized', 'assignee_not_recognized', 'empty_title']), ...spanFields }).strict();
export type QuickAddWarning = z.infer<typeof quickAddWarningSchema>;
export const quickAddMetadataSchema = z.object({
  originalText: z.string().min(1).max(QUICK_ADD_TEXT_MAX), tokens: z.array(quickAddTokenSchema), parserVersion: z.string().min(1),
  locale: quickAddLocaleSchema, referenceInstant: z.iso.datetime(), timezone: timezoneSchema,
}).strict();
export type QuickAddMetadata = z.infer<typeof quickAddMetadataSchema>;

type DateSpec = z.infer<typeof dateSpecSchema>;
export interface QuickAddParse extends QuickAddMetadata {
  title: string;
  warnings: QuickAddWarning[];
  priority: number | null;
  projectName: string | null;
  sectionName: string | null;
  labelNames: string[];
  due: DateSpec | null;
  deadline: DateSpec | null;
  start: DateSpec | null;
  durationMinutes: number | null;
  assignee: z.infer<typeof quickAddAssigneeSchema> | null;
  recurrence: Extract<QuickAddToken, { kind: 'recurrence' }> | null;
}

const BANG = /^(?:every|co)!$/iu;
const TRAILING_PUNCTUATION = /[,;.!?)\]]+$/u;
const SIGIL_TOKEN = /^([#@%/])(?:"((?:[^"\\]|\\.)+)"|„((?:[^”"\\]|\\.)+)[”"]|“((?:[^”\\]|\\.)+)”|([\p{L}\p{N}][\p{L}\p{N}_\-.]*))$/su;
const FIELD_PREFIX = /^(due|deadline|start|assign):/iu;

const sigilToken = (core: string) => {
  const match = SIGIL_TOKEN.exec(core);
  const sigil = match?.[1];
  const quoted = match?.[2] ?? match?.[3] ?? match?.[4];
  const name = (quoted === undefined ? match?.[5]?.replace(/\.+$/u, '') ?? '' : unescapeQuoted(quoted)).trim();
  if (!sigil || name === '' || (sigil === '%' && !/^\p{L}/u.test(name))) return null;
  return { kind: sigil === '#' ? 'project' : sigil === '/' ? 'section' : 'label', name } as const;
};
const isStructural = (core: string) => sigilToken(core) !== null || /^p[1-4]$/iu.test(core) || FIELD_PREFIX.test(core) || /^\{.+\}$/su.test(core);

const toWords = (tokens: readonly ScanToken[], offset = 0): Word[] => {
  let run = 0;
  return tokens.flatMap((token) => {
    if (token.kind === 'space') return [];
    if (token.kind !== 'word') { run++; return []; }
    const core = BANG.test(token.text) || /^[#@%/{]/u.test(token.text) && /["”}]$/u.test(token.text) ? token.text : token.text.replace(TRAILING_PUNCTUATION, '');
    if (core === '') return [];
    return [{ core, fold: foldText(core), start: token.start + offset, end: token.start + offset + core.length, run, structural: isStructural(core) }];
  });
};

const toDateSpec = (date: PlainDate, time: TimeOfDay | null, timezone: string): DateSpec | null => {
  if (!isValidPlainDate(date.year, date.month, date.day)) return null;
  if (time === null) return { kind: 'date', date: formatPlainDate(date) };
  const epochMs = zonedEpochMs({ date, hour: time.hour, minute: time.minute }, timezone);
  const year = new Date(epochMs).getUTCFullYear();
  return year >= 1970 && year <= 9999 ? { kind: 'instant', at: instantIso(epochMs), tz: timezone } : null;
};

const DURATION_UNITS: ReadonlyMap<string, number> = new Map([
  ...['m', 'min', 'mins', 'minute', 'minutes', 'minut', 'minuty', 'minute'].map((unit) => [unit, 1] as const),
  ...['h', 'hr', 'hrs', 'hour', 'hours', 'godz', 'godzin', 'godziny', 'godzina'].map((unit) => [unit, 60] as const),
]);
const durationValue = (words: readonly Word[], index: number, run: number): { next: number; minutes: number } | null => {
  const amount = wordAt(words, index, run)?.fold;
  if (amount === undefined) return null;
  const next = wordAt(words, index + 1, run)?.fold;
  if ((amount === 'an' || amount === 'a') && next === 'hour') return { next: index + 2, minutes: 60 };
  if (amount === 'godzine') return { next: index + 1, minutes: 60 };
  if (amount === 'pol' && next === 'godziny') return { next: index + 2, minutes: 30 };
  if (amount === 'half' && next === 'an' && wordAt(words, index + 2, run)?.fold === 'hour') return { next: index + 3, minutes: 30 };
  const compound = /^([0-9]{1,4})h([0-9]{1,2})(?:m|min)?$/u.exec(amount);
  if (compound) return { next: index + 1, minutes: Number(compound[1]) * 60 + Number(compound[2]) };
  const joined = /^([0-9]{1,6}(?:[.,][0-9]{1,2})?)([a-z]+)$/u.exec(amount);
  const joinedFactor = joined ? DURATION_UNITS.get(joined[2] ?? '') : undefined;
  if (joined && joinedFactor !== undefined) return { next: index + 1, minutes: Math.round(Number((joined[1] ?? '').replace(',', '.')) * joinedFactor) };
  const separateFactor = /^[0-9]{1,6}(?:[.,][0-9]{1,2})?$/u.test(amount) ? DURATION_UNITS.get(next ?? '') : undefined;
  return separateFactor === undefined ? null : { next: index + 2, minutes: Math.round(Number(amount.replace(',', '.')) * separateFactor) };
};
const durationAt = (words: readonly Word[], index: number) => {
  const word = words[index];
  if (!word || word.structural || (word.fold !== 'for' && word.fold !== 'na')) return null;
  const value = durationValue(words, index + 1, word.run);
  return value && value.minutes >= 1 && value.minutes <= 100000 ? value : null;
};

const tidyTitle = (raw: string) => raw.replace(/\s+/gu, ' ').trim().replace(/ ([,.;:!?])/gu, '$1').replace(/[,;:]+(?=[,;:.!?]|$)/gu, '')
  .replace(/^[\s,;:.]+/u, '').trim();

interface Recognition { next: number; token?: QuickAddToken; warning?: QuickAddWarning['code'] }
type DateField = z.infer<typeof quickAddDateFieldSchema>;

export const parseQuickAdd = (text: string, input: QuickAddOptions): QuickAddParse => {
  const options = quickAddOptionsSchema.parse(input);
  const referenceMs = Date.parse(options.referenceInstant);
  const local = zonedMoment(referenceMs, options.timezone);
  const ctx: DateContext = { today: local.date, minutesNow: local.hour * 60 + local.minute, weekStart: options.weekStart };
  const scan = scanQuickAdd(text);
  const words = toWords(scan);
  const span = (from: number, to: number) => ({ start: from, end: to, text: text.slice(from, to) });
  const dateRecognition = (field: DateField, from: number, to: number, match: DateMatch, next: number): Recognition => {
    const value = toDateSpec(match.date, match.time, options.timezone);
    return value ? { next, token: { kind: 'date', ...span(from, to), field, value } } : { next, warning: 'date_not_recognized' };
  };
  const fullPhrase = (inner: readonly Word[]) => {
    const match = inner.length > 0 ? matchDatePhrase(inner, 0, ctx, true) : null;
    return match && match.next === inner.length ? match : null;
  };

  const structural = (index: number, word: Word): Recognition | null => {
    const priority = /^p([1-4])$/iu.exec(word.core);
    if (priority) return { next: index + 1, token: { kind: 'priority', ...span(word.start, word.end), priority: Number(priority[1]) } };
    const sigil = sigilToken(word.core);
    if (sigil) return { next: index + 1, token: { kind: sigil.kind, ...span(word.start, word.end), name: sigil.name } };
    const brace = /^\{(.+)\}$/su.exec(word.core);
    if (brace) {
      const match = fullPhrase(toWords(scanQuickAdd(brace[1] ?? ''), word.start + 1));
      return match ? dateRecognition('deadline', word.start, word.end, match, index + 1) : { next: index + 1, warning: 'date_not_recognized' };
    }
    const prefix = FIELD_PREFIX.exec(word.core);
    if (!prefix) return null;
    const field = (prefix[1] ?? '').toLowerCase();
    const rest = word.core.slice(prefix[0].length);
    if (field === 'assign') {
      const agent = /^agent:(.+)$/iu.exec(rest);
      const target = rest.toLowerCase() === 'me' ? { kind: 'me' as const } : agent ? { kind: 'agent' as const, name: agent[1] ?? '' } : null;
      return target ? { next: index + 1, token: { kind: 'assignee', ...span(word.start, word.end), target } } : { next: index + 1, warning: 'assignee_not_recognized' };
    }
    const dateField = quickAddDateFieldSchema.parse(field);
    const lead: Word[] = rest === '' ? [] : [{ ...word, core: rest, fold: foldText(rest), start: word.start + prefix[0].length, structural: false }];
    const following = words.slice(index + 1);
    const candidates = [...lead, ...following];
    const match = candidates[0]?.run === word.run ? matchDatePhrase(candidates, 0, ctx, true) : null;
    if (!match) return { next: index + 1, warning: 'date_not_recognized' };
    const consumed = match.next - lead.length;
    const last = consumed > 0 ? following[consumed - 1] : undefined;
    return dateRecognition(dateField, word.start, last?.end ?? word.end, match, index + 1 + consumed);
  };

  const recognizeAt = (index: number): Recognition => {
    const word = words[index];
    if (!word) return { next: index + 1 };
    if (word.structural) return structural(index, word) ?? { next: index + 1 };
    const endOf = (next: number) => words[next - 1]?.end ?? word.end;
    const recurrence = matchRecurrence(words, index, ctx);
    if (recurrence) return { next: recurrence.next, token: { kind: 'recurrence', ...span(word.start, endOf(recurrence.next)), recognized: recurrence.rule !== null, rule: recurrence.rule } };
    const duration = durationAt(words, index);
    if (duration) return { next: duration.next, token: { kind: 'duration', ...span(word.start, endOf(duration.next)), minutes: duration.minutes } };
    const date = matchDatePhrase(words, index, ctx);
    return date ? dateRecognition('due', word.start, endOf(date.next), date, date.next) : { next: index + 1 };
  };

  const tokens: QuickAddToken[] = [];
  const warnings: QuickAddWarning[] = [];
  const taken = new Set<string>();
  for (let index = 0; index < words.length;) {
    const recognition = recognizeAt(index);
    const { token } = recognition;
    const first = words[index];
    const last = words[recognition.next - 1];
    if (recognition.warning && first && last) warnings.push({ code: recognition.warning, ...span(first.start, last.end) });
    if (token) {
      const slot = token.kind === 'date' ? token.field : token.kind;
      if (token.kind !== 'label' && taken.has(slot)) warnings.push({ code: 'duplicate', ...span(token.start, token.end) });
      else {
        taken.add(slot);
        tokens.push(token);
      }
    }
    index = recognition.next;
  }

  const removed = tokens.filter((token) => token.kind !== 'recurrence' || token.recognized);
  const covered = (at: number) => removed.some((token) => at >= token.start && at < token.end);
  const rawTitle = scan.map((token) => token.kind === 'quoted' ? unescapeQuoted(token.text) : Array.from(token.text, (char, offset) => {
    const at = token.start + offset;
    if (covered(at)) return ' ';
    return token.kind === 'escaped' && offset === 0 ? '' : char;
  }).join('')).join('');
  const title = tidyTitle(rawTitle);
  if (title === '') warnings.push({ code: 'empty_title', ...span(0, text.length) });

  const pick = <K extends QuickAddToken['kind']>(kind: K) => tokens.find((token): token is Extract<QuickAddToken, { kind: K }> => token.kind === kind);
  const dateOf = (field: DateField) => tokens.find((token): token is Extract<QuickAddToken, { kind: 'date' }> => token.kind === 'date' && token.field === field)?.value ?? null;
  const recurrence = pick('recurrence') ?? null;
  const explicitDue = dateOf('due');
  const occurrence = explicitDue === null ? firstOccurrence(recurrence?.rule ?? null, ctx) : null;
  const scheduledDue = occurrence === null ? null : toDateSpec(occurrence.date, occurrence.time, options.timezone);
  if (recurrence && occurrence && !scheduledDue) warnings.push({ code: 'date_not_recognized', ...span(recurrence.start, recurrence.end) });
  const labelNames: string[] = [];
  for (const label of tokens) if (label.kind === 'label' && !labelNames.some((name) => foldText(name) === foldText(label.name))) labelNames.push(label.name);
  return {
    originalText: text, tokens, parserVersion: QUICK_ADD_PARSER_VERSION, locale: options.locale, referenceInstant: instantIso(referenceMs), timezone: options.timezone,
    title, warnings, priority: pick('priority')?.priority ?? null, projectName: pick('project')?.name ?? null, sectionName: pick('section')?.name ?? null, labelNames,
    due: explicitDue ?? scheduledDue, deadline: dateOf('deadline'), start: dateOf('start'),
    durationMinutes: pick('duration')?.minutes ?? null, assignee: pick('assignee')?.target ?? null, recurrence,
  };
};

const firstOccurrence = (rule: RecurrenceRule | null, ctx: DateContext): { date: PlainDate; time: TimeOfDay | null } | null => {
  if (rule === null || rule.basis === 'completion') return null;
  const [hour, minute] = rule.time === null ? [] : rule.time.split(':').map(Number);
  const time = hour === undefined || minute === undefined ? null : { hour, minute };
  const skipToday = time !== null && time.hour * 60 + time.minute <= ctx.minutesNow;
  let date = skipToday ? addDays(ctx.today, 1) : ctx.today;
  while (rule.byWeekday.length > 0 && !rule.byWeekday.includes(isoWeekday(date))) date = addDays(date, 1);
  return { date, time };
};

export const quickAddMetadata = (parse: QuickAddParse): QuickAddMetadata => quickAddMetadataSchema.parse({
  originalText: parse.originalText, tokens: parse.tokens, parserVersion: parse.parserVersion, locale: parse.locale, referenceInstant: parse.referenceInstant, timezone: parse.timezone,
});
