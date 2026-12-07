import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { discoverGit, resolveRepoConfig, resolveRepoConfigBefore, writeTaskoidJsonAtomically } from './repo-config.js';

const git = (cwd: string, ...args: string[]): void => {
  execFileSync('git', ['-c', 'user.name=taskoid', '-c', 'user.email=taskoid@example.test', '-c', 'init.defaultBranch=main', ...args], {
    cwd,
    stdio: 'ignore',
  });
};

const writeJson = (path: string, value: unknown): void => {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

const initRepo = (path: string): void => {
  mkdirSync(path, { recursive: true });
  git(path, 'init', '-q');
  git(path, 'commit', '-q', '--allow-empty', '-m', 'init');
};

const projectConfig = { version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_1', displayName: 'Taskoid' };
const sharedConfig = {
  version: 1,
  origin: 'https://taskoid.example',
  workspaceId: 'acme',
  mode: 'shared',
  routes: [{ projectId: 'prj_book', label: 'Book' }, { projectId: 'prj_blog', label: 'Blog', description: 'posts' }],
};

let root: string;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'taskoid-repo-config-')));
  initRepo(join(root, 'mapped'));
  writeJson(join(root, 'mapped', '.taskoid.json'), projectConfig);
  mkdirSync(join(root, 'mapped', 'src', 'deep'), { recursive: true });
  git(join(root, 'mapped'), 'worktree', 'add', '-q', join(root, 'mapped-wt'));

  initRepo(join(root, 'declined'));
  writeJson(join(root, 'declined', '.taskoid.json'), { version: 1, declined: true, askedAt: '2026-11-07' });

  initRepo(join(root, 'wt-only'));
  git(join(root, 'wt-only'), 'worktree', 'add', '-q', join(root, 'wt-only-wt'));
  writeJson(join(root, 'wt-only-wt', '.taskoid.json'), projectConfig);

  mkdirSync(join(root, 'shared', 'notes', 'inner'), { recursive: true });
  writeJson(join(root, 'shared', '.taskoid.json'), sharedConfig);
  initRepo(join(root, 'shared', 'unmapped-repo'));

  initRepo(join(root, 'invalid'));
  writeJson(join(root, 'invalid', '.taskoid.json'), { ...projectConfig, sensitivity: 'private' });
  initRepo(join(root, 'broken'));
  writeFileSync(join(root, 'broken', '.taskoid.json'), '{ not json');

  for (const [ancestor, config] of [['project-ancestor', projectConfig], ['shared-ancestor', sharedConfig]] as const) {
    mkdirSync(join(root, ancestor, 'empty-git', '.git'), { recursive: true });
    mkdirSync(join(root, ancestor, 'bad-gitfile'), { recursive: true });
    writeFileSync(join(root, ancestor, 'bad-gitfile', '.git'), 'not a gitfile\n');
    writeJson(join(root, ancestor, '.taskoid.json'), config);
  }
  mkdirSync(join(root, 'mapped', 'vendored', '.git'), { recursive: true });
  mkdirSync(join(root, 'mapped', 'linked-junk'), { recursive: true });
  writeFileSync(join(root, 'mapped', 'linked-junk', '.git'), 'gitdir: /nowhere/at/all\n');

  mkdirSync(join(root, 'separate'));
  git(root, 'init', '-q', '--separate-git-dir', join(root, 'separate-git'), join(root, 'separate'));
  git(join(root, 'separate'), 'commit', '-q', '--allow-empty', '-m', 'init');
  git(join(root, 'separate'), 'worktree', 'add', '-q', join(root, 'separate-wt'));
  writeJson(join(root, 'separate', '.taskoid.json'), projectConfig);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('discoverGit', () => {
  it('finds the main root of a linked worktree', () => {
    expect(discoverGit(join(root, 'mapped-wt'))).toEqual({ kind: 'repo', topLevel: join(root, 'mapped-wt'), mainRoot: join(root, 'mapped'), linkedWorktree: true });
    expect(discoverGit(join(root, 'mapped', 'src'))).toEqual({ kind: 'repo', topLevel: join(root, 'mapped'), mainRoot: join(root, 'mapped'), linkedWorktree: false });
  });

  it('keeps a separate-git-dir checkout as its own root and fails closed for its linked worktree', () => {
    expect(discoverGit(join(root, 'separate'))).toEqual({ kind: 'repo', topLevel: join(root, 'separate'), mainRoot: join(root, 'separate'), linkedWorktree: false });
    expect(discoverGit(join(root, 'separate-wt'))).toMatchObject({ kind: 'git-error', rootHint: join(root, 'separate-wt') });
  });

  it('reports a directory outside any repository as not-git', () => {
    expect(discoverGit(join(root, 'shared'))).toEqual({ kind: 'not-git' });
  });

  it('reports a broken .git entry as a git error instead of not-git', () => {
    expect(discoverGit(join(root, 'project-ancestor', 'empty-git'))).toMatchObject({
      kind: 'git-error', rootHint: join(root, 'project-ancestor', 'empty-git'), gitPath: join(root, 'project-ancestor', 'empty-git', '.git'),
    });
    expect(discoverGit(join(root, 'shared-ancestor', 'bad-gitfile'))).toMatchObject({ kind: 'git-error', rootHint: join(root, 'shared-ancestor', 'bad-gitfile') });
    expect(discoverGit(join(root, 'missing'))).toMatchObject({ kind: 'git-error' });
  });

  it('refuses a broken .git nested in a healthy repository instead of climbing to it', () => {
    expect(discoverGit(join(root, 'mapped', 'vendored'))).toMatchObject({ kind: 'git-error', rootHint: join(root, 'mapped', 'vendored') });
    expect(discoverGit(join(root, 'mapped', 'linked-junk'))).toMatchObject({ kind: 'git-error', rootHint: join(root, 'mapped', 'linked-junk') });
  });
});

