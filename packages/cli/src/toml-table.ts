import { err, ok, type Result } from '@taskoid/domain';

class TomlSyntaxError extends Error {}

type Shape = { kind: 'scalar' } | { kind: 'array'; items: Shape[] } | { kind: 'inline'; entries: { key: string[]; shape: Shape }[] };
interface Header { kind: 'header'; array: boolean; path: string[]; at: number; lineEnd: number }
interface KeyValue { kind: 'kv'; table: string[]; key: string[]; shape: Shape; at: number; valueStart: number; valueEnd: number; lineEnd: number }
type Statement = Header | KeyValue;

const SCALAR_SHAPE: Shape = { kind: 'scalar' };
const BARE_KEY = /[A-Za-z0-9_-]/u;
const SCALAR_CHAR = /[A-Za-z0-9_:.+-]/u;
const SCALAR = new RegExp([
  '^(?:true|false',
  '|[+-]?(?:inf|nan)',
  '|[+-]?(?:0|[1-9](?:_?\\d)*)(?:\\.\\d(?:_?\\d)*)?(?:[eE][+-]?\\d(?:_?\\d)*)?',
  '|0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*',
  '|\\d{4}-\\d{2}-\\d{2}(?:[Tt ]\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:[Zz]|[+-]\\d{2}:\\d{2})?)?',
  '|\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?)$',
].join(''), 'u');
const ESCAPES = new Map([['b', '\b'], ['t', '\t'], ['n', '\n'], ['f', '\f'], ['r', '\r'], ['"', '"'], ['\\', '\\']]);
const HEX = /^[0-9A-Fa-f]+$/u;
const MAX_CODE_POINT = 0x10ffff;
const SURROGATE_FIRST = 0xd800;
const SURROGATE_LAST = 0xdfff;
const TAB = 0x09;
const DELETE = 0x7f;
const SPACE = 0x20;

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?([Zz]|[+-]\d{2}:\d{2})?)?$/u;
const LOCAL_TIME = /^(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/u;
const OFFSET = /^([+-])(\d{2}):(\d{2})$/u;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const LAST_HOUR = 23;
const LAST_MINUTE = 59;
const LAST_SECOND = 60;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const LAST_MINUTE_OF_DAY = LAST_HOUR * MINUTES_PER_HOUR + LAST_MINUTE;

const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const daysIn = (year: number, month: number): number => (month === 2 && isLeapYear(year) ? 29 : DAYS_IN_MONTH[month - 1] ?? 0);
const within = (text: string | undefined, last: number, first = 0): boolean => {
  const value = Number(text);
  return value >= first && value <= last;
};
const clockInRange = (hour: string | undefined, minute: string | undefined, second: string | undefined): boolean =>
  within(hour, LAST_HOUR) && within(minute, LAST_MINUTE) && within(second, LAST_SECOND);
const offsetMinutes = (offset: string): number | null => {
  if (offset === 'Z' || offset === 'z') return 0;
  const parts = OFFSET.exec(offset);
  if (parts === null || !within(parts[2], LAST_HOUR) || !within(parts[3], LAST_MINUTE)) return null;
  return (parts[1] === '-' ? -1 : 1) * (Number(parts[2]) * MINUTES_PER_HOUR + Number(parts[3]));
};
const isLeapSecond = (date: { year: number; month: number; day: number }, minuteOfDay: number, offset: number): boolean => {
  const utc = minuteOfDay - offset;
  const shift = utc < 0 ? -1 : utc >= MINUTES_PER_DAY ? 1 : 0;
  if (utc - shift * MINUTES_PER_DAY !== LAST_MINUTE_OF_DAY) return false;
  return shift < 0 ? date.day === 1 : date.day + shift === daysIn(date.year, date.month);
};
const inRange = (scalar: string): boolean => {
  const local = LOCAL_TIME.exec(scalar);
  if (local !== null) return clockInRange(local[1], local[2], local[3]) && Number(local[3]) < LAST_SECOND;
  const parts = DATE_TIME.exec(scalar);
  if (parts === null) return true;
  const [, yearText, monthText, dayText, hour, minute, second, offsetText] = parts;
  const date = { year: Number(yearText), month: Number(monthText), day: Number(dayText) };
  if (!within(monthText, 12, 1) || !within(dayText, daysIn(date.year, date.month), 1)) return false;
  if (hour === undefined) return true;
  if (!clockInRange(hour, minute, second)) return false;
  const offset = offsetText === undefined ? null : offsetMinutes(offsetText);
  if (offsetText !== undefined && offset === null) return false;
  if (Number(second) < LAST_SECOND) return true;
  return offset !== null && isLeapSecond(date, Number(hour) * MINUTES_PER_HOUR + Number(minute), offset);
};

const isControl = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0;
  return (code < SPACE && code !== TAB) || code === DELETE;
};
const lineOf = (text: string, index: number): number => text.slice(0, index).split('\n').length;

