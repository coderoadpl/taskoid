import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { discoverTodoistJson, migrateTodoistJson, repositoryKey } from './todoist-json-migration.js';

vi.mock(import('./repo-config.js'), async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, discoverGit: (directory: string) => actual.discoverGit(directory, 10_000) };
});

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=taskoid', '-c', 'user.email=taskoid@example.test', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    stdio: 'ignore',
  });
};

const todoist = (directory: string, value: unknown): string => {
  const path = join(directory, '.claude', 'todoist.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
};

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-todoist-json-')));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const options = { workspaceId: 'acme', origin: 'https://taskoid.example' };
const PRJ_A = 'prj_01j2g00000e008000000000001';
const PRJ_B = 'prj_01j2g00000e008000000000002';
const projectMap = { a: PRJ_A, b: PRJ_B };

const initRepo = (path: string, remote?: string): void => {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q');
  git(path, 'commit', '-q', '--allow-empty', '-m', 'init');
  if (remote !== undefined) git(path, 'remote', 'add', 'origin', remote);
};

describe('repositoryKey', () => {
  it('normalizes https, ssh and scp addresses of one repository to one key', () => {
    const keys = [
      'https://user:secret@GitHub.com/org/repo.git',
      'https://github.com:443/org/repo',
      'ssh://git@github.com:22/org/repo',
      'git+ssh://git@github.com:22/org/repo.git',
      'git@github.com:org/repo.git',
      'https://github.com/org/repo/',
    ].map((url) => repositoryKey(url));
    expect(new Set(keys)).toEqual(new Set(['github.com/org/repo']));
    expect(repositoryKey('https://GitHub.com/Org/Repo.git')).toBe('github.com/Org/Repo');
    expect(repositoryKey('https://github.com:8443/org/repo.git')).toBe('github.com:8443/org/repo');
    expect(repositoryKey('https://github.com:9443/org/repo.git')).toBe('github.com:9443/org/repo');
    expect(repositoryKey('ssh://git@github.com:2222/org/repo.git')).toBe('github.com:2222/org/repo');
    expect(repositoryKey('file:///srv/git/missing-repo.git')).toBeNull();
    expect(repositoryKey('/srv/git/missing-repo.git')).toBeNull();
    expect(repositoryKey('not a url')).toBeNull();

    expect(repositoryKey('git@host:/srv/git/app.git')).toBe('host/srv/git/app');
    expect(repositoryKey('git@host:/srv/git/app.git')).toBe(repositoryKey('ssh://git@host/srv/git/app.git'));
    expect(repositoryKey('user:secret@host:/srv/git/app.git')).toBe('host/srv/git/app');
    expect(repositoryKey('git@host:/Org/App.git')).toBe('host/Org/App');
    expect(repositoryKey('http:/user:pass@host/o/r')).toBeNull();
    expect(repositoryKey('git@host:/')).toBeNull();
    expect(repositoryKey('host:/user:pass@other/repo.git')).toBeNull();
    expect(repositoryKey('git@git:/srv/git/app.git')).toBe('git/srv/git/app');
    expect(repositoryKey('git@git:/srv/git/app.git')).toBe(repositoryKey('ssh://git@git/srv/git/app.git'));
    expect(repositoryKey('git@git:org/repo.git')).toBe('git/org/repo');
    expect(repositoryKey('git@git:org/repo.git')).toBe(repositoryKey('ssh://git@git/org/repo.git'));
    expect(repositoryKey('git:/srv/git/app.git')).toBeNull();

    const bare = join(root, 'bare.git');
    git(root, 'init', '--bare', '-q', bare);
    expect(repositoryKey(`file://${bare}`)).toBe(`local:${bare}`);
    expect(repositoryKey(bare)).toBe(`local:${bare}`);
    expect(repositoryKey(bare.replace(/\.git$/u, ''))).toBe(`local:${bare}`);

    const normal = join(root, 'normal');
    initRepo(normal);
    expect(repositoryKey(`file://${join(normal, '.git')}`)).toBe(`local:${normal}`);
    expect(repositoryKey(normal)).toBe(`local:${normal}`);

    mkdirSync(join(normal, 'subdir'));
    mkdirSync(join(normal, 'corrupt-nested', '.git'), { recursive: true });
    mkdirSync(join(root, 'plain-dir'));
    expect(repositoryKey(join(normal, 'subdir'))).toBeNull();
    expect(repositoryKey(join(normal, 'corrupt-nested'))).toBeNull();
    expect(repositoryKey(join(root, 'plain-dir'))).toBeNull();
    expect(repositoryKey(`file://${join(root, 'plain-dir')}`)).toBeNull();

    const normalWorktree = join(root, 'normal-wt');
    git(normal, 'worktree', 'add', '-q', normalWorktree);
    expect(repositoryKey(normalWorktree)).toBe(`local:${normal}`);
    expect(repositoryKey(join(normalWorktree, '.git'))).toBe(`local:${normal}`);
    expect(repositoryKey(`file://${join(normalWorktree, '.git')}`)).toBe(`local:${normal}`);
  });
});

describe('discoverTodoistJson', () => {
  it('walks sorted directories up to the depth limit and skips hidden and build directories', () => {
    const top = todoist(root, { projectId: 'a' });
    const nested = todoist(join(root, 'b', 'c'), { projectId: 'c' });
    const first = todoist(join(root, 'a'), { projectId: 'a2' });
    todoist(join(root, 'node_modules', 'x'), { projectId: 'x' });
    todoist(join(root, '.hidden'), { projectId: 'h' });
    todoist(join(root, 'd1', 'd2', 'd3', 'd4', 'd5'), { projectId: 'deep' });
    expect(discoverTodoistJson(root)).toEqual([top, first, nested]);
    expect(discoverTodoistJson(root, 0)).toEqual([top]);
  });

  it('accepts a todoist.json file directly', () => {
    const file = todoist(root, { projectId: 'a' });
    expect(discoverTodoistJson(file)).toEqual([file]);
  });
});

describe('migrateTodoistJson', () => {
  it('previews without writing, then writes, then reports the files as unchanged', () => {
    const repo = join(root, 'repo');
    initRepo(repo);
    todoist(repo, { projectId: 'a', projectName: 'A' });
    git(repo, 'worktree', 'add', '-q', join(root, 'repo-wt'));
    todoist(join(root, 'repo-wt'), { projectId: 'a', projectName: 'A' });
    todoist(join(root, 'notes'), { declined: true, askedAt: '2026-11-07' });

    const preview = migrateTodoistJson([root], { ...options, write: false });
    expect(preview.items.map((item) => [item.status, item.write, item.target])).toEqual([
      ['convert', 'dry-run', join(root, 'notes', '.taskoid.json')],
      ['convert', 'dry-run', join(repo, '.taskoid.json')],
      ['duplicate', 'skipped', join(repo, '.taskoid.json')],
    ]);
    expect(preview.counts).toEqual({ convert: 2, duplicate: 1, conflict: 0, invalid: 0, written: 0, unchanged: 0, targetExists: 0 });
    expect(() => readFileSync(join(repo, '.taskoid.json'))).toThrow();

    const written = migrateTodoistJson([root], { ...options, projectMap, write: true });
    expect(written.counts).toMatchObject({ written: 2, unchanged: 0 });
    expect(JSON.parse(readFileSync(join(repo, '.taskoid.json'), 'utf8'))).toEqual({
      version: 1, origin: 'https://taskoid.example', workspaceId: 'acme', mode: 'project', projectId: PRJ_A, displayName: 'A',
    });

    expect(migrateTodoistJson([root], { ...options, projectMap, write: true }).counts).toMatchObject({ written: 0, unchanged: 2 });
  });

  it('writes a declined marker without a project map but never a raw Todoist id', () => {
    todoist(join(root, 'app'), { projectId: '2203306141', projectName: 'App' });
    todoist(join(root, 'notes'), { declined: true, askedAt: '2026-11-07' });
    const report = migrateTodoistJson([root], { ...options, write: true });
    expect(report.items.map((item) => [item.status, item.write, item.target])).toEqual([
      ['invalid', 'skipped', join(root, 'app', '.taskoid.json')],
      ['convert', 'written', join(root, 'notes', '.taskoid.json')],
    ]);
    expect(report.items[0]).toMatchObject({ error: { message: 'Writing needs Taskoid project ids; pass --project-map' } });
    expect(existsSync(join(root, 'app', '.taskoid.json'))).toBe(false);
    expect(migrateTodoistJson([join(root, 'app')], { ...options, write: false }).items[0]).toMatchObject({ status: 'convert', write: 'dry-run' });
  });

  it('never overwrites a different existing .taskoid.json', () => {
    todoist(root, { projectId: 'a' });
    writeFileSync(join(root, '.taskoid.json'), '{"keep":true}\n');
    const report = migrateTodoistJson([root], { ...options, projectMap, write: true });
    expect(report.items[0]).toMatchObject({ status: 'convert', write: 'target-exists' });
    expect(report.counts.targetExists).toBe(1);
    expect(readFileSync(join(root, '.taskoid.json'), 'utf8')).toBe('{"keep":true}\n');
  });

  it('reports unreadable JSON, invalid shapes and conflicts without stopping', () => {
    todoist(join(root, 'broken'), '{ nope');
    todoist(join(root, 'empty'), { name: 'no id' });
    const report = migrateTodoistJson([join(root, 'broken'), join(root, 'empty')], { ...options, write: true });
    expect(report.items.map((item) => item.status)).toEqual(['invalid', 'invalid']);
    expect(report.items[0]).toMatchObject({ write: 'skipped', error: { code: 'validation', message: '.claude/todoist.json is not readable JSON' } });
    expect(report.counts).toMatchObject({ invalid: 2, written: 0 });
  });

  it('flags a nested mapping of a repository as a conflict with its root mapping', () => {
    const repo = join(root, 'books');
    initRepo(repo);
    todoist(repo, { projectId: 'books' });
    todoist(join(repo, 'tools', 'rozlicz'), { projectId: 'rozlicz' });
    const report = migrateTodoistJson([repo], { ...options, write: false });
    expect(report.items.map((item) => [item.status, item.target])).toEqual([
      ['convert', join(repo, '.taskoid.json')],
      ['conflict', join(repo, '.taskoid.json')],
    ]);
  });

  it('never writes through a dangling .taskoid.json symlink', () => {
    todoist(root, { projectId: 'a' });
    symlinkSync(join(root, 'missing.json'), join(root, '.taskoid.json'));
    const report = migrateTodoistJson([root], { ...options, projectMap, write: true });
    expect(report.items[0]).toMatchObject({ status: 'convert', write: 'target-exists' });
    expect(lstatSync(join(root, '.taskoid.json')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(root, '.taskoid.json'))).toBe(join(root, 'missing.json'));
    expect(existsSync(join(root, 'missing.json'))).toBe(false);
  });

  it('lets the main checkout decline even when the repository has an origin and only a worktree path is given', () => {
    const repo = join(root, 'repo');
    initRepo(repo, 'git@github.com:org/app.git');
    todoist(repo, { declined: true, askedAt: '2026-11-07' });
    git(repo, 'worktree', 'add', '-q', join(root, 'repo-wt'));
    todoist(join(root, 'repo-wt'), { projectId: 'a' });
    const report = migrateTodoistJson([join(root, 'repo-wt')], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write, item.source])).toEqual([
      ['convert', 'written', join(repo, '.claude', 'todoist.json')],
      ['conflict', 'skipped', join(root, 'repo-wt', '.claude', 'todoist.json')],
    ]);
    expect(JSON.parse(readFileSync(join(repo, '.taskoid.json'), 'utf8'))).toEqual({ version: 1, declined: true, askedAt: '2026-11-07' });
  });

  it('blocks a worktree when the main checkout todoist.json is corrupt or unreadable', () => {
    const repo = join(root, 'repo');
    initRepo(repo);
    git(repo, 'worktree', 'add', '-q', join(root, 'repo-wt'));
    todoist(join(root, 'repo-wt'), { projectId: 'a' });
    const legacy = todoist(repo, '{ corrupt');
    const corrupt = migrateTodoistJson([join(root, 'repo-wt')], { ...options, projectMap, write: true });
    expect(corrupt.items.map((item) => [item.status, item.write])).toEqual([['invalid', 'skipped'], ['conflict', 'skipped']]);
    expect(corrupt.items[1]).toMatchObject({ scope: 'target', conflictsWith: [legacy] });
    expect(existsSync(join(repo, '.taskoid.json'))).toBe(false);

    rmSync(legacy);
    symlinkSync(join(repo, 'gone.json'), legacy);
    const dangling = migrateTodoistJson([join(root, 'repo-wt')], { ...options, projectMap, write: true });
    expect(dangling.items.map((item) => item.status)).toEqual(['invalid', 'conflict']);
    expect(existsSync(join(repo, '.taskoid.json'))).toBe(false);

    rmSync(legacy);
    writeFileSync(legacy, '{"declined":true,"askedAt":"2026-11-07"}');
    chmodSync(legacy, 0o000);
    const unreadable = migrateTodoistJson([join(root, 'repo-wt')], { ...options, projectMap, write: true });
    chmodSync(legacy, 0o644);
    expect(unreadable.items.map((item) => item.status)).toEqual(['invalid', 'conflict']);
    expect(existsSync(join(repo, '.taskoid.json'))).toBe(false);
  });

  it('writes each agreeing clone of one repository and marks the second as a duplicate', () => {
    initRepo(join(root, 'one'), 'git@github.com:org/app.git');
    initRepo(join(root, 'two'), 'https://github.com/org/app');
    todoist(join(root, 'one'), { projectId: 'a', sensitive: true });
    todoist(join(root, 'two'), { projectId: 'a' });
    const report = migrateTodoistJson([root], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['convert', 'written'], ['duplicate', 'written']]);
    expect(report.items[1]).toMatchObject({ scope: 'repository', duplicateOf: join(root, 'one', '.claude', 'todoist.json') });
    expect(report.counts).toMatchObject({ convert: 1, duplicate: 1, written: 2 });
    expect(readFileSync(join(root, 'two', '.taskoid.json'), 'utf8')).toBe(readFileSync(join(root, 'one', '.taskoid.json'), 'utf8'));
  });

  it('writes no clone of one repository when their mappings disagree', () => {
    initRepo(join(root, 'one'), 'git@github.com:org/app.git');
    initRepo(join(root, 'two'));
    todoist(join(root, 'one'), { projectId: 'a' });
    todoist(join(root, 'two'), { projectId: 'b', repositoryUrl: 'https://token@github.com/org/app.git' });
    const report = migrateTodoistJson([root], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(report.items[0]).toMatchObject({ scope: 'repository', conflictsWith: [join(root, 'two', '.claude', 'todoist.json')] });
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);
    expect(existsSync(join(root, 'two', '.taskoid.json'))).toBe(false);
  });

  it('refuses a source behind a broken .git instead of writing into the enclosing repository', () => {
    const repo = join(root, 'repo');
    initRepo(repo);
    mkdirSync(join(repo, 'vendored', '.git'), { recursive: true });
    todoist(join(repo, 'vendored'), { projectId: 'a' });
    const report = migrateTodoistJson([join(repo, 'vendored')], { ...options, projectMap, write: true });
    expect(report.items).toEqual([expect.objectContaining({
      status: 'invalid', write: 'skipped', target: join(repo, 'vendored', '.taskoid.json'),
      error: expect.objectContaining({ message: 'Git repository is unreadable; no .taskoid.json target is safe' }),
    })]);
    expect(existsSync(join(repo, '.taskoid.json'))).toBe(false);
  });

  it('blocks a worktree when the main checkout .claude directory is unreadable', () => {
    const repo = join(root, 'repo');
    initRepo(repo);
    git(repo, 'worktree', 'add', '-q', join(root, 'repo-wt'));
    todoist(join(root, 'repo-wt'), { projectId: 'a' });
    todoist(repo, { declined: true, askedAt: '2026-11-07' });
    const claudeDir = join(repo, '.claude');
    chmodSync(claudeDir, 0o000);
    let report: ReturnType<typeof migrateTodoistJson>;
    try {
      report = migrateTodoistJson([join(root, 'repo-wt')], { ...options, projectMap, write: true });
    } finally {
      chmodSync(claudeDir, 0o755);
    }
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['invalid', 'skipped'], ['conflict', 'skipped']]);
    expect(report.items[1]).toMatchObject({ scope: 'target', conflictsWith: [join(claudeDir, 'todoist.json')] });
    expect(existsSync(join(repo, '.taskoid.json'))).toBe(false);
  });

  it('groups local clones by file:// and path remotes, blocking conflicts and invalid siblings', () => {
    const bare = join(root, 'upstream.git');
    git(root, 'init', '--bare', '-q', bare);
    initRepo(join(root, 'one'), `file://${bare}`);
    initRepo(join(root, 'two'), bare);
    todoist(join(root, 'one'), { projectId: 'a' });
    todoist(join(root, 'two'), { projectId: 'b' });
    const disagree = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap, write: true });
    expect(disagree.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);
    expect(existsSync(join(root, 'two', '.taskoid.json'))).toBe(false);

    const partial = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap: { a: PRJ_A }, write: true });
    expect(partial.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['invalid', 'skipped']]);
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);
    expect(existsSync(join(root, 'two', '.taskoid.json'))).toBe(false);
  });

  it('writes agreeing local clones sharing file:// and path origins', () => {
    const bare = join(root, 'agree.git');
    git(root, 'init', '--bare', '-q', bare);
    initRepo(join(root, 'one'), `file://${bare}`);
    initRepo(join(root, 'two'), bare);
    todoist(join(root, 'one'), { projectId: 'a' });
    todoist(join(root, 'two'), { projectId: 'a' });
    const report = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['convert', 'written'], ['duplicate', 'written']]);
    expect(readFileSync(join(root, 'two', '.taskoid.json'), 'utf8')).toBe(readFileSync(join(root, 'one', '.taskoid.json'), 'utf8'));
  });

  it('does not shadow legacy repositoryUrl with a non-git origin directory', () => {
    const plain = join(root, 'not-a-git-repo');
    mkdirSync(plain);
    initRepo(join(root, 'one'), plain);
    initRepo(join(root, 'two'), 'https://github.com/org/app.git');
    todoist(join(root, 'one'), { projectId: 'a', repositoryUrl: 'https://github.com/org/app.git' });
    todoist(join(root, 'two'), { projectId: 'b' });
    const report = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);
    expect(existsSync(join(root, 'two', '.taskoid.json'))).toBe(false);
  });

  it('resolves a relative origin against the checkout root for nested mappings', () => {
    const bare = join(root, 'upstream.git');
    git(root, 'init', '--bare', '-q', bare);
    initRepo(join(root, 'one'), '../upstream.git');
    initRepo(join(root, 'two'), bare);
    todoist(join(root, 'one', 'tools'), { projectId: 'a' });
    todoist(join(root, 'two'), { projectId: 'b' });
    const report = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);
    expect(existsSync(join(root, 'two', '.taskoid.json'))).toBe(false);
  });

  it('blocks a scanned clone when a sibling clone has an unreadable .claude directory', () => {
    const bare = join(root, 'shared-scan.git');
    git(root, 'init', '--bare', '-q', bare);
    initRepo(join(root, 'one'), bare);
    initRepo(join(root, 'two'), bare);
    todoist(join(root, 'one'), { projectId: 'a' });
    const hidden = todoist(join(root, 'two'), { projectId: 'b' });
    chmodSync(dirname(hidden), 0o000);
    let report: ReturnType<typeof migrateTodoistJson>;
    try {
      report = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap, write: true });
    } finally {
      chmodSync(dirname(hidden), 0o755);
    }
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['invalid', 'skipped']]);
    expect(report.items[0]).toMatchObject({ scope: 'repository', conflictsWith: [hidden] });
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);
  });

  it('ignores a nested corrupt .git directory as origin and falls back to legacy repositoryUrl', () => {
    const outer = join(root, 'outer');
    initRepo(outer, 'https://github.com/org/outer.git');
    mkdirSync(join(outer, 'corrupt-nested', '.git'), { recursive: true });
    initRepo(join(root, 'one'), join(outer, 'corrupt-nested'));
    initRepo(join(root, 'two'), 'https://github.com/org/app.git');
    todoist(join(root, 'one'), { projectId: 'a', repositoryUrl: 'https://github.com/org/app.git' });
    todoist(join(root, 'two'), { projectId: 'b' });
    const report = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);
  });

  it('treats a directory or named pipe at .claude/todoist.json as invalid without reading', () => {
    const bare = join(root, 'special-files.git');
    git(root, 'init', '--bare', '-q', bare);
    initRepo(join(root, 'one'), bare);
    initRepo(join(root, 'two'), bare);
    todoist(join(root, 'one'), { projectId: 'a' });
    mkdirSync(join(root, 'two', '.claude', 'todoist.json'), { recursive: true });
    const dirReport = migrateTodoistJson([join(root, 'one'), join(root, 'two')], { ...options, projectMap, write: true });
    expect(dirReport.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['invalid', 'skipped']]);
    expect(dirReport.items[1]).toMatchObject({ error: { message: '.claude/todoist.json is not a regular file' } });
    expect(existsSync(join(root, 'one', '.taskoid.json'))).toBe(false);

    const fifoRepo = join(root, 'fifo-repo');
    mkdirSync(join(fifoRepo, '.claude'), { recursive: true });
    execFileSync('mkfifo', [join(fifoRepo, '.claude', 'todoist.json')]);
    const fifoReport = migrateTodoistJson([fifoRepo], { ...options, write: false });
    expect(fifoReport.items.map((item) => [item.status, item.write])).toEqual([['invalid', 'skipped']]);
    expect(fifoReport.items[0]).toMatchObject({ error: { message: '.claude/todoist.json is not a regular file' } });
  });

  it('ignores inherited GIT_DIR and GIT_CONFIG overrides when reading remote.origin.url', () => {
    initRepo(join(root, 'repo-a'), 'git@github.com:org/a.git');
    initRepo(join(root, 'repo-b'));
    todoist(join(root, 'repo-a'), { projectId: 'a' });
    todoist(join(root, 'repo-b'), '{ broken');
    const saved = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_CONFIG_PARAMETERS: process.env.GIT_CONFIG_PARAMETERS,
      GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT,
      GIT_CONFIG_KEY_0: process.env.GIT_CONFIG_KEY_0,
      GIT_CONFIG_VALUE_0: process.env.GIT_CONFIG_VALUE_0,
    };
    process.env.GIT_DIR = join(root, 'repo-a', '.git');
    process.env.GIT_CONFIG_PARAMETERS = "'remote.origin.url=https://github.com/org/a.git'";
    process.env.GIT_CONFIG_COUNT = '1';
    process.env.GIT_CONFIG_KEY_0 = 'remote.origin.url';
    process.env.GIT_CONFIG_VALUE_0 = 'https://github.com/org/a.git';
    let report: ReturnType<typeof migrateTodoistJson>;
    try {
      report = migrateTodoistJson([join(root, 'repo-a'), join(root, 'repo-b')], { ...options, projectMap, write: true });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
      }
    }
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['convert', 'written'], ['invalid', 'skipped']]);
    expect(existsSync(join(root, 'repo-a', '.taskoid.json'))).toBe(true);
  });

  it('deduplicates a path given twice', () => {
    todoist(root, { projectId: 'a' });
    expect(migrateTodoistJson([root, join(root, '.claude', 'todoist.json')], { ...options, write: false }).items).toHaveLength(1);
  });

  it('keeps symlinked direct source files anchored to the passed checkout', () => {
    const repoA = join(root, 'sym-a');
    const repoB = join(root, 'sym-b');
    initRepo(repoA);
    initRepo(repoB);
    todoist(repoB, { projectId: 'b' });
    mkdirSync(join(repoA, '.claude'), { recursive: true });
    const linked = join(repoA, '.claude', 'todoist.json');
    symlinkSync(join(repoB, '.claude', 'todoist.json'), linked);

    const direct = migrateTodoistJson([linked], { ...options, projectMap: { ...projectMap, b: 'prj_01j2g00000e008000000000002' }, write: true });
    expect(direct.items).toHaveLength(1);
    expect(direct.items[0]).toMatchObject({ status: 'convert', write: 'written', source: linked, target: join(repoA, '.taskoid.json') });
    expect(existsSync(join(repoA, '.taskoid.json'))).toBe(true);
    expect(existsSync(join(repoB, '.taskoid.json'))).toBe(false);

    const paired = migrateTodoistJson([repoA, linked], { ...options, write: false });
    expect(paired.items).toHaveLength(1);
  });

  it('writes nothing when two worktrees disagree and the main checkout has no mapping', () => {
    const mainRepo = join(root, 'conflict-wt-main');
    const wtOne = join(root, 'conflict-wt-one');
    const wtTwo = join(root, 'conflict-wt-two');
    initRepo(mainRepo);
    git(mainRepo, 'worktree', 'add', '-q', wtOne);
    git(mainRepo, 'worktree', 'add', '-q', wtTwo);
    todoist(wtOne, { projectId: 'a' });
    todoist(wtTwo, { projectId: 'b' });

    const forward = migrateTodoistJson([wtOne, wtTwo], { ...options, projectMap, write: true });
    const reversed = migrateTodoistJson([wtTwo, wtOne], { ...options, projectMap, write: true });
    expect(forward.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(reversed.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(existsSync(join(mainRepo, '.taskoid.json'))).toBe(false);
  });

  it('reports individual write errors as invalid instead of aborting the remaining migrations', () => {
    const first = join(root, 'write-first');
    const blocked = join(root, 'write-blocked');
    const third = join(root, 'write-third');
    todoist(first, { projectId: 'a' });
    todoist(blocked, { projectId: 'b' });
    todoist(third, { projectId: 'a' });
    chmodSync(blocked, 0o555);
    let report: ReturnType<typeof migrateTodoistJson>;
    try {
      report = migrateTodoistJson([first, blocked, third], {
        ...options,
        projectMap: { ...projectMap, b: 'prj_01j2g00000e008000000000002' },
        write: true,
      });
    } finally {
      chmodSync(blocked, 0o755);
    }
    expect(report.items.map((item) => [item.status, item.write])).toEqual([
      ['convert', 'written'], ['invalid', 'skipped'], ['convert', 'written'],
    ]);
    expect(report.items[1]).toMatchObject({ error: { message: 'Could not write .taskoid.json' } });
    expect(report.counts).toMatchObject({ convert: 2, invalid: 1, written: 2 });
    expect(existsSync(join(first, '.taskoid.json'))).toBe(true);
    expect(existsSync(join(third, '.taskoid.json'))).toBe(true);
  });

  it('keeps non-ENOENT explicit path errors like ENOTDIR as per-item invalid without skipping siblings', () => {
    const file = join(root, 'regular-file');
    writeFileSync(file, 'not a directory\n');
    const valid = join(root, 'valid-after-enotdir');
    todoist(valid, { projectId: 'a' });

    const report = migrateTodoistJson([join(file, 'child'), valid], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([
      ['invalid', 'skipped'],
      ['convert', 'written'],
    ]);
    expect(report.counts).toMatchObject({ convert: 1, invalid: 1, written: 1 });
    expect(existsSync(join(valid, '.taskoid.json'))).toBe(true);
  });

  it('groups scp absolute-path SSH remotes with ssh:// URLs and blocks conflicting writes', () => {
    initRepo(join(root, 'scp-abs'), 'git@host:/srv/git/app.git');
    initRepo(join(root, 'ssh-url'), 'ssh://git@host/srv/git/app.git');
    todoist(join(root, 'scp-abs'), { projectId: 'a' });
    todoist(join(root, 'ssh-url'), { projectId: 'b' });

    const report = migrateTodoistJson([join(root, 'scp-abs'), join(root, 'ssh-url')], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(report.items[0]).toMatchObject({ scope: 'repository', conflictsWith: [join(root, 'ssh-url', '.claude', 'todoist.json')] });
    expect(existsSync(join(root, 'scp-abs', '.taskoid.json'))).toBe(false);
    expect(existsSync(join(root, 'ssh-url', '.taskoid.json'))).toBe(false);
  });

  it('reports an unreadable explicit directory as invalid without skipping remaining paths', () => {
    const blockedDir = join(root, 'execute-only-dir');
    mkdirSync(blockedDir);
    const valid = join(root, 'valid-after-eacces');
    todoist(valid, { projectId: 'a' });
    chmodSync(blockedDir, 0o111);
    let report: ReturnType<typeof migrateTodoistJson>;
    try {
      report = migrateTodoistJson([blockedDir, valid], { ...options, projectMap, write: true });
    } finally {
      chmodSync(blockedDir, 0o755);
    }
    expect(report.counts).toMatchObject({ convert: 1, invalid: 1, written: 1 });
    expect(report.items).toEqual([
      expect.objectContaining({ status: 'convert', write: 'written', target: join(valid, '.taskoid.json') }),
      expect.objectContaining({ status: 'invalid', write: 'skipped', source: blockedDir, error: expect.objectContaining({ message: 'Directory is not readable' }) }),
    ]);
    expect(existsSync(join(valid, '.taskoid.json'))).toBe(true);
  });

  it('groups scp-style remotes on host git with ssh://git@git and blocks conflicting writes', () => {
    initRepo(join(root, 'git-scp'), 'git@git:/srv/git/app.git');
    initRepo(join(root, 'git-ssh'), 'ssh://git@git/srv/git/app.git');
    todoist(join(root, 'git-scp'), { projectId: 'a' });
    todoist(join(root, 'git-ssh'), { projectId: 'b' });

    const report = migrateTodoistJson([join(root, 'git-scp'), join(root, 'git-ssh')], { ...options, projectMap, write: true });
    expect(report.items.map((item) => [item.status, item.write])).toEqual([['conflict', 'skipped'], ['conflict', 'skipped']]);
    expect(report.items[0]).toMatchObject({ scope: 'repository', conflictsWith: [join(root, 'git-ssh', '.claude', 'todoist.json')] });
    expect(existsSync(join(root, 'git-scp', '.taskoid.json'))).toBe(false);
    expect(existsSync(join(root, 'git-ssh', '.taskoid.json'))).toBe(false);
  });

  it('reports scan errors on execute-only explicit directories even when .claude/todoist.json is invalid', () => {
    const blockedDir = join(root, 'blocked-with-dangling-link');
    mkdirSync(join(blockedDir, '.claude'), { recursive: true });
    const brokenLink = join(blockedDir, '.claude', 'todoist.json');
    symlinkSync(join(root, 'missing.json'), brokenLink);
    const valid = join(root, 'valid-sibling');
    todoist(valid, { projectId: 'a' });

    chmodSync(blockedDir, 0o111);
    let report: ReturnType<typeof migrateTodoistJson>;
    try {
      report = migrateTodoistJson([blockedDir, valid], { ...options, projectMap, write: true });
    } finally {
      chmodSync(blockedDir, 0o755);
    }
    expect(report.counts).toMatchObject({ convert: 1, invalid: 2, written: 1 });
    expect(report.items).toEqual([
      expect.objectContaining({ status: 'invalid', write: 'skipped', source: brokenLink, target: join(blockedDir, '.taskoid.json'), error: expect.objectContaining({ message: '.claude/todoist.json is not a regular file' }) }),
      expect.objectContaining({ status: 'convert', write: 'written', target: join(valid, '.taskoid.json') }),
      expect.objectContaining({ status: 'invalid', write: 'skipped', source: blockedDir, target: blockedDir, error: expect.objectContaining({ message: 'Directory is not readable' }) }),
    ]);
    expect(existsSync(join(valid, '.taskoid.json'))).toBe(true);
  });

  it.skipIf(process.geteuid?.() === 0)('refuses a readable todoist.json inside an execute-only repository directory without guessing its target', () => {
    const blockedRepo = join(root, 'blocked-repo');
    initRepo(blockedRepo, 'git@github.com:acme/blocked.git');
    const source = todoist(blockedRepo, { projectId: 'a' });

    chmodSync(blockedRepo, 0o311);
    let report: ReturnType<typeof migrateTodoistJson>;
    try {
      report = migrateTodoistJson([source], { ...options, projectMap, write: true });
    } finally {
      chmodSync(blockedRepo, 0o755);
    }
    expect(report.counts).toMatchObject({ convert: 0, invalid: 1, written: 0 });
    expect(report.items).toEqual([
      expect.objectContaining({
        status: 'invalid', write: 'skipped', source, target: join(blockedRepo, '.taskoid.json'),
        error: expect.objectContaining({ message: 'Directory is not readable; no .taskoid.json target is safe' }),
      }),
    ]);
    expect(existsSync(join(blockedRepo, '.taskoid.json'))).toBe(false);
  });
});
