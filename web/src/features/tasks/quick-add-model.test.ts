import { describe, expect, it } from 'vitest';

import { appendToken, createRefusal, isAddedChip, parseLocally, previewOf, quickAddRequest, quickAddView, removeSpan, withDefaultDue, type ParseContext } from './quick-add-model.js';
import { FIXTURE_REFERENCE, previewFor } from './quick-add.fixture.js';

const context = { now: new Date(FIXTURE_REFERENCE), timezone: 'Europe/Warsaw', locale: 'pl' as const, weekStart: 1 };
const US_025 = 'Kupić uszczelkę jutro o 10 #Kamper p2';
const kamper = { id: '019b0000-0000-7000-8000-000000000001', name: 'Kamper', key: 'KAM', isInbox: false };
const directory = { projects: [kamper], sections: [], labels: [], actors: [] };

const marked = (text: string, preview = previewFor(text, directory)) =>
  quickAddView(text, parseLocally(text, context), preview).segments.filter((segment) => segment.tone !== null).map(({ text: part, tone }) => [part, tone]);

describe('quickAddView', () => {
  it('highlights the browser parse before the server has answered', () => {
    const view = quickAddView(US_025, parseLocally(US_025, context), null);
    expect(view.confirmed).toBe(false);
    expect(view.segments.map(({ text, tone }) => [text, tone])).toEqual([
      ['Kupić uszczelkę ', null], ['jutro o 10', 'time'], [' ', null], ['#Kamper', 'name'], [' ', null], ['p2', 'priority'],
    ]);
    expect(view.chips).toMatchObject([
      { kind: 'date', field: 'due', value: { kind: 'instant', at: '2026-11-30T09:00:00.000Z', tz: 'Europe/Warsaw' } },
      { kind: 'name', name: 'project', label: 'Kamper', status: 'checking' },
      { kind: 'priority', priority: 2 },
    ]);
  });

  it('takes resolution and blockers from a server preview of the same text, and ignores a stale one', () => {
    const fresh = quickAddView(US_025, parseLocally(US_025, context), previewFor(US_025, directory));
    expect(fresh.confirmed).toBe(true);
    expect(fresh.chips.find((chip) => chip.kind === 'name')).toMatchObject({ status: 'resolved', label: 'Kamper' });
    const stale = quickAddView(`${US_025} x`, parseLocally(`${US_025} x`, context), previewFor(US_025, directory));
    expect(stale.confirmed).toBe(false);
    expect(stale.chips.find((chip) => chip.kind === 'name')).toMatchObject({ status: 'checking' });
  });

  it('marks an unknown name and an unrecognized recurrence as warnings that stay in the text', () => {
    expect(marked('Wymienić olej #Garaż co trzeci wtorek miesiąca')).toEqual([['#Garaż', 'warn'], ['co trzeci wtorek miesiąca', 'warn']]);
    const view = quickAddView('Olej #Garaż', parseLocally('Olej #Garaż', context), previewFor('Olej #Garaż', directory));
    expect(view.chips).toMatchObject([{ kind: 'name', status: 'unknown', text: '#Garaż' }]);
  });

  it('shows a recognized recurrence as a time token and parser warnings as chips', () => {
    expect(marked('Joga w każdy poniedziałek o 18')).toEqual([['w każdy poniedziałek o 18', 'time']]);
    const view = quickAddView('Raport p1 p2', parseLocally('Raport p1 p2', context), null);
    expect(view.chips.map((chip) => chip.kind === 'warning' ? chip.code : chip.kind)).toEqual(['priority', 'duplicate']);
  });

  it('reports the blockers a whole text carries', () => {
    expect(quickAddView('#Kamper', parseLocally('#Kamper', context), previewFor('#Kamper', directory)).problems).toEqual(['empty_title']);
    const noInbox = previewFor('Zadanie', directory);
    expect(quickAddView('Zadanie', null, noInbox).problems).toEqual(['project_required']);
  });
});

describe('text edits', () => {
  it('removes a token span with the spacing around it', () => {
    expect(removeSpan(US_025, 16, 26)).toBe('Kupić uszczelkę #Kamper p2');
    expect(removeSpan(US_025, 35, 37)).toBe('Kupić uszczelkę jutro o 10 #Kamper');
    expect(removeSpan('p1 Raport', 0, 2)).toBe('Raport');
  });

  it('appends a token after the text with one space', () => {
    expect(appendToken('Raport  ', '@')).toBe('Raport @');
    expect(appendToken('', '{}')).toBe('{}');
  });
});

