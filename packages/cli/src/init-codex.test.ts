import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { CODEX_HOOK_EVENTS, defaultCodexHome, initCodex, initCodexLines } from './init-codex.js';
import { TASKOID_SKILL } from './taskoid-skill.js';

let root: string;
let counter = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-init-codex-')));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const dirs = () => {
  counter += 1;
  const base = join(root, `case-${String(counter)}`);
  mkdirSync(base);
  return { codexHome: join(base, 'codex'), projectDir: join(base, 'project') };
};

const run = (target: { codexHome: string; projectDir: string }, dryRun = false) => {
  const result = initCodex({ ...target, dryRun });
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const actions = (report: ReturnType<typeof run>) => Object.fromEntries(report.files.map(({ file, action }) => [file, action]));
const read = (path: string) => readFileSync(path, 'utf8');
const snapshot = (dir: string): Record<string, string> => {
  const files: Record<string, string> = {};
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[path] = read(path);
    }
  };
  walk(dir);
  return files;
};

const hooksSchema = z.object({ hooks: z.record(z.string(), z.array(z.object({ hooks: z.array(z.record(z.string(), z.unknown())) }).loose())) }).loose();
const ourCommand = (event: string) => `taskoid hook codex ${event}`;

describe('defaultCodexHome', () => {
  it('prefers $CODEX_HOME and falls back to ~/.codex', () => {
    expect(defaultCodexHome({ CODEX_HOME: '/opt/codex' }, '/home/u')).toBe('/opt/codex');
    expect(defaultCodexHome({ CODEX_HOME: ' ' }, '/home/u')).toBe('/home/u/.codex');
    expect(defaultCodexHome({}, '/home/u')).toBe('/home/u/.codex');
  });
});

