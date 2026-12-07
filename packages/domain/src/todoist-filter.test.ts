import { describe, expect, it } from 'vitest';
import { translateTodoistFilter } from './todoist-filter.js';

const tql = (query: string) => translateTodoistFilter(query).panels.map((panel) => panel.tql);

const FIELDS = new Set(('id ref title text status status.category project project.path section label priority due deadline start duration estimate.points '
  + 'estimate.minutes assignee assignee.kind assignee.agent created_by created_by.kind updated_by updated_by.kind created_at updated_at completed_at sprint '
  + 'epic epic.state parent is_subtask recurring blocked worklog.host worklog.active').split(' '));
const FUNCTIONS = new Set(['me', 'agent', 'human', 'currentSprint', 'projectTree', 'startOfWeek', 'endOfWeek']);
const TOKEN = /\s*(?:(?<string>"(?:\\.|[^"\\])*")|(?<op><=|>=|!=|[=:<>~(),&|![\]])|(?<relative>[+-]\d+[mhdwMy])|(?<date>\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?)|(?<number>-?\d+(?:\.\d+)?)|(?<ident>[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*))/uy;

const parsesAsTql = (query: string): boolean => {
  const tokens: { kind: string; text: string }[] = [];
  for (TOKEN.lastIndex = 0; TOKEN.lastIndex < query.trimEnd().length;) {
    const match = TOKEN.exec(query);
    const [kind, text] = Object.entries(match?.groups ?? {}).find(([, value]) => value !== undefined) ?? [];
    if (kind === undefined || text === undefined) return false;
    tokens.push({ kind, text });
  }
  let at = 0;
  const is = (text: string) => tokens[at]?.text === text;
  const take = (text: string) => { if (!is(text)) return false; at++; return true; };
  const kind = (expected: string) => { if (tokens[at]?.kind !== expected) return false; at++; return true; };
  const scalar = (inSet = false): boolean => {
    const token = tokens[at];
    if (token === undefined) return false;
    if (['string', 'number', 'date', 'relative'].includes(token.kind)) { at++; return true; }
    if (!kind('ident')) return false;
    if (!FUNCTIONS.has(token.text) || (token.text === 'projectTree' && !inSet)) return !is('(');
    if (!take('(')) return false;
    if (take(')')) return true;
    do { if (!scalar()) return false; } while (take(','));
    return take(')');
  };
  const field = () => (take('cf') ? take('[') && kind('string') && take(']') : FIELDS.has(tokens[at]?.text ?? '') && kind('ident'));
  const predicate = (): boolean => {
    if (kind('string')) return true;
    if (!field()) return false;
    if (take('IS')) { take('NOT'); return take('EMPTY'); }
    if (take('~')) return kind('string');
    take('NOT');
    if (take('IN')) {
      if (!take('(')) return false;
      do { if (!scalar(true)) return false; } while (take(','));
      return take(')');
    }
    return ['=', ':', '!=', '<', '<=', '>', '>='].some(take) && scalar();
  };
  const primary = (): boolean => (take('(') ? expression() && take(')') : predicate());
  const not = (): boolean => { while (take('NOT') || take('!')); return primary(); };
  const and = (): boolean => { if (!not()) return false; while (take('AND') || take('&')) if (!not()) return false; return true; };
  const expression = (): boolean => { if (!and()) return false; while (take('OR') || take('|')) if (!and()) return false; return true; };
  return expression() && at === tokens.length;
};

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
    expect(tql('##Clients & /Review & search: invoice')).toEqual(['project IN (projectTree("Clients")) AND section = "Review" AND title ~ "invoice"']);
    expect(tql('search: send  email | p1')).toEqual(['title ~ "send" AND title ~ "email" OR priority = p1']);
    expect(tql('!search: send email')).toEqual(['NOT (title ~ "send" AND title ~ "email")']);
  });

  it('emits only queries the TQL grammar of PRD §24.4 accepts', () => {
    expect(parsesAsTql('project IN (projectTree("Clients"), "Inbox")')).toBe(true);
    expect(parsesAsTql('project = projectTree("Clients")')).toBe(false);
    expect(parsesAsTql('title ~ invoice')).toBe(false);
    expect(parsesAsTql('folder = "x"')).toBe(false);
    const queries = ['today', 'overdue | no date', 'P1 & !p4', '(today | overdue) & p2', '!today', '#Home Lab & %waiting | @agent "x"', '##Clients & /Review & search: invoice',
      'search: send email & ##Work', '!search: a b', 'no labels & subtask & recurring & assigned to: me', 'next 7 days | tomorrow | no deadline'];
    for (const query of queries) {
      for (const panel of tql(query)) {
        expect(panel).not.toBeNull();
        expect(parsesAsTql(panel ?? ''), panel ?? query).toBe(true);
      }
    }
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
