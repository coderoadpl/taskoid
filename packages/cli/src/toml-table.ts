import { err, ok, type Result } from '@taskoid/domain';

class TomlSyntaxError extends Error {}

interface Header { kind: 'header'; array: boolean; path: string[]; lineEnd: number }
interface KeyValue { kind: 'kv'; table: string[]; key: string[]; valueStart: number; valueEnd: number; lineEnd: number }
type Statement = Header | KeyValue;

const BARE_KEY = /[A-Za-z0-9_-]/u;
const SCALAR_CHAR = /[A-Za-z0-9_:.+-]/u;
const SCALAR = new RegExp([
  '^(?:true|false',
  '|[+-]?(?:inf|nan)',
  '|[+-]?(?:0|[1-9](?:_?\\d)*)(?:\\.\\d(?:_?\\d)*)?(?:[eE][+-]?\\d(?:_?\\d)*)?',
  '|0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*',
  '|\\d{4}-\\d{2}-\\d{2}(?:[Tt ]\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?(?:[Zz]|[+-]\\d{2}:\\d{2})?)?',
  '|\\d{2}:\\d{2}(?::\\d{2}(?:\\.\\d+)?)?)$',
].join(''), 'u');

class Scanner {
  index = 0;
  constructor(readonly text: string) {}

  fail(message: string): never {
    const line = this.text.slice(0, this.index).split('\n').length;
    throw new TomlSyntaxError(`line ${String(line)}: ${message}`);
  }
  peek(offset = 0): string { return this.text[this.index + offset] ?? ''; }
  startsWith(token: string): boolean { return this.text.startsWith(token, this.index); }
  atEnd(): boolean { return this.index >= this.text.length; }

  spaces(): void {
    while (this.peek() === ' ' || this.peek() === '\t') this.index += 1;
  }
  comment(): void {
    if (this.peek() !== '#') return;
    while (!this.atEnd() && this.peek() !== '\n' && !this.startsWith('\r\n')) this.index += 1;
  }
  newline(): boolean {
    if (this.peek() === '\n') this.index += 1;
    else if (this.startsWith('\r\n')) this.index += 2;
    else return false;
    return true;
  }
  endOfLine(): number {
    this.spaces();
    this.comment();
    if (this.atEnd()) return this.index;
    if (!this.newline()) this.fail('expected the end of the line');
    return this.index;
  }
  gap(): void {
    for (;;) {
      this.spaces();
      this.comment();
      if (!this.newline()) return;
    }
  }

  basicString(): string {
    this.index += 1;
    let value = '';
    for (;;) {
      const char = this.peek();
      if (char === '' || char === '\n' || char === '\r') this.fail('unterminated string');
      this.index += 1;
      if (char === '"') return value;
      if (char === '\\') {
        value += this.peek();
        this.index += 1;
      } else value += char;
    }
  }
  literalString(): string {
    this.index += 1;
    const end = this.text.indexOf("'", this.index);
    const line = this.text.slice(this.index, end);
    if (end === -1 || line.includes('\n')) this.fail('unterminated string');
    this.index = end + 1;
    return line;
  }
  multiline(quote: '"""' | "'''"): void {
    this.index += 3;
    for (;;) {
      if (this.atEnd()) this.fail('unterminated multi-line string');
      if (quote === '"""' && this.peek() === '\\') {
        this.index += 2;
        continue;
      }
      if (this.startsWith(quote)) {
        this.index += 3;
        let extra = 0;
        while (extra < 2 && this.peek() === quote[0]) {
          this.index += 1;
          extra += 1;
        }
        return;
      }
      this.index += 1;
    }
  }

  keyPart(): string {
    if (this.peek() === '"') return this.basicString();
    if (this.peek() === "'") return this.literalString();
    const start = this.index;
    while (BARE_KEY.test(this.peek())) this.index += 1;
    if (start === this.index) this.fail('expected a key');
    return this.text.slice(start, this.index);
  }
  key(): string[] {
    const parts = [this.keyPart()];
    for (;;) {
      this.spaces();
      if (this.peek() !== '.') return parts;
      this.index += 1;
      this.spaces();
      parts.push(this.keyPart());
    }
  }

  value(): void {
    if (this.startsWith('"""')) return this.multiline('"""');
    if (this.startsWith("'''")) return this.multiline("'''");
    if (this.peek() === '"') {
      this.basicString();
      return;
    }
    if (this.peek() === "'") {
      this.literalString();
      return;
    }
    if (this.peek() === '[') return this.array();
    if (this.peek() === '{') return this.inlineTable();
    this.scalar();
  }
  scalar(): void {
    const start = this.index;
    while (SCALAR_CHAR.test(this.peek())) this.index += 1;
    if (/^\d{4}-\d{2}-\d{2}$/u.test(this.text.slice(start, this.index)) && this.peek() === ' ' && /^\d{2}:/u.test(this.text.slice(this.index + 1, this.index + 4))) {
      this.index += 1;
      while (SCALAR_CHAR.test(this.peek())) this.index += 1;
    }
    if (!SCALAR.test(this.text.slice(start, this.index))) {
      this.index = start;
      this.fail('expected a value');
    }
  }
  array(): void {
    this.index += 1;
    for (;;) {
      this.gap();
      if (this.peek() === ']') {
        this.index += 1;
        return;
      }
      this.value();
      this.gap();
      if (this.peek() === ',') this.index += 1;
      else if (this.peek() !== ']') this.fail('expected , or ] in an array');
    }
  }
  inlineTable(): void {
    this.index += 1;
    for (;;) {
      this.gap();
      if (this.peek() === '}') {
        this.index += 1;
        return;
      }
      this.key();
      this.spaces();
      if (this.peek() !== '=') this.fail('expected = in an inline table');
      this.index += 1;
      this.spaces();
      this.value();
      this.gap();
      if (this.peek() === ',') this.index += 1;
      else if (this.peek() !== '}') this.fail('expected , or } in an inline table');
    }
  }

