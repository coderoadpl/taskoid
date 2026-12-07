type Node =
  | { kind: 'atom'; tql: string; compound: boolean }
  | { kind: 'not'; node: Node }
  | { kind: 'and' | 'or'; nodes: Node[] };

type Token = { kind: '(' | ')' | '&' | '|' | '!' } | { kind: 'atom'; text: string };

export interface TodoistFilterPanel { source: string; tql: string | null }
export interface TodoistFilterTranslation { panels: TodoistFilterPanel[]; warnings: string[] }

const quote = (value: string) => `"${value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"')}"`;
const atom = (tql: string, compound = false): Node => ({ kind: 'atom', tql, compound });

const relativeDays: Record<string, string> = {
  overdue: 'due = overdue', 'no date': 'due IS EMPTY', 'no due date': 'due IS EMPTY', tomorrow: 'due = tomorrow', yesterday: 'due = yesterday',
  'next 7 days': 'due = next7d', '7 days': 'due = next7d', 'no deadline': 'deadline IS EMPTY', 'no labels': 'label IS EMPTY',
  subtask: 'is_subtask = true', recurring: 'recurring = true', 'assigned to: me': 'assignee = me()', 'assigned to:me': 'assignee = me()',
};

const translateAtom = (text: string): Node | null => {
  const lower = text.toLowerCase();
  if (lower === 'today') return atom('due = today OR (due IS EMPTY AND deadline = today)', true);
  const known = relativeDays[lower];
  if (known !== undefined) return atom(known);
  const priority = /^p([1-4])$/u.exec(lower);
  if (priority) return atom(`priority = p${priority[1] ?? ''}`);
  if (text.startsWith('##') && text.length > 2) return atom(`project IN (projectTree(${quote(text.slice(2).trim())}))`);
  if (text.startsWith('#') && text.length > 1) return atom(`project = ${quote(text.slice(1).trim())}`);
  if ((text.startsWith('%') || text.startsWith('@')) && text.length > 1) return atom(`label = ${quote(text.slice(1).trim())}`);
  if (text.startsWith('/') && text.length > 1) return atom(`section = ${quote(text.slice(1).trim())}`);
  const search = /^search:\s*(.+)$/iu.exec(text);
  const words = search?.[1]?.trim().split(/\s+/u) ?? [];
  if (words.length > 0) return atom(words.map((word) => `title ~ ${quote(word)}`).join(' AND '), words.length > 1);
  return null;
};

const splitPanels = (query: string): string[] | null => {
  const panels: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < query.length; index++) {
    const char = query[index];
    if (char === '(') depth++;
    if (char === ')') depth--;
    if (depth < 0) return null;
    if (char === ',' && depth === 0) { panels.push(query.slice(start, index)); start = index + 1; }
  }
  if (depth !== 0) return null;
  panels.push(query.slice(start));
  return panels.map((panel) => panel.trim());
};

const tokenize = (panel: string): Token[] => {
  const tokens: Token[] = [];
  let text = '';
  const flush = () => { if (text.trim() !== '') tokens.push({ kind: 'atom', text: text.trim() }); text = ''; };
  for (const char of panel) {
    if (char === '(' || char === ')' || char === '&' || char === '|' || (char === '!' && text.trim() === '')) {
      flush();
      tokens.push({ kind: char });
    } else text += char;
  }
  flush();
  return tokens;
};

const parsePanel = (tokens: readonly Token[], unsupported: (text: string) => void): Node | null => {
  let position = 0;
  const peek = () => tokens[position]?.kind;
  const or = (): Node | null => {
    const nodes = [and()];
    while (peek() === '|') { position++; nodes.push(and()); }
    if (nodes.some((node) => node === null)) return null;
    return nodes.length === 1 ? nodes[0] ?? null : { kind: 'or', nodes: nodes.filter((node): node is Node => node !== null) };
  };
  const and = (): Node | null => {
    const nodes = [not()];
    while (peek() === '&') { position++; nodes.push(not()); }
    if (nodes.some((node) => node === null)) return null;
    return nodes.length === 1 ? nodes[0] ?? null : { kind: 'and', nodes: nodes.filter((node): node is Node => node !== null) };
  };
  const not = (): Node | null => {
    if (peek() === '!') {
      position++;
      const node = not();
      return node === null ? null : { kind: 'not', node };
    }
    return primary();
  };
  const primary = (): Node | null => {
    const token = tokens[position];
    if (token === undefined) return null;
    position++;
    if (token.kind === '(') {
      const node = or();
      if (peek() !== ')') return null;
      position++;
      return node;
    }
    if (token.kind !== 'atom') return null;
    const node = translateAtom(token.text);
    if (node === null) unsupported(token.text);
    return node;
  };
  const node = or();
  return position === tokens.length ? node : null;
};

const format = (node: Node): string => {
  switch (node.kind) {
    case 'atom': return node.tql;
    case 'not': return `NOT ${node.node.kind === 'atom' && !node.node.compound ? format(node.node) : `(${format(node.node)})`}`;
    case 'and': return node.nodes.map((child) => child.kind === 'or' || (child.kind === 'atom' && child.compound) ? `(${format(child)})` : format(child)).join(' AND ');
    case 'or': return node.nodes.map(format).join(' OR ');
  }
};

export const translateTodoistFilter = (query: string): TodoistFilterTranslation => {
  const warnings: string[] = [];
  const panels = splitPanels(query);
  if (panels === null) return { panels: [{ source: query, tql: null }], warnings: ['Unbalanced parentheses in the Todoist filter'] };
  return {
    panels: panels.map((source) => {
      const unsupported: string[] = [];
      const node = source === '' ? null : parsePanel(tokenize(source), (text) => { unsupported.push(text); });
      for (const text of unsupported) warnings.push(`Unsupported Todoist filter token "${text}"`);
      if (node === null && unsupported.length === 0) warnings.push(`Cannot parse the Todoist filter panel "${source}"`);
      return { source, tql: node === null ? null : format(node) };
    }),
    warnings,
  };
};