describe('server answers', () => {
  it('reads a preview only from a preview answer', () => {
    const preview = previewFor(US_025, directory);
    expect(previewOf({ mode: 'preview', preview })).toBe(preview);
    expect(previewOf(undefined)).toBeNull();
  });

  it('offers a one-off only when every blocker is a recurrence', () => {
    expect(createRefusal({ reason: 'quick_add_unresolved', blockers: [{ code: 'recurrence_not_recognized', start: 0, end: 1, text: 'x' }] })).toBe('one_off');
    expect(createRefusal({ reason: 'quick_add_unresolved', blockers: [{ code: 'recurrence_recognized' }, { code: 'unknown_name' }] })).toBe('unresolved');
    expect(createRefusal({ reason: 'other' })).toBeNull();
    expect(createRefusal(undefined)).toBeNull();
  });

  it('builds a request that carries only the defaults it has', () => {
    expect(quickAddRequest({ text: 'x', now: new Date(FIXTURE_REFERENCE), timezone: 'UTC', locale: 'en', projectId: undefined, sectionId: undefined }))
      .toEqual({ text: 'x', referenceInstant: '2026-11-29T17:30:00.000Z', timezone: 'UTC', locale: 'en' });
    expect(quickAddRequest({ text: 'x', now: new Date(FIXTURE_REFERENCE), timezone: 'UTC', locale: 'pl', projectId: 'prj_1', sectionId: 'sec_1' }))
      .toMatchObject({ projectId: 'prj_1', sectionId: 'sec_1' });
  });
});

describe('withDefaultDue', () => {
  const en: ParseContext = { ...context, locale: 'en' };
  const dated = (text: string, token: string, at: ParseContext = en) => {
    const { sent, parse } = withDefaultDue(text, parseLocally(text, at), token, at);
    return { sent, title: parse?.title, due: parse?.due, start: parse?.start ?? null, recurrence: parse?.recurrence?.recognized ?? null };
  };
  const today = { kind: 'date', date: '2026-11-29' };

  it('keeps a text whose own words already set a due, including a recognized recurrence', () => {
    expect(dated('Call Sam tomorrow', 'today')).toMatchObject({ sent: 'Call Sam tomorrow', due: { kind: 'date', date: '2026-11-30' } });
    expect(dated('Yoga every day', 'today').sent).toBe('Yoga every day');
  });

  it('dates a plain text and an unrecognized recurrence today', () => {
    expect(dated('Call Sam ', 'today')).toEqual({ sent: 'Call Sam today', title: 'Call Sam', due: today, start: null, recurrence: null });
    expect(dated('Spotkanie co drugi czwartek miesiąca', 'dziś', context))
      .toEqual({ sent: 'Spotkanie co drugi czwartek miesiąca dziś', title: 'Spotkanie co drugi czwartek miesiąca', due: today, start: null, recurrence: false });
  });

  it('falls back to the explicit due field when the bare token would set another field or eat a typed word', () => {
    expect(dated('Call Sam start:', 'today')).toEqual({ sent: 'Call Sam start: due:today', title: 'Call Sam start', due: today, start: null, recurrence: null });
    expect(dated('Call on', 'today')).toMatchObject({ sent: 'Call on due:today', title: 'Call on', due: today });
    expect(dated('Zadzwoń start:', 'dziś', context)).toMatchObject({ sent: 'Zadzwoń start: due:dziś', due: today, start: null });
  });

  it('tells the added default due from a typed token, whatever whitespace trails the draft', () => {
    for (const typed of ['Call Sam', 'Call Sam ', 'Call Sam  ', 'Call Sam\t \n']) {
      const { sent, parse } = withDefaultDue(typed, parseLocally(typed, en), 'today', en);
      const due = quickAddView(sent, parse, null, typed).chips.find((chip) => chip.kind === 'date');
      expect(due === undefined ? null : isAddedChip(typed, due)).toBe(true);
    }
    const typed = 'Call Sam today  ';
    const own = quickAddView(typed, parseLocally(typed, en), null).chips.find((chip) => chip.kind === 'date');
    expect(own === undefined ? null : isAddedChip(typed, own)).toBe(false);
  });

  it('sends the text untouched without a default or with a blank text', () => {
    expect(withDefaultDue('Call', parseLocally('Call', en), undefined, en).sent).toBe('Call');
    expect(withDefaultDue('', null, 'today', en)).toEqual({ sent: '', parse: null });
  });
});