describe('resolveRepoConfig', () => {
  it('resolves the project at the repository root and from a nested directory', () => {
    const expected = {
      status: 'project',
      repoRoot: join(root, 'mapped'),
      mainRepoRoot: join(root, 'mapped'),
      linkedWorktree: false,
      configPath: join(root, 'mapped', '.taskoid.json'),
      origin: null,
      workspaceId: 'acme',
      projectId: 'prj_1',
      displayName: 'Taskoid',
      defaultLabelIds: [],
    };
    expect(resolveRepoConfig(join(root, 'mapped'))).toEqual({ ...expected, cwd: join(root, 'mapped') });
    expect(resolveRepoConfig(join(root, 'mapped', 'src', 'deep'))).toEqual({ ...expected, cwd: join(root, 'mapped', 'src', 'deep') });
  });

  it('resolves a linked worktree to the main repository file', () => {
    expect(resolveRepoConfig(join(root, 'mapped-wt'))).toMatchObject({
      status: 'project',
      repoRoot: join(root, 'mapped-wt'),
      mainRepoRoot: join(root, 'mapped'),
      linkedWorktree: true,
      configPath: join(root, 'mapped', '.taskoid.json'),
    });
  });

  it('ignores a linked worktree file when the main checkout has none', () => {
    expect(resolveRepoConfig(join(root, 'wt-only-wt'))).toMatchObject({ status: 'unmapped', configPath: null, linkedWorktree: true });
    expect(resolveRepoConfig(join(root, 'wt-only'))).toMatchObject({ status: 'unmapped', configPath: null });
  });

  it('resolves the same way through the deadline-bound git runner', async () => {
    await expect(resolveRepoConfigBefore(join(root, 'mapped-wt'), Date.now() + 2_000, Date.now)).resolves.toEqual(resolveRepoConfig(join(root, 'mapped-wt')));
    await expect(resolveRepoConfigBefore(join(root, 'wt-only-wt'), Date.now() + 2_000, Date.now)).resolves.toMatchObject({ status: 'unmapped' });
  });

  it('kills a hung git at the deadline and reports a git failure', async () => {
    const bin = join(root, 'hung-git-bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
    const path = process.env['PATH'];
    process.env['PATH'] = `${bin}:${path ?? ''}`;
    try {
      const started = Date.now();
      const resolution = await resolveRepoConfigBefore(join(root, 'mapped'), Date.now() + 150, Date.now);
      expect(Date.now() - started).toBeLessThan(1_000);
      expect(resolution).toMatchObject({ status: 'invalid', reason: 'git', issues: [expect.stringContaining('timed out')] });
      await expect(resolveRepoConfigBefore(join(root, 'mapped'), Date.now() - 1, Date.now)).resolves.toMatchObject({ status: 'invalid', reason: 'git' });
    } finally {
      process.env['PATH'] = path;
    }
  });

  it('reports a declined repository', () => {
    expect(resolveRepoConfig(join(root, 'declined'))).toMatchObject({ status: 'declined', askedAt: '2026-11-07' });
  });

  it('lists shared candidates for a non-git directory under a shared file and never picks one', () => {
    const resolution = resolveRepoConfig(join(root, 'shared', 'notes', 'inner'));
    expect(resolution).toEqual({
      status: 'shared',
      cwd: join(root, 'shared', 'notes', 'inner'),
      repoRoot: null,
      mainRepoRoot: null,
      linkedWorktree: false,
      configPath: join(root, 'shared', '.taskoid.json'),
      origin: 'https://taskoid.example',
      workspaceId: 'acme',
      candidates: sharedConfig.routes,
    });
    expect(resolution).not.toHaveProperty('projectId');
  });

  it('keeps a repository without its own file unmapped even under a shared ancestor', () => {
    expect(resolveRepoConfig(join(root, 'shared', 'unmapped-repo'))).toEqual({
      status: 'unmapped',
      cwd: join(root, 'shared', 'unmapped-repo'),
      repoRoot: join(root, 'shared', 'unmapped-repo'),
      mainRepoRoot: join(root, 'shared', 'unmapped-repo'),
      linkedWorktree: false,
      configPath: null,
    });
  });

  it('rejects sensitivity and unreadable JSON', () => {
    const invalid = resolveRepoConfig(join(root, 'invalid'));
    expect(invalid).toMatchObject({ status: 'invalid', configPath: join(root, 'invalid', '.taskoid.json') });
    expect(invalid.status === 'invalid' ? invalid.issues.join('\n') : '').toContain('sensitivity');
    const broken = resolveRepoConfig(join(root, 'broken'));
    expect(broken).toMatchObject({ status: 'invalid' });
    expect(broken.status === 'invalid' ? broken.issues[0] : '').toMatch(/^\.taskoid\.json is not readable JSON: /);
  });

  it('reports non-regular main or ancestor .taskoid.json entries as invalid instead of falling back', () => {
    const dirMain = join(root, 'bad-main-dir');
    const dirWt = join(root, 'bad-main-dir-wt');
    initRepo(dirMain);
    git(dirMain, 'worktree', 'add', '-q', dirWt);
    mkdirSync(join(dirMain, '.taskoid.json'));
    writeJson(join(dirWt, '.taskoid.json'), projectConfig);
    const dirRes = resolveRepoConfig(dirWt);
    expect(dirRes).toMatchObject({ status: 'invalid', reason: 'config', configPath: join(dirMain, '.taskoid.json'), issues: ['.taskoid.json is not a regular file'] });

    const brokenLinkMain = join(root, 'bad-main-link');
    const brokenLinkWt = join(root, 'bad-main-link-wt');
    initRepo(brokenLinkMain);
    git(brokenLinkMain, 'worktree', 'add', '-q', brokenLinkWt);
    symlinkSync(join(root, 'does-not-exist'), join(brokenLinkMain, '.taskoid.json'));
    writeJson(join(brokenLinkWt, '.taskoid.json'), projectConfig);
    const linkRes = resolveRepoConfig(brokenLinkWt);
    expect(linkRes).toMatchObject({ status: 'invalid', reason: 'config', configPath: join(brokenLinkMain, '.taskoid.json'), issues: ['.taskoid.json is not a regular file'] });

    const fifoMain = join(root, 'bad-main-fifo');
    const fifoWt = join(root, 'bad-main-fifo-wt');
    initRepo(fifoMain);
    git(fifoMain, 'worktree', 'add', '-q', fifoWt);
    execFileSync('mkfifo', [join(fifoMain, '.taskoid.json')]);
    writeJson(join(fifoWt, '.taskoid.json'), projectConfig);
    const fifoRes = resolveRepoConfig(fifoWt);
    expect(fifoRes).toMatchObject({ status: 'invalid', reason: 'config', configPath: join(fifoMain, '.taskoid.json'), issues: ['.taskoid.json is not a regular file'] });

    const outer = join(root, 'bad-nested-parent');
    const inner = join(outer, 'nested');
    mkdirSync(inner, { recursive: true });
    writeJson(join(outer, '.taskoid.json'), sharedConfig);
    mkdirSync(join(inner, '.taskoid.json'));
    const nestedRes = resolveRepoConfig(inner);
    expect(nestedRes).toMatchObject({ status: 'invalid', reason: 'config', configPath: join(inner, '.taskoid.json'), issues: ['.taskoid.json is not a regular file'] });
  });
});

describe('resolveRepoConfig — broken git', () => {
  it.each([
    ['project-ancestor', 'empty-git'],
    ['project-ancestor', 'bad-gitfile'],
    ['shared-ancestor', 'empty-git'],
    ['shared-ancestor', 'bad-gitfile'],
    ['mapped', 'vendored'],
    ['mapped', 'linked-junk'],
  ])('never climbs from %s/%s to an ancestor .taskoid.json', (ancestor, child) => {
    const resolution = resolveRepoConfig(join(root, ancestor, child));
    expect(resolution).toMatchObject({
      status: 'invalid', reason: 'git', configPath: join(root, ancestor, child, '.git'), repoRoot: null, mainRepoRoot: null,
    });
    expect(resolution.status === 'invalid' ? resolution.issues.length : 0).toBeGreaterThan(0);
  });

  it('resolves a separate-git-dir checkout and never guesses the main checkout of its linked worktree', () => {
    expect(resolveRepoConfig(join(root, 'separate'))).toMatchObject({
      status: 'project', repoRoot: join(root, 'separate'), mainRepoRoot: join(root, 'separate'), linkedWorktree: false,
      configPath: join(root, 'separate', '.taskoid.json'),
    });
    expect(resolveRepoConfig(join(root, 'separate-wt'))).toMatchObject({ status: 'invalid', reason: 'git', configPath: join(root, 'separate-wt', '.git') });

    mkdirSync(join(root, 'metadata'));
    writeJson(join(root, 'metadata', '.taskoid.json'), projectConfig);
    git(root, 'clone', '--bare', '-q', join(root, 'mapped'), join(root, 'metadata', '.git'));
    execFileSync('git', ['--git-dir', join(root, 'metadata', '.git'), 'worktree', 'add', '-q', join(root, 'bare-wt')], { cwd: root, stdio: 'ignore' });
    expect(resolveRepoConfig(join(root, 'bare-wt'))).toMatchObject({
      status: 'invalid', reason: 'git', configPath: join(root, 'bare-wt', '.git'),
    });
  });
});

describe('writeTaskoidJsonAtomically', () => {
  it('writes the file with a trailing newline and leaves no temp file', () => {
    const directory = join(root, 'write');
    mkdirSync(directory);
    writeTaskoidJsonAtomically(join(directory, '.taskoid.json'), { version: 1, declined: true, askedAt: '2026-11-07' });
    expect(readFileSync(join(directory, '.taskoid.json'), 'utf8')).toBe('{\n  "version": 1,\n  "declined": true,\n  "askedAt": "2026-11-07"\n}\n');
    expect(readdirSync(directory)).toEqual(['.taskoid.json']);
  });

  it('removes the temp file when the target is in the way', () => {
    const directory = join(root, 'write-fail');
    mkdirSync(join(directory, '.taskoid.json'), { recursive: true });
    writeFileSync(join(directory, '.taskoid.json', 'keep'), '');
    expect(() => {
      writeTaskoidJsonAtomically(join(directory, '.taskoid.json'), { version: 1, declined: true, askedAt: '2026-11-07' });
    }).toThrow();
    expect(readdirSync(directory)).toEqual(['.taskoid.json']);
  });

  it('refuses a file that appeared since the check, keeping its contents', () => {
    const directory = join(root, 'write-race');
    mkdirSync(directory);
    writeFileSync(join(directory, '.taskoid.json'), '{"keep":true}\n');
    expect(() => {
      writeTaskoidJsonAtomically(join(directory, '.taskoid.json'), { version: 1, declined: true, askedAt: '2026-11-07' });
    }).toThrow(expect.objectContaining({ code: 'EEXIST' }));
    expect(readFileSync(join(directory, '.taskoid.json'), 'utf8')).toBe('{"keep":true}\n');
    expect(readdirSync(directory)).toEqual(['.taskoid.json']);
  });

  it('refuses a dangling symlink and leaves it in place', () => {
    const directory = join(root, 'write-symlink');
    mkdirSync(directory);
    symlinkSync(join(directory, 'elsewhere.json'), join(directory, '.taskoid.json'));
    expect(() => {
      writeTaskoidJsonAtomically(join(directory, '.taskoid.json'), { version: 1, declined: true, askedAt: '2026-11-07' });
    }).toThrow(expect.objectContaining({ code: 'EEXIST' }));
    expect(lstatSync(join(directory, '.taskoid.json')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(directory, '.taskoid.json'))).toBe(join(directory, 'elsewhere.json'));
    expect(readdirSync(directory)).toEqual(['.taskoid.json']);
  });
});
