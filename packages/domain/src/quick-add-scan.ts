export type ScanKind = 'space' | 'word' | 'quoted' | 'url' | 'email' | 'escaped';
export interface ScanToken { kind: ScanKind; start: number; end: number; text: string }

const CLOSING_QUOTES: Readonly<Record<string, readonly string[]>> = { '"': ['"'], '„': ['”', '"'], '“': ['”'] };
const SIGILS = new Set(['#', '@', '%', '/']);
const URL_PATTERN = /^(?:https?:\/\/|www\.)\S+$/iu;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const isSpace = (char: string | undefined) => char !== undefined && /\s/u.test(char);

const closingIndex = (input: string, openAt: number): number => {
  const closers = CLOSING_QUOTES[input[openAt] ?? ''];
  if (!closers) return -1;
  let escaped = false;
  for (let index = openAt + 1; index < input.length; index++) {
    const char = input[index] ?? '';
    if (!escaped && closers.includes(char)) return index;
    escaped = !escaped && char === '\\';
  }
  return -1;
};
const chunkEnd = (input: string, from: number) => {
  let index = from;
  while (index < input.length && !isSpace(input[index])) index++;
  return index;
};

const nextToken = (input: string, start: number): ScanToken => {
  const char = input[start] ?? '';
  const token = (kind: ScanKind, end: number): ScanToken => ({ kind, start, end, text: input.slice(start, end) });
  if (isSpace(char)) {
    let end = start;
    while (isSpace(input[end])) end++;
    return token('space', end);
  }
  if (char === '\\' && start + 1 < input.length && !isSpace(input[start + 1])) return token('escaped', chunkEnd(input, start));
  const quoteClose = closingIndex(input, start);
  if (quoteClose > start + 1) return token('quoted', quoteClose + 1);
  if (SIGILS.has(char)) {
    const sigilClose = closingIndex(input, start + 1);
    if (sigilClose > start + 2) return token('word', sigilClose + 1);
  }
  if (char === '{') {
    const braceClose = input.indexOf('}', start + 1);
    if (braceClose > start + 1) return token('word', braceClose + 1);
  }
  const end = chunkEnd(input, start);
  const chunk = input.slice(start, end);
  return token(URL_PATTERN.test(chunk) ? 'url' : EMAIL_PATTERN.test(chunk) ? 'email' : 'word', end);
};

export const unescapeQuoted = (text: string) => text.replace(/\\([\\"”„“])/gu, '$1');

export const scanQuickAdd = (input: string): ScanToken[] => {
  const tokens: ScanToken[] = [];
  for (let start = 0; start < input.length;) {
    const token = nextToken(input, start);
    tokens.push(token);
    start = token.end;
  }
  return tokens;
};
