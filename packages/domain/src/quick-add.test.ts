import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { addDays, daysInMonth, formatPlainDate, localDateOf, zonedEpochMs } from './calendar.js';
import { dateSpecSchema } from './task.js';
import { parseQuickAdd, quickAddMetadata, quickAddMetadataSchema, type QuickAddParse } from './quick-add.js';
import { scanQuickAdd } from './quick-add-scan.js';
import { isOneOffBlocker, resolveQuickAdd, type QuickAddDirectory } from './quick-add-resolve.js';

const corpusSchema = z.object({
  defaults: z.object({ referenceInstant: z.string(), timezone: z.string(), locale: z.enum(['pl', 'en']) }),
  cases: z.array(z.object({ text: z.string(), referenceInstant: z.string().optional(), timezone: z.string().optional(), locale: z.enum(['pl', 'en']).optional(), expect: z.record(z.string(), z.unknown()) }).strict()),
}).strict();
const corpus = corpusSchema.parse(JSON.parse(readFileSync(new URL('./quick-add-corpus.json', import.meta.url), 'utf8')));

const project = (parse: QuickAddParse) => {
  const fields: Record<string, unknown> = { title: parse.title };
  if (parse.due) fields['due'] = parse.due;
  if (parse.deadline) fields['deadline'] = parse.deadline;
  if (parse.start) fields['start'] = parse.start;
  if (parse.priority !== null) fields['priority'] = parse.priority;
  if (parse.projectName) fields['project'] = parse.projectName;
  if (parse.sectionName) fields['section'] = parse.sectionName;
  if (parse.labelNames.length > 0) fields['labels'] = parse.labelNames;
  if (parse.durationMinutes !== null) fields['durationMinutes'] = parse.durationMinutes;
  if (parse.assignee) fields['assignee'] = parse.assignee;
  if (parse.recurrence) fields['recurrence'] = { recognized: parse.recurrence.recognized, text: parse.recurrence.text, rule: parse.recurrence.rule };
  if (parse.warnings.length > 0) fields['warnings'] = parse.warnings.map((warning) => warning.code);
  return fields;
};
const options = (overrides: { referenceInstant?: string | undefined; timezone?: string | undefined; locale?: 'pl' | 'en' | undefined } = {}) => ({
  referenceInstant: overrides.referenceInstant ?? corpus.defaults.referenceInstant, timezone: overrides.timezone ?? corpus.defaults.timezone, locale: overrides.locale ?? corpus.defaults.locale,
});

describe('quick-add golden corpus (PRD §7.11, NFR-22)', () => {
  it('holds at least 60 Polish and English cases', () => {
    expect(corpus.cases.length).toBeGreaterThanOrEqual(60);
    expect(corpus.cases.filter((c) => c.locale === 'en').length).toBeGreaterThanOrEqual(20);
  });
  it.each(corpus.cases.map((c) => [c.text, c] as const))('%s', (_text, c) => {
    expect(project(parseQuickAdd(c.text, options(c)))).toEqual(c.expect);
  });
});

describe('US-025 acceptance at the parser', () => {
  it('previews due tomorrow 10:00 Europe/Warsaw, project Kamper and p2', () => {
    const parse = parseQuickAdd('Kupić uszczelkę jutro o 10 #Kamper p2', { referenceInstant: '2026-11-29T18:30:00+01:00', timezone: 'Europe/Warsaw', locale: 'pl' });
    expect(parse).toMatchObject({ title: 'Kupić uszczelkę', priority: 2, projectName: 'Kamper', due: { kind: 'instant', at: '2026-11-30T09:00:00.000Z', tz: 'Europe/Warsaw' }, recurrence: null });
  });
  it('keeps an unrecognized recurrence in the title with a not-recognized token', () => {
    const parse = parseQuickAdd('Spotkanie co drugi czwartek miesiąca', options());
    expect(parse.title).toBe('Spotkanie co drugi czwartek miesiąca');
    expect(parse.recurrence).toMatchObject({ recognized: false, rule: null, text: 'co drugi czwartek miesiąca' });
    expect(parse.due).toBeNull();
  });
});

