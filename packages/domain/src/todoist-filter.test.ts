import { describe, expect, it } from 'vitest';
import { translateTodoistFilter } from './todoist-filter.js';

const tql = (query: string) => translateTodoistFilter(query).panels.map((panel) => panel.tql);

describe('translateTodoistFilter', () => {
  it('translates today with the deadline fallback, overdue, no date and priorities', () => {
    expect(tql('today')).toEqual(['due = today OR (due IS EMPTY AND deadline = today)']);
    expect(tql('overdue | no date')).toEqual(['due = overdue OR due IS EMPTY']);
    expect(tql('P1 & !p4')).toEqual(['priority = p1 AND NOT priority = p4']);
    expect(tql('(today | overdue) & p2')).toEqual(['(due = today OR (due IS EMPTY AND deadline = today) OR due = overdue) AND priority = p2']);
    expect(tql('today & #Work')).toEqual(['(due = today OR (due IS EMPTY AND deadline = today)) AND project = "Work"']);
    expect(tql('!today')).toEqual(['NOT (due = today OR (due IS EMPTY AND deadline = today))']);
  });

  it('translates projects, labels in both sigils, sections and searches with quoting', () => {
    expect(tql('#Home Lab & %waiting | @agent "x"')).toEqual(['project = "Home Lab" AND label = "waiting" OR label = "agent \\"x\\""']);
    expect(tql('##Clients & /Review & search: invoice')).toEqual(['project = projectTree("Clients") AND section = "Review" AND title ~ "invoice"']);
  });

  it('splits comma-separated panels at the top level only', () => {
    expect(translateTodoistFilter('today, overdue, (p1 | p2)')).toEqual({
      panels: [
        { source: 'today', tql: 'due = today OR (due IS EMPTY AND deadline = today)' },
        { source: 'overdue', tql: 'due = overdue' },
        { source: '(p1 | p2)', tql: 'priority = p1 OR priority = p2' },
      ],
      warnings: [],
    });
  });

  it('warns about unsupported tokens and unparseable panels without guessing', () => {
    expect(translateTodoistFilter('due before: May 5 & p1, today')).toEqual({
      panels: [{ source: 'due before: May 5 & p1', tql: null }, { source: 'today', tql: 'due = today OR (due IS EMPTY AND deadline = today)' }],
      warnings: ['Unsupported Todoist filter token "due before: May 5"'],
    });
    expect(translateTodoistFilter('(today')).toEqual({ panels: [{ source: '(today', tql: null }], warnings: ['Unbalanced parentheses in the Todoist filter'] });
    expect(translateTodoistFilter('today &')).toEqual({ panels: [{ source: 'today &', tql: null }], warnings: ['Cannot parse the Todoist filter panel "today &"'] });
    expect(translateTodoistFilter('p1 )(')).toMatchObject({ panels: [{ tql: null }] });
  });
});