class Scanner {
  index = 0;
  constructor(readonly text: string) {}

  fail(message: string): never {
    throw new TomlSyntaxError(`line ${String(lineOf(this.text, this.index))}: ${message}`);
  }
  peek(offset = 0): string { return this.text[this.index + offset] ?? ''; }
  startsWith(token: string): boolean { return this.text.startsWith(token, this.index); }
  atEnd(): boolean { return this.index >= this.text.length; }

  spaces(): void {
    while (this.peek() === ' ' || this.peek() === '\t') this.index += 1;
  }
  comment(): void {
    if (this.peek() !== '#') return;
    this.index += 1;
    while (!this.atEnd() && this.peek() !== '\n' && !this.startsWith('\r\n')) {
      if (isControl(this.peek())) this.fail('control character in a comment');
      this.index += 1;
    }
  }
  newline(): boolean {
    if (this.peek() === '\n') this.index += 1;
    else if (this.startsWith('\r\n')) this.index += 2;
    else if (this.peek() === '\r') this.fail('bare carriage return');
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

  escape(): string {
    const code = this.peek(1);
    const simple = ESCAPES.get(code);
    if (simple !== undefined) {
      this.index += 2;
      return simple;
    }
    if (code !== 'u' && code !== 'U') this.fail(code === '' ? 'unterminated string' : 'invalid escape sequence');
    const length = code === 'u' ? 4 : 8;
    const hex = this.text.slice(this.index + 2, this.index + 2 + length);
    if (hex.length !== length || !HEX.test(hex)) this.fail('truncated unicode escape');
    const point = Number.parseInt(hex, 16);
    if (point > MAX_CODE_POINT || (point >= SURROGATE_FIRST && point <= SURROGATE_LAST)) this.fail('unicode escape is not a scalar value');
    this.index += 2 + length;
    return String.fromCodePoint(point);
  }
  plain(): string {
    const char = this.peek();
    if (isControl(char)) this.fail('control character in a string');
    this.index += 1;
    return char;
  }
  basicString(): string {
    this.index += 1;
    let value = '';
    for (;;) {
      const char = this.peek();
      if (char === '' || char === '\n' || char === '\r') this.fail('unterminated string');
      if (char === '"') {
        this.index += 1;
        return value;
      }
      value += char === '\\' ? this.escape() : this.plain();
    }
  }
  literalString(): string {
    this.index += 1;
    let value = '';
    for (;;) {
      const char = this.peek();
      if (char === '' || char === '\n' || char === '\r') this.fail('unterminated string');
      if (char === "'") {
        this.index += 1;
        return value;
      }
      value += this.plain();
    }
  }
  multilineNewline(): boolean {
    if (this.peek() === '\r' && !this.startsWith('\r\n')) this.fail('bare carriage return in a string');
    return this.newline();
  }
  lineEndingBackslash(): boolean {
    let probe = this.index + 1;
    while (this.text[probe] === ' ' || this.text[probe] === '\t') probe += 1;
    if (this.text[probe] !== '\n' && !this.text.startsWith('\r\n', probe)) return false;
    this.index = probe;
    for (;;) {
      this.spaces();
      if (!this.multilineNewline()) return true;
    }
  }
  multiline(quote: '"""' | "'''"): void {
    this.index += 3;
    this.multilineNewline();
    for (;;) {
      if (this.atEnd()) this.fail('unterminated multi-line string');
      if (this.startsWith(quote)) {
        this.index += 3;
        let extra = 0;
        while (extra < 2 && this.peek() === quote[0]) {
          this.index += 1;
          extra += 1;
        }
        return;
      }
      if (this.multilineNewline()) continue;
      if (quote === '"""' && this.peek() === '\\') {
        if (!this.lineEndingBackslash()) this.escape();
        continue;
      }
      this.plain();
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

  value(): Shape {
    if (this.startsWith('"""')) {
      this.multiline('"""');
      return SCALAR_SHAPE;
    }
    if (this.startsWith("'''")) {
      this.multiline("'''");
      return SCALAR_SHAPE;
    }
    if (this.peek() === '"') {
      this.basicString();
      return SCALAR_SHAPE;
    }
    if (this.peek() === "'") {
      this.literalString();
      return SCALAR_SHAPE;
    }
    if (this.peek() === '[') return this.array();
    if (this.peek() === '{') return this.inlineTable();
    this.scalar();
    return SCALAR_SHAPE;
  }
  scalar(): void {
    const start = this.index;
    while (SCALAR_CHAR.test(this.peek())) this.index += 1;
    if (/^\d{4}-\d{2}-\d{2}$/u.test(this.text.slice(start, this.index)) && this.peek() === ' ' && /^\d{2}:/u.test(this.text.slice(this.index + 1, this.index + 4))) {
      this.index += 1;
      while (SCALAR_CHAR.test(this.peek())) this.index += 1;
    }
    const scalar = this.text.slice(start, this.index);
    if (!SCALAR.test(scalar)) {
      this.index = start;
      this.fail('expected a value');
    }
    if (!inRange(scalar)) {
      this.index = start;
      this.fail('date or time out of range');
    }
  }
  array(): Shape {
    this.index += 1;
    const items: Shape[] = [];
    for (;;) {
      this.gap();
      if (this.peek() === ']') {
        this.index += 1;
        return { kind: 'array', items };
      }
      items.push(this.value());
      this.gap();
      if (this.peek() === ',') this.index += 1;
      else if (this.peek() !== ']') this.fail('expected , or ] in an array');
    }
  }
  inlineSpaces(): void {
    this.spaces();
    if (this.peek() === '\n' || this.peek() === '\r' || this.peek() === '#') this.fail('an inline table must stay on one line');
  }
  inlineTable(): Shape {
    this.index += 1;
    const entries: { key: string[]; shape: Shape }[] = [];
    this.inlineSpaces();
    if (this.peek() === '}') {
      this.index += 1;
      return { kind: 'inline', entries };
    }
    for (;;) {
      this.inlineSpaces();
      if (this.peek() === '}') this.fail('trailing comma in an inline table');
      const key = this.key();
      this.inlineSpaces();
      if (this.peek() !== '=') this.fail('expected = in an inline table');
      this.index += 1;
      this.inlineSpaces();
      entries.push({ key, shape: this.value() });
      this.inlineSpaces();
      if (this.peek() === '}') {
        this.index += 1;
        return { kind: 'inline', entries };
      }
      if (this.peek() !== ',') this.fail('expected , or } in an inline table');
      this.index += 1;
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
      const at = this.index;
      if (this.peek() === '[') {
        const array = this.startsWith('[[');
        this.index += array ? 2 : 1;
        this.spaces();
        const path = this.key();
        if (!this.startsWith(array ? ']]' : ']')) this.fail('expected the end of a table header');
        this.index += array ? 2 : 1;
        found.push({ kind: 'header', array, path, at, lineEnd: this.endOfLine() });
        table = path;
        continue;
      }
      const key = this.key();
      if (this.peek() !== '=') this.fail('expected =');
      this.index += 1;
      this.spaces();
      const valueStart = this.index;
      const shape = this.value();
      const valueEnd = this.index;
      found.push({ kind: 'kv', table, key, shape, at, valueStart, valueEnd, lineEnd: this.endOfLine() });
    }
    return found;
  }
}

interface TableNode { kind: 'table'; children: Map<string, TomlNode>; explicit: boolean; dotted: boolean; frozen: boolean }
type TomlNode = TableNode | { kind: 'tables'; items: TableNode[] } | { kind: 'value' };

class TomlSemanticError extends Error {}

const newTable = (flags: Partial<Pick<TableNode, 'explicit' | 'dotted'>> = {}): TableNode =>
  ({ kind: 'table', children: new Map(), explicit: false, dotted: false, frozen: false, ...flags });
const dottedName = (path: readonly string[]): string => path.map((part) => (/^[A-Za-z0-9_-]+$/u.test(part) ? part : JSON.stringify(part))).join('.');

const descend = (table: TableNode, part: string, path: readonly string[]): TableNode => {
  const child = table.children.get(part);
  if (child === undefined) {
    const created = newTable();
    table.children.set(part, created);
    return created;
  }
  if (child.kind === 'table' && !child.frozen) return child;
  const last = child.kind === 'tables' ? child.items.at(-1) : undefined;
  if (last !== undefined) return last;
  throw new TomlSemanticError(`${dottedName(path)} is already defined as a value`);
};

const assign = (table: TableNode, key: readonly string[], shape: Shape, prefix: readonly string[]): void => {
  let current = table;
  for (const [index, part] of key.slice(0, -1).entries()) {
    const child = current.children.get(part);
    if (child === undefined) {
      const created = newTable({ dotted: true });
      current.children.set(part, created);
      current = created;
    } else if (child.kind === 'table' && !child.frozen && !child.explicit) {
      child.dotted = true;
      current = child;
    } else {
      throw new TomlSemanticError(`${dottedName([...prefix, ...key.slice(0, index + 1)])} is already defined`);
    }
  }
  const last = key.at(-1) ?? '';
  if (current.children.has(last)) throw new TomlSemanticError(`duplicate key ${dottedName([...prefix, ...key])}`);
  current.children.set(last, materialize(shape, [...prefix, ...key]));
};

const materialize = (shape: Shape, path: readonly string[]): TomlNode => {
  if (shape.kind === 'inline') {
    const table = newTable({ explicit: true });
    for (const entry of shape.entries) assign(table, entry.key, entry.shape, path);
    table.frozen = true;
    return table;
  }
  if (shape.kind === 'array') for (const item of shape.items) materialize(item, path);
  return { kind: 'value' };
};

const openTable = (root: TableNode, header: Header): TableNode => {
  let current = root;
  for (const [index, part] of header.path.slice(0, -1).entries()) current = descend(current, part, header.path.slice(0, index + 1));
  const last = header.path.at(-1) ?? '';
  const existing = current.children.get(last);
  const name = dottedName(header.path);
  if (header.array) {
    const item = newTable({ explicit: true });
    if (existing === undefined) current.children.set(last, { kind: 'tables', items: [item] });
    else if (existing.kind === 'tables') existing.items.push(item);
    else throw new TomlSemanticError(`[[${name}]] redefines an existing ${existing.kind === 'value' ? 'value' : 'table'}`);
    return item;
  }
  if (existing === undefined) {
    const created = newTable({ explicit: true });
    current.children.set(last, created);
    return created;
  }
  if (existing.kind === 'table' && !existing.explicit && !existing.dotted && !existing.frozen) {
    existing.explicit = true;
    return existing;
  }
  throw new TomlSemanticError(`[${name}] is defined more than once`);
};

const semanticError = (text: string, statements: readonly Statement[]): string | null => {
  const root = newTable({ explicit: true });
  let current = root;
  let path: readonly string[] = [];
  for (const statement of statements) {
    try {
      if (statement.kind === 'header') {
        current = openTable(root, statement);
        path = statement.path;
      } else {
        assign(current, statement.key, statement.shape, path);
      }
    } catch (error) {
      if (error instanceof TomlSemanticError) return `line ${String(lineOf(text, statement.at))}: ${error.message}`;
      throw error;
    }
  }
  return null;
};

const parse = (text: string): Result<Statement[], string> => {
  try {
    return ok(new Scanner(text).statements());
  } catch (error) {
    if (error instanceof TomlSyntaxError) return err(error.message);
    throw error;
  }
};

const startsWithPath = (path: readonly string[], prefix: readonly string[]) => prefix.every((part, index) => path[index] === part);
const samePath = (left: readonly string[], right: readonly string[]) => left.length === right.length && startsWithPath(left, right);
const tomlKey = (part: string) => (/^[A-Za-z0-9_-]+$/u.test(part) ? part : JSON.stringify(part));

export const upsertTomlTable = (text: string, table: readonly string[], entries: readonly (readonly [string, string])[]): Result<string, string> => {
  const parsed = parse(text);
  if (!parsed.ok) return err(`config.toml is not valid TOML (${parsed.error})`);
  const statements = parsed.value;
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
  const edits: { at: number; end: number; text: string }[] = [];
  if (header === undefined) {
    const separator = text === '' || text === '﻿' ? '' : text.endsWith('\n') ? eol : `${eol}${eol}`;
    edits.push({ at: text.length, end: text.length, text: `${separator}${name}${eol}${entries.map(line).join('')}` });
  } else {
    const start = statements.indexOf(header);
    const next = statements.findIndex((statement, index) => index > start && statement.kind === 'header');
    const own = statements.slice(start + 1, next === -1 ? undefined : next).flatMap((statement) => (statement.kind === 'kv' ? [statement] : []));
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
  }
  const invalid = semanticError(text, statements);
  if (invalid !== null) return err(`config.toml is not valid TOML (${invalid})`);
  const output = edits.sort((left, right) => right.at - left.at)
    .reduce((current, edit) => `${current.slice(0, edit.at)}${edit.text}${current.slice(edit.end)}`, text);
  const reparsed = parse(output);
  const broken = reparsed.ok ? semanticError(output, reparsed.value) : reparsed.error;
  if (broken !== null) return err(`config.toml would not stay valid TOML after the edit (${broken})`);
  return ok(output);
};