const ALPHABET = ['a', 'ż', 'Ł', ' ', ' ', '  ', '#', '@', '%', '/', '"', '„', '”', '\\', '{', '}', ':', ',', '.', 'p1', 'p5', 'jutro', 'o', '10', '14:30',
  'co', 'every', 'w', 'każdy', 'piątek', 'za', '3', 'dni', 'due:', 'deadline:', 'assign:me', 'https://x.pl/#y', 'a@b.pl', 'for', '45m', '!', '\t', '12.12', 'tydzień'];
const generator = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return state / 0x1_0000_0000;
  };
};
const randomTexts = (count: number) => {
  const random = generator(20261129);
  return Array.from({ length: count }, () => Array.from({ length: 1 + Math.floor(random() * 14) }, () => ALPHABET[Math.floor(random() * ALPHABET.length)] ?? '').join(''));
};

describe('tokenizer properties', () => {
  const texts = [...randomTexts(600), ...corpus.cases.map((c) => c.text)];
  it('scan spans tile the input exactly and round-trip it', () => {
    for (const text of texts) {
      const tokens = scanQuickAdd(text);
      expect(tokens.map((token) => token.text).join('')).toBe(text);
      let cursor = 0;
      for (const token of tokens) {
        expect(token.start).toBe(cursor);
        expect(token.end).toBeGreaterThan(token.start);
        expect(token.text).toBe(text.slice(token.start, token.end));
        cursor = token.end;
      }
      expect(cursor).toBe(text.length);
    }
  });
  it('recognized spans stay inside the input, quote their source and never overlap', () => {
    for (const text of texts) {
      const parse = parseQuickAdd(text, options());
      const spans = [...parse.tokens].sort((a, b) => a.start - b.start);
      spans.forEach((token, index) => {
        expect(token.start).toBeGreaterThanOrEqual(0);
        expect(token.end).toBeLessThanOrEqual(text.length);
        expect(token.text).toBe(text.slice(token.start, token.end));
        const next = spans[index + 1];
        if (next) expect(next.start).toBeGreaterThanOrEqual(token.end);
      });
      expect(parse).toEqual(parseQuickAdd(text, options()));
    }
  });
  it('never tokenizes inside quotes, URLs, e-mails or escaped words', () => {
    const text = 'x "jutro p1" https://a.pl/#b?p=1 ja@p1.pl \\#nie \\jutro';
    expect(parseQuickAdd(text, options()).tokens).toEqual([]);
    expect(scanQuickAdd('"a \\" b" c').map((token) => [token.kind, token.text])).toEqual([['quoted', '"a \\" b"'], ['space', ' '], ['word', 'c']]);
    expect(scanQuickAdd('"a \\\\" b').map((token) => token.kind)).toEqual(['quoted', 'space', 'word']);
  });
});

