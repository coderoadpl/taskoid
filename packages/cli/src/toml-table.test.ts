import { describe, expect, it } from 'vitest';

import { upsertTomlTable } from './toml-table.js';

const TABLE = ['mcp_servers', 'taskoid'];
const ENTRIES = [['command', '"taskoid"'], ['args', '["mcp"]']] as const;

const upsert = (text: string) => upsertTomlTable(text, TABLE, ENTRIES);
const value = (text: string): string => {
  const result = upsert(text);
  if (!result.ok) throw new Error(result.error);
  return result.value;
};

describe('upsertTomlTable', () => {
  it('writes the table into an empty file', () => {
    expect(value('')).toBe('[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\n');
  });

  it('appends the table after the existing content, keeping comments and other servers byte for byte', () => {
    const text = [
      '# my codex config',
      'model = "gpt-6.2-sol" # inline comment',
      '',
      '[mcp_servers.t3-code]',
      'command = "t3"',
      'args = [',
      '  "mcp", # multi-line array',
      ']',
      'env = { T3 = "1", nested = { a = [1, 2] } }',
      "notes = '''",
      '[mcp_servers.taskoid]',
      "'''",
      '',
    ].join('\n');
    expect(value(text)).toBe(`${text}\n[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\n`);
  });

  it('separates an appended table from a file without a trailing newline', () => {
    expect(value('model = "x"')).toBe('model = "x"\n\n[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\n');
  });

  it('replaces only the values that differ and adds the missing keys after the last one', () => {
    const text = '[mcp_servers.taskoid] # ours\ncommand = "old"   # keep me\nenabled = true\n\n[other]\nx = 1\n';
    expect(value(text)).toBe('[mcp_servers.taskoid] # ours\ncommand = "taskoid"   # keep me\nenabled = true\nargs = ["mcp"]\n\n[other]\nx = 1\n');
  });

  it('returns the text unchanged when the table already matches', () => {
    const text = '[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\n';
    expect(value(text)).toBe(text);
  });

  it('keeps CRLF line endings and a missing final newline', () => {
    expect(value('[mcp_servers.taskoid]\r\ncommand = "taskoid"')).toBe('[mcp_servers.taskoid]\r\ncommand = "taskoid"\r\nargs = ["mcp"]\r\n');
  });

  it('accepts quoted keys, literal strings, dates and numbers', () => {
    const text = "[\"mcp_servers\" . 'other']\nwhen = 2026-12-07T10:00:00Z\nday = 2026-12-07 10:00:00\nn = 1_000\nf = -1.5e3\nh = 0xFF\nraw = 'C:\\path'\ns = \"a \\\" b\"\n";
    expect(value(text).startsWith(text)).toBe(true);
  });

  it('fails closed on invalid TOML', () => {
    for (const text of ['[mcp_servers.taskoid\n', 'key = \n', 'key = "open\n', 'key = [1, 2\n', 'a = 1 b = 2\n', 'x = nope\n', "s = '''never closed\n"]) {
      const result = upsert(text);
      expect(result.ok, text).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/^config\.toml is not valid TOML \(line \d+:/u);
    }
  });

  it('refuses tables it cannot edit safely', () => {
    expect(upsert('[mcp_servers.taskoid]\n[mcp_servers.taskoid]\n')).toEqual({ ok: false, error: 'config.toml declares [mcp_servers.taskoid] more than once' });
    expect(upsert('[[mcp_servers]]\nname = "x"\n')).toEqual({ ok: false, error: 'config.toml declares [mcp_servers.taskoid] or a parent as an array of tables' });
    expect(upsert('mcp_servers.taskoid.command = "x"\n')).toEqual({ ok: false, error: 'config.toml defines [mcp_servers.taskoid] outside its own table' });
    expect(upsert('[mcp_servers]\ntaskoid = { command = "x" }\n')).toEqual({ ok: false, error: 'config.toml defines [mcp_servers.taskoid] outside its own table' });
    expect(upsert('[mcp_servers.taskoid]\ncommand = "a"\ncommand = "b"\n')).toEqual({ ok: false, error: 'config.toml sets command twice in [mcp_servers.taskoid]' });
  });

  it('finds the table under a Unicode-escaped key and edits it in place', () => {
    for (const quoted of ['"\\u0074askoid"', '"\\U00000074askoid"']) {
      const text = `# keep\n[mcp_servers.${quoted}] # ours\ncommand = "old" # keep too\n`;
      expect(value(text)).toBe(`# keep\n[mcp_servers.${quoted}] # ours\ncommand = "taskoid" # keep too\nargs = ["mcp"]\n`);
    }
    expect(upsert('[mcp_servers.taskoid]\n[mcp_servers."\\u0074askoid"]\n')).toEqual({ ok: false, error: 'config.toml declares [mcp_servers.taskoid] more than once' });
  });

  it('decodes every basic escape and keeps multi-line strings with line-ending backslashes', () => {
    const text = [
      's = "\\b\\t\\n\\f\\r\\"\\\\ \\u00e9 \\U0001F600"',
      'tab = "a\tb"',
      'm = """',
      'one \\',
      '   two \\  ',
      '  three \\u0041"" """',
      "lit = '''",
      "raw \\ ''",
      "'''",
      '',
    ].join('\n');
    expect(value(text).startsWith(text)).toBe(true);
  });

  it('fails closed on invalid escapes, surrogates and control characters', () => {
    const invalid = [
      's = "\\x41"\n', 's = "\\e"\n', 's = "\\u00"\n', 's = "\\U0000004"\n', 's = "\\uZZZZ"\n', 's = "\\uD800"\n', 's = "\\U0000DFFF"\n',
      's = "\\U00110000"\n', 's = "a\\', 's = "a\u0001b"\n', "s = 'a\u007fb'\n", 's = """a\u0000"""\n', "s = '''a\u0002'''\n",
      's = """a\\ b"""\n', 's = """a\\q"""\n', 's = """a\rb"""\n', 's = "\\uDFFF"\n', '["\\uD83D"]\n',
    ];
    for (const text of invalid) {
      const result = upsert(text);
      expect(result.ok, JSON.stringify(text)).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/^config\.toml is not valid TOML \(line \d+:/u);
    }
  });

  it('fails closed on duplicate keys, tables and redefinitions anywhere in the file', () => {
    const invalid = [
      'a = 1\na = 2\n',
      'a = 1\n"\\u0061" = 2\n',
      '[other]\nx = 1\n[other]\ny = 2\n',
      '[other]\nx = 1\n["\\u006fther"]\n',
      'a = { b = 1, b = 2 }\n',
      'a = { b = 1 }\na.c = 2\n',
      'a = { b = 1 }\n[a.c]\n',
      'a = 1\n[a]\n',
      'a = [{ x = 1, x = 2 }]\n',
      '[fruit]\napple.color = "red"\n[fruit.apple]\n',
      '[x.y]\n[x]\ny.z = 1\n',
      '[[list]]\n[list]\n',
      'list = []\n[[list]]\n',
    ];
    for (const text of invalid) {
      const result = upsert(text);
      expect(result.ok, JSON.stringify(text)).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/^config\.toml is not valid TOML \(line \d+: /u);
    }
  });

  it('fails closed on what TOML 1.0 forbids but TOML 1.1 allows', () => {
    const invalid: [string, RegExp][] = [
      ['a = { enabled = true, }\n', /trailing comma in an inline table/u],
      ['a = {\n  enabled = true\n}\n', /an inline table must stay on one line/u],
      ['a = { enabled = true # note\n}\n', /an inline table must stay on one line/u],
      ['# bad\u0001\n', /control character in a comment/u],
      ['# bad\u007f\n', /control character in a comment/u],
      ['a = 1 # bad\rmore\n', /control character in a comment/u],
      ['a = 1\rb = 2\n', /bare carriage return/u],
      ['d = 2026-13-01\n', /date or time out of range/u],
      ['d = 2026-02-29\n', /date or time out of range/u],
      ['d = 2026-04-31\n', /date or time out of range/u],
      ['d = 2026-00-10\n', /date or time out of range/u],
      ['d = 2026-01-00\n', /date or time out of range/u],
      ['t = 24:00:00\n', /date or time out of range/u],
      ['t = 10:60:00\n', /date or time out of range/u],
      ['t = 10:00:61\n', /date or time out of range/u],
      ['d = 2026-01-01T10:00:00+24:00\n', /date or time out of range/u],
      ['d = 2026-01-01T10:00:00-01:60\n', /date or time out of range/u],
      ['t = 23:59:60\n', /date or time out of range/u],
      ['t = 23:59:60.5\n', /date or time out of range/u],
      ['d = 2016-12-31T23:59:60\n', /date or time out of range/u],
      ['d = 2016-12-31 23:59:60\n', /date or time out of range/u],
      ['d = 2026-01-01T10:00:60Z\n', /date or time out of range/u],
      ['d = 2026-01-01T23:59:60Z\n', /date or time out of range/u],
      ['d = 2016-12-31T23:58:60Z\n', /date or time out of range/u],
      ['d = 2016-12-31T23:59:60-04:00\n', /date or time out of range/u],
      ['d = 2016-12-30T19:59:60-04:00\n', /date or time out of range/u],
      ['t = 10:00\n', /expected a value/u],
      ['d = 2026-01-01T10:00Z\n', /expected a value/u],
    ];
    for (const [text, message] of invalid) {
      const result = upsert(text);
      expect(result.ok, JSON.stringify(text)).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatch(/^config\.toml is not valid TOML \(line \d+: /u);
        expect(result.error, JSON.stringify(text)).toMatch(message);
      }
    }
  });

  it('accepts the TOML 1.0 edges of comments, inline tables and dates', () => {
    const text = '# tab\there\na = {}\nb = { x = 1, y = { z = 2 } }\nleap = 2024-02-29\ncentury = 2000-02-29\nsecond = 23:59:59.5\noff = 2026-12-31T23:59:59-23:59\nr = 1\r\n';
    expect(value(text).startsWith(text)).toBe(true);
  });

  it('accepts a leap second only at 23:59:60 UTC on the last day of a month', () => {
    const text = [
      'utc = 2016-12-31T23:59:60Z',
      'west = 2016-12-31T19:59:60-04:00',
      'east = 2017-01-01T00:59:60+01:00',
      'june = 2015-06-30t23:59:60.25z',
      'feb = 2024-02-29 23:59:60Z',
      '',
    ].join('\n');
    expect(value(text).startsWith(text)).toBe(true);
  });

  it('refuses an edit whose own value carries an impossible leap second', () => {
    for (const when of ['23:59:60', '2016-12-31T23:59:60', '2026-01-01T10:00:60Z', '2026-01-01T23:59:60Z']) {
      const result = upsertTomlTable('', TABLE, [['when', when]]);
      expect(result.ok, when).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/^config\.toml would not stay valid TOML after the edit \(line 2: date or time out of range/u);
    }
    for (const when of ['2016-12-31T23:59:60Z', '2016-12-31T19:59:60-04:00']) {
      const result = upsertTomlTable('', TABLE, [['when', when]]);
      expect(result.ok && result.value, when).toBe(`[mcp_servers.taskoid]\nwhen = ${when}\n`);
    }
  });

  it('accepts what the semantic rules allow', () => {
    const text = '[fruit]\napple.color = "red"\n[fruit.apple.texture]\nsmooth = true\n[x.y.z]\n[x]\n[[list]]\na = 1\n[[list]]\na = 1\n[list.sub]\nb = 2\n';
    expect(value(text).startsWith(text)).toBe(true);
  });

  it('leaves subtables of the table alone', () => {
    const text = '[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\n\n[mcp_servers.taskoid.env]\nTASKOID_WORKSPACE = "acme"\n';
    expect(value(text)).toBe(text);
  });
});