describe('initCodex', () => {
  it('sets up a fresh Codex home and project', () => {
    const target = dirs();
    const report = run(target);
    expect(actions(report)).toEqual({ 'hooks.json': 'create', 'config.toml': 'create', 'AGENTS.md': 'create', 'SKILL.md': 'create' });
    const hooks = hooksSchema.parse(JSON.parse(read(join(target.codexHome, 'hooks.json'))));
    expect(Object.keys(hooks.hooks).sort()).toEqual([...CODEX_HOOK_EVENTS].sort());
    expect(hooks.hooks['Interrupt']).toEqual([{ hooks: [{ type: 'command', command: ourCommand('Interrupt'), timeout: 2 }] }]);
    expect(hooks.hooks['Stop']).toEqual([{ hooks: [{ type: 'command', command: ourCommand('Stop'), timeout: 5 }] }]);
    expect(read(join(target.codexHome, 'config.toml')))
      .toBe('[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\nstartup_timeout_sec = 10\ntool_timeout_sec = 60\n');
    const agents = read(join(target.projectDir, 'AGENTS.md'));
    expect(agents.startsWith('<!-- taskoid:start -->\n## Taskoid\n')).toBe(true);
    expect(agents.endsWith('<!-- taskoid:end -->\n')).toBe(true);
    expect(read(join(target.projectDir, '.agents/skills/taskoid/SKILL.md'))).toBe(TASKOID_SKILL);
    expect(statSync(join(target.codexHome, 'config.toml')).mode & 0o777).toBe(0o600);
    expect(statSync(target.codexHome).mode & 0o777).toBe(0o700);
    expect(statSync(join(target.projectDir, 'AGENTS.md')).mode & 0o777).toBe(0o644);
    expect(initCodexLines(report).split('\n')).toEqual([
      `create  ${join(target.codexHome, 'hooks.json')}`, `create  ${join(target.codexHome, 'config.toml')}`,
      `create  ${join(target.projectDir, 'AGENTS.md')}`, `create  ${join(target.projectDir, '.agents/skills/taskoid/SKILL.md')}`,
      'Restart Codex and approve the taskoid hooks in /hooks.',
    ]);
  });

  it('is idempotent: a second run reports every file unchanged and rewrites nothing', () => {
    const target = dirs();
    run(target);
    const before = { ...snapshot(target.codexHome), ...snapshot(target.projectDir) };
    const mtime = statSync(join(target.codexHome, 'hooks.json')).mtimeMs;
    expect(actions(run(target))).toEqual({ 'hooks.json': 'unchanged', 'config.toml': 'unchanged', 'AGENTS.md': 'unchanged', 'SKILL.md': 'unchanged' });
    expect({ ...snapshot(target.codexHome), ...snapshot(target.projectDir) }).toEqual(before);
    expect(statSync(join(target.codexHome, 'hooks.json')).mtimeMs).toBe(mtime);
  });

  it('writes nothing in a dry run and says what it would do', () => {
    const target = dirs();
    const report = run(target, true);
    expect(report.dryRun).toBe(true);
    expect(actions(report)).toEqual({ 'hooks.json': 'create', 'config.toml': 'create', 'AGENTS.md': 'create', 'SKILL.md': 'create' });
    expect(() => statSync(target.codexHome)).toThrow();
    expect(() => statSync(target.projectDir)).toThrow();
    expect(initCodexLines(report)).toContain(`would create  ${join(target.codexHome, 'hooks.json')}`);
    expect(initCodexLines(report).endsWith('Dry run: nothing was written.')).toBe(true);
  });

  it('keeps an existing t3-code server and every comment in config.toml', () => {
    const target = dirs();
    mkdirSync(target.codexHome);
    const config = '# personal settings\nmodel = "gpt-6.2-sol"\n\n[mcp_servers.t3-code] # T3 Code\ncommand = "t3"\nargs = ["mcp"]\n';
    writeFileSync(join(target.codexHome, 'config.toml'), config, { mode: 0o640 });
    expect(actions(run(target))['config.toml']).toBe('update');
    expect(read(join(target.codexHome, 'config.toml')))
      .toBe(`${config}\n[mcp_servers.taskoid]\ncommand = "taskoid"\nargs = ["mcp"]\nstartup_timeout_sec = 10\ntool_timeout_sec = 60\n`);
    expect(statSync(join(target.codexHome, 'config.toml')).mode & 0o777).toBe(0o640);
  });

  it('keeps foreign hooks and replaces an outdated taskoid hook', () => {
    const target = dirs();
    mkdirSync(target.codexHome);
    writeFileSync(join(target.codexHome, 'hooks.json'), JSON.stringify({
      description: 'mine',
      hooks: {
        Stop: [{ matcher: '*', hooks: [{ type: 'command', command: 'notify-send done' }, { type: 'command', command: 'taskoid hook codex Stop', timeout: 30 }] }],
        PreToolUse: [{ hooks: [{ type: 'command', command: 'guard' }] }],
        SessionEnd: [{ hooks: [{ type: 'command', command: 'taskoid hook codex SessionEnd', timeout: 2 }] }],
      },
    }));
    expect(actions(run(target))['hooks.json']).toBe('update');
    const hooks = hooksSchema.parse(JSON.parse(read(join(target.codexHome, 'hooks.json'))));
    expect(hooks['description']).toBe('mine');
    expect(hooks.hooks['PreToolUse']).toEqual([{ hooks: [{ type: 'command', command: 'guard' }] }]);
    expect(hooks.hooks['Stop']).toEqual([
      { matcher: '*', hooks: [{ type: 'command', command: 'notify-send done' }] },
      { hooks: [{ type: 'command', command: ourCommand('Stop'), timeout: 5 }] },
    ]);
    expect(hooks.hooks['SessionEnd']).toEqual([{ hooks: [{ type: 'command', command: ourCommand('SessionEnd'), timeout: 2 }] }]);
    expect(actions(run(target))['hooks.json']).toBe('unchanged');
  });

  it('appends the snippet to an existing AGENTS.md and later replaces only the marked block', () => {
    const target = dirs();
    mkdirSync(target.projectDir);
    writeFileSync(join(target.projectDir, 'AGENTS.md'), '# Rules\n\nBe kind.\n');
    expect(actions(run(target))['AGENTS.md']).toBe('update');
    const first = read(join(target.projectDir, 'AGENTS.md'));
    expect(first.startsWith('# Rules\n\nBe kind.\n\n<!-- taskoid:start -->\n')).toBe(true);
    writeFileSync(join(target.projectDir, 'AGENTS.md'), `${first.replace('## Taskoid', '## Old Taskoid')}\n## After\n`);
    expect(actions(run(target))['AGENTS.md']).toBe('update');
    expect(read(join(target.projectDir, 'AGENTS.md'))).toBe(`${first}\n## After\n`);
  });

  it('fails closed on malformed files and writes nothing at all', () => {
    const cases: [string, string, string, RegExp][] = [
      ['codexHome', 'hooks.json', '{"hooks": ', /^hooks\.json is not valid JSON/u],
      ['codexHome', 'hooks.json', '[]', /^hooks\.json is not a JSON object/u],
      ['codexHome', 'hooks.json', '{"hooks": {"Stop": {}}}', /^hooks\.json: hooks\.Stop is not an array/u],
      ['codexHome', 'hooks.json', '{"hooks": {"Stop": ["x"]}}', /^hooks\.json: hooks\.Stop has an entry that is not a hook group/u],
      ['codexHome', 'config.toml', '[mcp_servers\n', /^config\.toml is not valid TOML/u],
      ['projectDir', 'AGENTS.md', '<!-- taskoid:end -->\n<!-- taskoid:start -->\n', /^AGENTS\.md has unbalanced/u],
    ];
    for (const [where, file, content, message] of cases) {
      const target = dirs();
      mkdirSync(target.codexHome);
      mkdirSync(target.projectDir);
      writeFileSync(join(where === 'codexHome' ? target.codexHome : target.projectDir, file), content);
      const before = { ...snapshot(target.codexHome), ...snapshot(target.projectDir) };
      const result = initCodex({ ...target, dryRun: false });
      expect(result.ok, file).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('validation');
        expect(result.error.message).toMatch(message);
        expect(result.error.message.endsWith('; nothing was written')).toBe(true);
      }
      expect({ ...snapshot(target.codexHome), ...snapshot(target.projectDir) }).toEqual(before);
    }
  });

  it('refuses symlinked files and directories below the roots but follows a symlinked root', () => {
    const outside = join(root, 'outside');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'hooks.json'), '{}');
    const linkedFile = dirs();
    mkdirSync(linkedFile.codexHome);
    symlinkSync(join(outside, 'hooks.json'), join(linkedFile.codexHome, 'hooks.json'));
    const fileResult = initCodex({ ...linkedFile, dryRun: false });
    expect(fileResult.ok).toBe(false);
    expect(read(join(outside, 'hooks.json'))).toBe('{}');

    const linkedDir = dirs();
    mkdirSync(linkedDir.projectDir);
    symlinkSync(outside, join(linkedDir.projectDir, '.agents'));
    expect(initCodex({ ...linkedDir, dryRun: false }).ok).toBe(false);
    expect(readdirSync(outside)).toEqual(['hooks.json']);

    const linkedRoot = dirs();
    const realHome = join(root, `real-codex-${String(counter)}`);
    mkdirSync(realHome);
    symlinkSync(realHome, linkedRoot.codexHome);
    const report = run(linkedRoot);
    expect(report.codexHome).toBe(realHome);
    expect(readdirSync(realHome).sort()).toEqual(['config.toml', 'hooks.json']);
  });

  it('refuses a root that is a file', () => {
    const target = dirs();
    writeFileSync(target.codexHome, 'not a directory');
    const result = initCodex({ ...target, dryRun: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('is not a directory; nothing was written');
  });
});