describe('calendar and metadata', () => {
  it('stores only years 0001-9999 and canonical zones in a date spec', () => {
    expect(dateSpecSchema.safeParse({ kind: 'date', date: '0000-01-01' }).success).toBe(false);
    expect(dateSpecSchema.safeParse({ kind: 'instant', at: '0000-01-01T00:00:00Z', tz: 'UTC' }).success).toBe(false);
    expect(dateSpecSchema.parse({ kind: 'instant', at: '0001-01-01T00:00:00Z', tz: 'PST' })).toEqual({ kind: 'instant', at: '0001-01-01T00:00:00Z', tz: 'America/Los_Angeles' });
  });
  it('refuses reference instants outside 1970-9999', () => {
    expect(() => parseQuickAdd('x', { ...options(), referenceInstant: '9999-12-31T23:00:00-05:00' })).toThrow();
    expect(() => parseQuickAdd('x', { ...options(), referenceInstant: '1969-12-31T23:00:00Z' })).toThrow();
  });
  it('turns a phrase whose instant or first occurrence leaves 1970-9999 into a warning, never an unstorable date', () => {
    const edge = (text: string, timezone: string) => parseQuickAdd(text, { referenceInstant: '9999-12-31T12:00:00Z', timezone, locale: 'en' });
    expect(edge('Call today 23:30', 'America/Los_Angeles')).toMatchObject({ title: 'Call today 23:30', due: null, warnings: [{ code: 'date_not_recognized', text: 'today 23:30' }] });
    expect(edge('Call every day at 5am', 'UTC')).toMatchObject({ title: 'Call', due: null, recurrence: { recognized: true }, warnings: [{ code: 'date_not_recognized', text: 'every day at 5am' }] });
    expect(edge('Call every day at 5am today', 'UTC')).toMatchObject({ due: { kind: 'date', date: '9999-12-31' }, warnings: [] });
    expect(edge('Call every day at 13:00', 'UTC')).toMatchObject({ due: { kind: 'instant', at: '9999-12-31T13:00:00.000Z' }, warnings: [] });
  });
  it('resolves DST gaps forward and repeated hours to their first instant', () => {
    expect(new Date(zonedEpochMs({ date: { year: 2027, month: 3, day: 28 }, hour: 2, minute: 30 }, 'Europe/Warsaw')).toISOString()).toBe('2027-03-28T01:30:00.000Z');
    expect(new Date(zonedEpochMs({ date: { year: 2026, month: 10, day: 25 }, hour: 2, minute: 30 }, 'Europe/Warsaw')).toISOString()).toBe('2026-10-25T00:30:00.000Z');
  });
  it('computes days and instants for years below 100 without the Date.UTC century shift', () => {
    expect(formatPlainDate(addDays({ year: 50, month: 12, day: 31 }, 1))).toBe('0051-01-01');
    expect(daysInMonth(1, 2)).toBe(28);
    expect(new Date(zonedEpochMs({ date: { year: 1, month: 1, day: 1 }, hour: 0, minute: 0 }, 'UTC')).toISOString()).toBe('0001-01-01T00:00:00.000Z');
  });
  it('reads the local calendar day of a date spec in its own zone', () => {
    expect(localDateOf({ kind: 'instant', at: '2026-11-25T23:30:00Z', tz: 'Europe/Warsaw' })).toBe('2026-11-26');
    expect(localDateOf({ kind: 'date', date: '2026-11-25' })).toBe('2026-11-25');
  });
  it('stores the original text, spans, parser version, locale, reference instant and zone', () => {
    const metadata = quickAddMetadata(parseQuickAdd('Raport p1 jutro', { referenceInstant: '2026-11-25T10:00:00+01:00', timezone: 'Europe/Warsaw', locale: 'en' }));
    expect(quickAddMetadataSchema.parse(metadata)).toEqual({ originalText: 'Raport p1 jutro', parserVersion: '1', locale: 'en', referenceInstant: '2026-11-25T09:00:00.000Z', timezone: 'Europe/Warsaw',
      tokens: [{ kind: 'priority', start: 7, end: 9, text: 'p1', priority: 1 }, { kind: 'date', start: 10, end: 15, text: 'jutro', field: 'due', value: { kind: 'date', date: '2026-11-26' } }] });
  });
});

const ids = { inbox: '018f0000-0000-7000-8000-000000000001', kamper: '018f0000-0000-7000-8000-000000000002', dom: '018f0000-0000-7000-8000-000000000003', dom2: '018f0000-0000-7000-8000-000000000004',
  section: '018f0000-0000-7000-8000-000000000005', label: '018f0000-0000-7000-8000-000000000006', me: '018f0000-0000-7000-8000-000000000007', agent: '018f0000-0000-7000-8000-000000000008' };
const directory: QuickAddDirectory = {
  projects: [{ id: ids.inbox, name: 'Inbox', key: 'INB', isInbox: true }, { id: ids.kamper, name: 'Kamper', key: 'KMP', isInbox: false }, { id: ids.dom, name: 'Dom', key: 'DOM', isInbox: false }, { id: ids.dom2, name: 'dom', key: 'DM', isInbox: false }],
  sections: [{ id: ids.section, projectId: ids.kamper, name: 'Części' }],
  labels: [{ id: ids.label, name: 'Pilne' }],
  actors: [{ id: ids.agent, kind: 'agent', displayName: 'Claude', agentKind: 'claude-code', hostLabel: 'elitedesk' }],
};
const resolve = (text: string) => resolveQuickAdd(parseQuickAdd(text, options()), directory, ids.me);

