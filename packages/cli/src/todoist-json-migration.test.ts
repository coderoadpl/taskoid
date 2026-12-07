import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { discoverTodoistJson, migrateTodoistJson } from './todoist-json-migration.js';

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
    mkdirSync(repo);
    git(repo, 'init', '-q');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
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

    const written = migrateTodoistJson([root], { ...options, write: true });
    expect(written.counts).toMatchObject({ written: 2, unchanged: 0 });
    expect(JSON.parse(readFileSync(join(repo, '.taskoid.json'), 'utf8'))).toEqual({
      version: 1, origin: 'https://taskoid.example', workspaceId: 'acme', mode: 'project', projectId: 'a', displayName: 'A',
    });

    expect(migrateTodoistJson([root], { ...options, write: true }).counts).toMatchObject({ written: 0, unchanged: 2 });
  });

  it('never overwrites a different existing .taskoid.json', () => {
    todoist(root, { projectId: 'a' });
    writeFileSync(join(root, '.taskoid.json'), '{"keep":true}\n');
    const report = migrateTodoistJson([root], { ...options, write: true });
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
    mkdirSync(repo);
    git(repo, 'init', '-q');
    todoist(repo, { projectId: 'books' });
    todoist(join(repo, 'tools', 'rozlicz'), { projectId: 'rozlicz' });
    const report = migrateTodoistJson([repo], { ...options, write: false });
    expect(report.items.map((item) => [item.status, item.target])).toEqual([
      ['convert', join(repo, '.taskoid.json')],
      ['conflict', join(repo, '.taskoid.json')],
    ]);
  });

  it('deduplicates a path given twice', () => {
    todoist(root, { projectId: 'a' });
    expect(migrateTodoistJson([root, join(root, '.claude', 'todoist.json')], { ...options, write: false }).items).toHaveLength(1);
  });
});
