import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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
      if (lstatSync(path).isSymbolicLink()) files[path] = `link:${readlinkSync(path)}`;
      else if (entry.isDirectory()) walk(path);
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

  it('moves its handler out of a matcher group even when the handler is already current', () => {
    const target = dirs();
    mkdirSync(target.codexHome);
    const current = { type: 'command', command: ourCommand('Stop'), timeout: 5 };
    writeFileSync(join(target.codexHome, 'hooks.json'), JSON.stringify({
      hooks: {
        Stop: [{ matcher: 'Bash', hooks: [current] }],
        SessionEnd: [{ matcher: '*', hooks: [{ type: 'command', command: 'cleanup' }, { type: 'command', command: ourCommand('SessionEnd'), timeout: 2 }] }],
      },
    }));
    expect(actions(run(target))['hooks.json']).toBe('update');
    const hooks = hooksSchema.parse(JSON.parse(read(join(target.codexHome, 'hooks.json'))));
    expect(hooks.hooks['Stop']).toEqual([{ hooks: [current] }]);
    expect(hooks.hooks['SessionEnd']).toEqual([
      { matcher: '*', hooks: [{ type: 'command', command: 'cleanup' }] },
      { hooks: [{ type: 'command', command: ourCommand('SessionEnd'), timeout: 2 }] },
    ]);
    expect(actions(run(target))['hooks.json']).toBe('unchanged');
  });

  it('updates the file an AGENTS.md symlink points to inside the project and keeps the link', () => {
    const target = dirs();
    mkdirSync(join(target.projectDir, 'docs'), { recursive: true });
    writeFileSync(join(target.projectDir, 'CLAUDE.md'), '# Rules\n');
    symlinkSync('CLAUDE.md', join(target.projectDir, 'AGENTS.md'));
    expect(actions(run(target))['AGENTS.md']).toBe('update');
    expect(lstatSync(join(target.projectDir, 'AGENTS.md')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(target.projectDir, 'AGENTS.md'))).toBe('CLAUDE.md');
    expect(read(join(target.projectDir, 'CLAUDE.md'))).toMatch(/^# Rules\n\n<!-- taskoid:start -->\n/u);
    expect(readdirSync(target.projectDir).filter((name) => name.includes('.taskoid-'))).toEqual([]);
    expect(actions(run(target))['AGENTS.md']).toBe('unchanged');

    const nested = dirs();
    mkdirSync(join(nested.projectDir, 'docs'), { recursive: true });
    writeFileSync(join(nested.projectDir, 'docs', 'agents.md'), '# Nested\n');
    symlinkSync(join('docs', 'agents.md'), join(nested.projectDir, 'AGENTS.md'));
    expect(actions(run(nested))['AGENTS.md']).toBe('update');
    expect(read(join(nested.projectDir, 'docs', 'agents.md'))).toMatch(/^# Nested\n\n<!-- taskoid:start -->/u);

    const viaLink = dirs();
    mkdirSync(join(viaLink.projectDir, 'real'), { recursive: true });
    writeFileSync(join(viaLink.projectDir, 'real', 'rules.md'), '# Real\n');
    symlinkSync('real', join(viaLink.projectDir, 'via'));
    symlinkSync(join('via', 'rules.md'), join(viaLink.projectDir, 'AGENTS.md'));
    expect(actions(run(viaLink))['AGENTS.md']).toBe('update');
    expect(read(join(viaLink.projectDir, 'real', 'rules.md'))).toMatch(/^# Real\n\n<!-- taskoid:start -->/u);
  });

  it('refuses an AGENTS.md symlink that leaves the project or does not reach a regular file, writing nothing', () => {
    const outsideName = `outside-${String(counter)}.md`;
    const outsideFile = join(root, outsideName);
    writeFileSync(outsideFile, '# Outside\n');
    const cases: [string, (projectDir: string) => void, RegExp][] = [
      ['outside', (projectDir) => symlinkSync(join('..', '..', outsideName), join(projectDir, 'AGENTS.md')), /links outside/u],
      ['dangling', (projectDir) => symlinkSync('missing.md', join(projectDir, 'AGENTS.md')), /does not resolve/u],
      ['directory', (projectDir) => {
        mkdirSync(join(projectDir, 'dir'));
        symlinkSync('dir', join(projectDir, 'AGENTS.md'));
      }, /does not link to a regular file/u],
      ['outside through a linked directory', (projectDir) => {
        symlinkSync(join('..', '..'), join(projectDir, 'up'));
        symlinkSync(join('up', outsideName), join(projectDir, 'AGENTS.md'));
      }, /links outside/u],
      ['self', (projectDir) => symlinkSync('.', join(projectDir, 'AGENTS.md')), /links outside|does not link/u],
    ];
    for (const [name, arrange, expected] of cases) {
      const target = dirs();
      mkdirSync(target.projectDir);
      arrange(target.projectDir);
      const result = initCodex({ ...target, dryRun: false });
      expect(result.ok, name).toBe(false);
      if (!result.ok) {
        expect(result.error.message, name).toMatch(expected);
        expect(result.error.message.endsWith('; nothing was written'), name).toBe(true);
      }
      expect(readdirSync(join(target.projectDir, '..')).sort(), name).toEqual(['project']);
    }
    expect(read(outsideFile)).toBe('# Outside\n');
  });

  it('stages every file first and rolls back committed files when a later rename fails', () => {
    const target = dirs();
    mkdirSync(target.codexHome);
    mkdirSync(target.projectDir);
    writeFileSync(join(target.codexHome, 'hooks.json'), '{"description": "mine"}\n', { mode: 0o640 });
    writeFileSync(join(target.projectDir, 'AGENTS.md'), '# Rules\n');
    const before = { ...snapshot(target.codexHome), ...snapshot(target.projectDir) };
    let renames = 0;
    const result = initCodex({ ...target, dryRun: false }, {
      rename: (from, to) => {
        renames += 1;
        if (renames === 3) throw new Error('disk full');
        renameSync(from, to);
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toMatch(/AGENTS\.md: disk full; every earlier write was rolled back$/u);
      expect(result.error.details).toMatchObject({
        applied: [join(target.codexHome, 'hooks.json'), join(target.codexHome, 'config.toml')],
        rolledBack: [join(target.codexHome, 'config.toml'), join(target.codexHome, 'hooks.json')],
        failed: join(target.projectDir, 'AGENTS.md'),
      });
    }
    expect({ ...snapshot(target.codexHome), ...snapshot(target.projectDir) }).toEqual(before);
    expect(statSync(join(target.codexHome, 'hooks.json')).mode & 0o777).toBe(0o640);
    expect(readdirSync(target.projectDir)).toEqual(['AGENTS.md']);
  });

  it('removes every staged file and created directory and writes nothing when staging fails', () => {
    const target = dirs();
    mkdirSync(target.projectDir, { mode: 0o500 });
    try {
      const result = initCodex({ ...target, dryRun: false });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toMatch(/AGENTS\.md: .*; nothing was written$/u);
        expect(result.error.details).toMatchObject({ applied: [], rolledBack: [], failed: join(target.projectDir, 'AGENTS.md') });
      }
      expect(readdirSync(join(target.projectDir, '..'))).toEqual(['project']);
      expect(readdirSync(target.projectDir)).toEqual([]);
    } finally {
      chmodSync(target.projectDir, 0o700);
    }
  });

  it('refuses colliding targets and writes nothing', () => {
    const linked = dirs();
    const skill = join(linked.projectDir, '.agents', 'skills', 'taskoid', 'SKILL.md');
    mkdirSync(join(linked.projectDir, '.agents', 'skills', 'taskoid'), { recursive: true });
    writeFileSync(skill, '# Old skill\n');
    symlinkSync(join('.agents', 'skills', 'taskoid', 'SKILL.md'), join(linked.projectDir, 'AGENTS.md'));
    const linkedResult = initCodex({ ...linked, dryRun: false });
    expect(linkedResult.ok).toBe(false);
    if (!linkedResult.ok) expect(linkedResult.error.message).toBe(`AGENTS.md and SKILL.md both resolve to ${skill}; targets collide; nothing was written`);
    expect(read(skill)).toBe('# Old skill\n');
    expect(readdirSync(join(linked.projectDir, '..'))).toEqual(['project']);
    const config = dirs();
    mkdirSync(config.projectDir);
    writeFileSync(join(config.projectDir, 'config.toml'), '# mine\n');
    symlinkSync('config.toml', join(config.projectDir, 'AGENTS.md'));
    const before = snapshot(config.projectDir);
    const configResult = initCodex({ codexHome: config.projectDir, projectDir: config.projectDir, dryRun: false });
    expect(configResult.ok).toBe(false);
    if (!configResult.ok) {
      expect(configResult.error.message).toBe(`config.toml and AGENTS.md both resolve to ${join(config.projectDir, 'config.toml')}; targets collide; nothing was written`);
    }
    expect(snapshot(config.projectDir)).toEqual(before);
    expect(readdirSync(config.projectDir).sort()).toEqual(['AGENTS.md', 'config.toml']);
  });

  it('refuses an AGENTS.md link whose target differs from config.toml only in case and writes nothing', () => {
    const shared = dirs();
    mkdirSync(shared.projectDir);
    writeFileSync(join(shared.projectDir, 'config.toml'), '# mine\n');
    symlinkSync('CONFIG.toml', join(shared.projectDir, 'AGENTS.md'));
    const caseInsensitive = existsSync(join(shared.projectDir, 'CONFIG.toml'));
    const before = snapshot(shared.projectDir);
    const result = initCodex({ codexHome: shared.projectDir, projectDir: shared.projectDir, dryRun: false });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toMatch(caseInsensitive ? /^config\.toml and AGENTS\.md both resolve to .*; targets collide; nothing was written$/u : /does not resolve; nothing was written$/u);
    }
    expect(snapshot(shared.projectDir)).toEqual(before);
    expect(readdirSync(shared.projectDir).sort()).toEqual(['AGENTS.md', 'config.toml']);
    expect(readlinkSync(join(shared.projectDir, 'AGENTS.md'))).toBe('CONFIG.toml');
  });

  it('snapshots a dangling link by its target instead of following it', () => {
    const dangling = dirs();
    mkdirSync(dangling.projectDir);
    writeFileSync(join(dangling.projectDir, 'config.toml'), '# mine\n');
    symlinkSync('missing.toml', join(dangling.projectDir, 'AGENTS.md'));
    expect(snapshot(dangling.projectDir)).toEqual({
      [join(dangling.projectDir, 'AGENTS.md')]: 'link:missing.toml',
      [join(dangling.projectDir, 'config.toml')]: '# mine\n',
    });
  });

  it('shares one directory between the Codex home and the project when the four files stay distinct', () => {
    const fresh = dirs();
    const report = run({ codexHome: fresh.projectDir, projectDir: fresh.projectDir });
    expect(actions(report)).toEqual({ 'hooks.json': 'create', 'config.toml': 'create', 'AGENTS.md': 'create', 'SKILL.md': 'create' });
    expect(readdirSync(fresh.projectDir).sort()).toEqual(['.agents', 'AGENTS.md', 'config.toml', 'hooks.json']);
    expect(statSync(fresh.projectDir).mode & 0o777).toBe(0o700);
    const existing = dirs();
    mkdirSync(existing.projectDir);
    writeFileSync(join(existing.projectDir, 'AGENTS.md'), '# Rules\n');
    expect(actions(run({ codexHome: existing.projectDir, projectDir: existing.projectDir })))
      .toEqual({ 'hooks.json': 'create', 'config.toml': 'create', 'AGENTS.md': 'update', 'SKILL.md': 'create' });
    expect(read(join(existing.projectDir, 'AGENTS.md')).startsWith('# Rules\n\n<!-- taskoid:start -->')).toBe(true);
  });

  it('resolves a missing root through its deepest existing ancestor', () => {
    const viaLink = dirs();
    const realParent = join(root, `real-parent-${String(counter)}`);
    mkdirSync(realParent);
    symlinkSync(realParent, join(viaLink.projectDir, '..', 'linked'));
    const report = run({ codexHome: join(viaLink.projectDir, '..', 'linked', 'nested', 'codex'), projectDir: viaLink.projectDir });
    expect(report.codexHome).toBe(join(realParent, 'nested', 'codex'));
    expect(readdirSync(join(realParent, 'nested', 'codex')).sort()).toEqual(['config.toml', 'hooks.json']);
    expect(statSync(join(realParent, 'nested')).mode & 0o777).toBe(0o700);

    const underFile = dirs();
    const file = join(underFile.projectDir, '..', 'plain');
    writeFileSync(file, 'not a directory');
    const fileResult = initCodex({ codexHome: join(file, 'codex'), projectDir: underFile.projectDir, dryRun: false });
    expect(fileResult.ok).toBe(false);
    if (!fileResult.ok) expect(fileResult.error.message).toBe(`${file} is not a directory; nothing was written`);
    expect(readdirSync(join(underFile.projectDir, '..'))).toEqual(['plain']);

    const dangling = dirs();
    const broken = join(dangling.projectDir, '..', 'broken');
    symlinkSync(join(root, 'no-such-target'), broken);
    const danglingResult = initCodex({ codexHome: join(broken, 'codex'), projectDir: dangling.projectDir, dryRun: false });
    expect(danglingResult.ok).toBe(false);
    if (!danglingResult.ok) expect(danglingResult.error.message).toBe(`${broken} is a symbolic link that does not resolve; nothing was written`);
    expect(readdirSync(join(dangling.projectDir, '..'))).toEqual(['broken']);
  });

  it('refuses a missing root segment that turns into a symbolic link before it is created', () => {
    const target = dirs();
    const outside = join(root, `outside-${String(counter)}`);
    mkdirSync(outside);
    const codexHome = join(target.projectDir, '..', 'late', 'codex');
    const result = initCodex({ codexHome, projectDir: target.projectDir, dryRun: false }, {
      rename: renameSync,
      readFile: readFileSync,
      writeFile: (fd, content) => {
        writeFileSync(fd, content);
        if (!readdirSync(join(target.projectDir, '..')).includes('project')) return;
        rmSync(join(target.projectDir, '..', 'late'), { recursive: true, force: true });
        symlinkSync(outside, join(target.projectDir, '..', 'late'));
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/late is not a real directory/u);
    expect(readdirSync(outside)).toEqual([]);
  });

  it('removes every level of a nested missing Codex home when staging fails', () => {
    const target = dirs();
    const base = join(target.projectDir, '..');
    const codexHome = join(base, 'deep', 'er', 'codex');
    mkdirSync(target.projectDir, { mode: 0o500 });
    try {
      const result = initCodex({ codexHome, projectDir: target.projectDir, dryRun: false });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message).toMatch(/AGENTS\.md: .*; nothing was written$/u);
        expect(result.error.details).toMatchObject({ cleanupErrors: [] });
      }
      expect(readdirSync(base)).toEqual(['project']);
    } finally {
      chmodSync(target.projectDir, 0o700);
    }
  });

  it('cleans up when reading a backup fails and reports what it could not remove', () => {
    const target = dirs();
    mkdirSync(target.codexHome);
    mkdirSync(target.projectDir);
    writeFileSync(join(target.codexHome, 'hooks.json'), '{}\n');
    writeFileSync(join(target.codexHome, 'config.toml'), '# mine\n');
    const before = snapshot(target.codexHome);
    const failing = initCodex({ ...target, dryRun: false }, {
      rename: renameSync,
      readFile: (path) => {
        if (path.endsWith('config.toml')) throw new Error('read error');
        return readFileSync(path);
      },
    });
    expect(failing.ok).toBe(false);
    if (!failing.ok) {
      expect(failing.error.message).toBe(`Cannot write ${join(target.codexHome, 'config.toml')}: read error; nothing was written`);
      expect(failing.error.details).toMatchObject({ applied: [], cleanupErrors: [] });
    }
    expect(snapshot(target.codexHome)).toEqual(before);
    expect(readdirSync(target.projectDir)).toEqual([]);
    try {
      const stuck = initCodex({ ...target, dryRun: false }, {
        rename: renameSync,
        readFile: (path) => {
          if (!path.endsWith('config.toml')) return readFileSync(path);
          chmodSync(target.codexHome, 0o500);
          throw new Error('read error');
        },
      });
      expect(stuck.ok).toBe(false);
      if (!stuck.ok) {
        expect(stuck.error.message).toMatch(new RegExp(`^Cannot write ${join(target.codexHome, 'config.toml')}: read error; 1 leftover path\\(s\\) could not be removed \\(\\S+hooks\\.json\\.taskoid-[0-9a-f]+\\.tmp: EACCES`, 'u'));
        expect(stuck.error.message).not.toContain('nothing was written');
        expect(stuck.error.details).toMatchObject({ cleanupErrors: [expect.stringMatching(/hooks\.json\.taskoid-[0-9a-f]+\.tmp: /u)] });
      }
    } finally {
      chmodSync(target.codexHome, 0o700);
    }
    expect(readdirSync(target.codexHome).filter((name) => name.endsWith('.tmp'))).toHaveLength(1);
  });

  it('tracks a temporary file from the moment it is opened and reports every leftover it cannot remove', () => {
    const target = dirs();
    mkdirSync(target.codexHome);
    mkdirSync(target.projectDir);
    const failing = initCodex({ ...target, dryRun: false }, {
      rename: renameSync,
      writeFile: (fd, content) => {
        if (readdirSync(target.codexHome).length === 2) throw new Error('write error');
        writeFileSync(fd, content);
      },
    });
    expect(failing.ok).toBe(false);
    if (!failing.ok) {
      expect(failing.error.message).toBe(`Cannot write ${join(target.codexHome, 'config.toml')}: write error; nothing was written`);
      expect(failing.error.details).toMatchObject({ applied: [], cleanupErrors: [] });
    }
    expect(readdirSync(target.codexHome)).toEqual([]);
    try {
      const stuck = initCodex({ ...target, dryRun: false }, {
        rename: renameSync,
        writeFile: (fd, content) => {
          if (readdirSync(target.codexHome).length < 2) {
            writeFileSync(fd, content);
            return;
          }
          chmodSync(target.codexHome, 0o500);
          throw new Error('write error');
        },
      });
      expect(stuck.ok).toBe(false);
      if (!stuck.ok) {
        expect(stuck.error.message).toMatch(/: write error; 2 leftover path\(s\) could not be removed \(.*hooks\.json\.taskoid-[0-9a-f]+\.tmp: EACCES.*; .*config\.toml\.taskoid-[0-9a-f]+\.tmp: EACCES/u);
        expect(stuck.error.message).not.toContain('nothing was written');
        expect(stuck.error.details).toMatchObject({
          cleanupErrors: [expect.stringMatching(/hooks\.json\.taskoid-[0-9a-f]+\.tmp: /u), expect.stringMatching(/config\.toml\.taskoid-[0-9a-f]+\.tmp: /u)],
        });
      }
    } finally {
      chmodSync(target.codexHome, 0o700);
    }
    expect(readdirSync(target.codexHome).filter((name) => name.endsWith('.tmp'))).toHaveLength(2);
  });

  it('removes the temporary copy of a backup whose rollback rename fails', () => {
    const target = dirs();
    mkdirSync(target.codexHome);
    mkdirSync(target.projectDir);
    writeFileSync(join(target.codexHome, 'hooks.json'), '{}\n');
    writeFileSync(join(target.codexHome, 'config.toml'), '# mine\n');
    let renames = 0;
    const result = initCodex({ ...target, dryRun: false }, {
      rename: (from, to) => {
        renames += 1;
        if (renames >= 3) throw new Error('disk full');
        renameSync(from, to);
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toMatch(/AGENTS\.md: disk full; 2 earlier write\(s\) could not be rolled back$/u);
      expect(result.error.details).toMatchObject({ rolledBack: [], cleanupErrors: [], leftDirectories: [] });
    }
    expect(readdirSync(target.codexHome).sort()).toEqual(['config.toml', 'hooks.json']);
    expect(readdirSync(target.projectDir, { recursive: true })).toEqual([]);
  });

  it('removes every empty created directory on rollback and reports a created directory that is no longer empty', () => {
    const target = dirs();
    mkdirSync(target.projectDir);
    writeFileSync(join(target.projectDir, 'AGENTS.md'), '# Rules\n');
    const foreign = join(target.codexHome, 'foreign.txt');
    let renames = 0;
    const result = initCodex({ ...target, dryRun: false }, {
      rename: (from, to) => {
        renames += 1;
        if (renames === 3) {
          writeFileSync(foreign, 'not ours\n');
          throw new Error('disk full');
        }
        renameSync(from, to);
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.message).toBe(
        `Cannot write ${join(target.projectDir, 'AGENTS.md')}: disk full; every earlier write was rolled back; 1 created director(ies) left in place because they are not empty (${target.codexHome})`,
      );
      expect(result.error.details).toMatchObject({ rolledBack: [join(target.codexHome, 'config.toml'), join(target.codexHome, 'hooks.json')], cleanupErrors: [], leftDirectories: [target.codexHome] });
    }
    expect(readdirSync(target.codexHome)).toEqual(['foreign.txt']);
    expect(readdirSync(target.projectDir)).toEqual(['AGENTS.md']);
    expect(read(join(target.projectDir, 'AGENTS.md'))).toBe('# Rules\n');
  });

  it('refuses a root that is a file', () => {
    const target = dirs();
    writeFileSync(target.codexHome, 'not a directory');
    const result = initCodex({ ...target, dryRun: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('is not a directory; nothing was written');
  });
});