describe('quick-add name resolution', () => {
  it('keeps a quoted name exact, trailing dots included', () => {
    const dotted = '018f0000-0000-7000-8000-000000000009';
    const withDot: QuickAddDirectory = { ...directory, projects: [...directory.projects, { id: dotted, name: 'Kamper.', key: 'KMD', isInbox: false }] };
    const pick = (text: string) => resolveQuickAdd(parseQuickAdd(text, options()), withDot, ids.me).projectId;
    expect(pick('Coś #"Kamper."')).toBe(dotted);
    expect(pick('Coś #Kamper.')).toBe(ids.kamper);
    expect(pick('Coś #"Kamper"')).toBe(ids.kamper);
  });
  it('unescapes quotes inside a quoted name and resolves it instead of falling back to Inbox', () => {
    const quotedId = '018f0000-0000-7000-8000-00000000000a';
    const withQuotes: QuickAddDirectory = { ...directory, projects: [...directory.projects, { id: quotedId, name: 'A "B"', key: 'AB', isInbox: false }] };
    const parse = parseQuickAdd('Write #"A \\"B\\"" @„Pilne \\„x\\”"', options());
    expect(parse).toMatchObject({ title: 'Write', projectName: 'A "B"', labelNames: ['Pilne „x”'] });
    expect(resolveQuickAdd(parse, withQuotes, ids.me)).toMatchObject({ projectId: quotedId, blockers: [{ code: 'unknown_name', text: '@„Pilne \\„x\\”"' }] });
  });
  it('asks for a project when no Inbox is reachable and none is named', () => {
    const noInbox: QuickAddDirectory = { ...directory, projects: directory.projects.filter((candidate) => !candidate.isInbox) };
    expect(resolveQuickAdd(parseQuickAdd('Coś', options()), noInbox, ids.me).blockers.map((b) => b.code)).toEqual(['project_required']);
    expect(resolveQuickAdd(parseQuickAdd('Coś #Kamper', options()), noInbox, ids.me).blockers).toEqual([]);
  });
  it('resolves project names case- and diacritic-insensitively, keys, sections in that project and labels', () => {
    expect(resolve('Uszczelka #kamper /czesci @pilne %PILNE assign:agent:claude-code@elitedesk')).toMatchObject({ projectId: ids.kamper, sectionId: ids.section, labelIds: [ids.label], assigneeActorId: ids.agent, blockers: [] });
    expect(resolve('Uszczelka #KMP assign:me')).toMatchObject({ projectId: ids.kamper, assigneeActorId: ids.me, blockers: [] });
  });
  it('reports unknown and ambiguous names instead of creating them', () => {
    const resolved = resolve('Coś #Garaż /Części @nowa #Dom');
    expect(resolved.projectId).toBeNull();
    expect(resolved.blockers.map((blocker) => [blocker.code, blocker.text])).toEqual([['unknown_name', '#Garaż'], ['unknown_name', '@nowa']]);
    expect(resolved.resolutions[1]).toMatchObject({ kind: 'section', status: 'pending', id: null, candidates: [{ id: ids.section, name: 'Części' }] });
    expect(resolve('Coś #Garaż /Brak').blockers.map((blocker) => [blocker.code, blocker.text])).toEqual([['unknown_name', '#Garaż'], ['unknown_name', '/Brak']]);
    expect(resolve('Coś #dom /Części').blockers.map((blocker) => [blocker.code, blocker.text])).toEqual([['ambiguous_name', '#dom'], ['unknown_name', '/Części']]);
    expect(resolve('Coś #dom').resolutions[0]).toMatchObject({ status: 'ambiguous', candidates: [{ id: ids.dom, name: 'Dom' }, { id: ids.dom2, name: 'dom' }] });
    expect(resolve('Coś assign:agent:codex').blockers).toEqual([{ code: 'unknown_name', start: 4, end: 22, text: 'assign:agent:codex' }]);
  });
  it('turns recurrence and an empty title into blockers; only recurrence is waived by a one-off confirmation', () => {
    expect(resolve('Joga co tydzień').blockers).toEqual([{ code: 'recurrence_recognized', start: 5, end: 15, text: 'co tydzień' }]);
    expect(resolve('Joga co drugi czwartek miesiąca').blockers.map((b) => b.code)).toEqual(['recurrence_not_recognized']);
    expect(resolve('jutro p1').blockers.map((b) => b.code)).toEqual(['empty_title']);
    expect(resolve(`${'x'.repeat(501)} jutro`).blockers.map((b) => b.code)).toEqual(['title_too_long']);
    expect(resolve(`${'x'.repeat(500)} jutro`).blockers).toEqual([]);
    expect([isOneOffBlocker('recurrence_recognized'), isOneOffBlocker('recurrence_not_recognized'), isOneOffBlocker('empty_title'), isOneOffBlocker('unknown_name')]).toEqual([true, true, false, false]);
  });
});