  statements(): Statement[] {
    const found: Statement[] = [];
    let table: string[] = [];
    if (this.peek() === '﻿') this.index += 1;
    while (!this.atEnd()) {
      this.spaces();
      this.comment();
      if (this.newline() || this.atEnd()) continue;
      if (this.peek() === '[') {
        const array = this.startsWith('[[');
        this.index += array ? 2 : 1;
        this.spaces();
        const path = this.key();
        if (!this.startsWith(array ? ']]' : ']')) this.fail('expected the end of a table header');
        this.index += array ? 2 : 1;
        found.push({ kind: 'header', array, path, lineEnd: this.endOfLine() });
        table = path;
        continue;
      }
      const key = this.key();
      if (this.peek() !== '=') this.fail('expected =');
      this.index += 1;
      this.spaces();
      const valueStart = this.index;
      this.value();
      const valueEnd = this.index;
      found.push({ kind: 'kv', table, key, valueStart, valueEnd, lineEnd: this.endOfLine() });
    }
    return found;
  }
}

const startsWithPath = (path: readonly string[], prefix: readonly string[]) => prefix.every((part, index) => path[index] === part);
const samePath = (left: readonly string[], right: readonly string[]) => left.length === right.length && startsWithPath(left, right);
const tomlKey = (part: string) => (/^[A-Za-z0-9_-]+$/u.test(part) ? part : JSON.stringify(part));

export const upsertTomlTable = (text: string, table: readonly string[], entries: readonly (readonly [string, string])[]): Result<string, string> => {
  let statements: Statement[];
  try {
    statements = new Scanner(text).statements();
  } catch (error) {
    if (error instanceof TomlSyntaxError) return err(`config.toml is not valid TOML (${error.message})`);
    throw error;
  }
  const name = `[${table.map(tomlKey).join('.')}]`;
  const headers = statements.flatMap((statement) => (statement.kind === 'header' && samePath(statement.path, table) ? [statement] : []));
  const arrayHeader = statements.some((statement) => statement.kind === 'header' && statement.array && startsWithPath(table, statement.path));
  if (arrayHeader) return err(`config.toml declares ${name} or a parent as an array of tables`);
  if (headers.length > 1) return err(`config.toml declares ${name} more than once`);
  const elsewhere = statements.some((statement) => statement.kind === 'kv' && !startsWithPath(statement.table, table)
    && (startsWithPath(table, [...statement.table, ...statement.key]) || startsWithPath([...statement.table, ...statement.key], table)));
  if (elsewhere) return err(`config.toml defines ${name} outside its own table`);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const line = ([key, value]: readonly [string, string]) => `${tomlKey(key)} = ${value}${eol}`;
  const header = headers[0];
  if (header === undefined) {
    const separator = text === '' || text === '﻿' ? '' : text.endsWith('\n') ? eol : `${eol}${eol}`;
    return ok(`${text}${separator}${name}${eol}${entries.map(line).join('')}`);
  }
  const start = statements.indexOf(header);
  const next = statements.findIndex((statement, index) => index > start && statement.kind === 'header');
  const own = statements.slice(start + 1, next === -1 ? undefined : next).flatMap((statement) => (statement.kind === 'kv' ? [statement] : []));
  const edits: { at: number; end: number; text: string }[] = [];
  const missing: (readonly [string, string])[] = [];
  for (const entry of entries) {
    const matches = own.filter((statement) => samePath(statement.key, [entry[0]]));
    if (matches.length > 1) return err(`config.toml sets ${entry[0]} twice in ${name}`);
    const [match] = matches;
    if (match === undefined) missing.push(entry);
    else if (text.slice(match.valueStart, match.valueEnd) !== entry[1]) edits.push({ at: match.valueStart, end: match.valueEnd, text: entry[1] });
  }
  if (missing.length > 0) {
    const anchor = own.at(-1)?.lineEnd ?? header.lineEnd;
    const lead = anchor === text.length && !text.endsWith('\n') ? eol : '';
    edits.push({ at: anchor, end: anchor, text: `${lead}${missing.map(line).join('')}` });
  }
  return ok(edits.sort((left, right) => right.at - left.at)
    .reduce((current, edit) => `${current.slice(0, edit.at)}${edit.text}${current.slice(edit.end)}`, text));
};
