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

  it('leaves subtables of the table alone', () => {
    const text = '[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\n\n[mcp_servers.taskoid.env]\nTASKOID_WORKSPACE = "acme"\n';
    expect(value(text)).toBe(text);
  });
});
