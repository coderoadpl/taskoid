import { describe, expect, it } from 'vitest';

import { findRepoConfig, type EntryKind, type RepoFs } from './repo-config.js';

interface Tree {
  files?: Record<string, string>;
  directories?: string[];
  links?: Record<string, string>;
  other?: string[];
  worktrees?: Record<string, string>;
  gitTops?: Record<string, string | null>;
}

const parentsOf = (path: string) => {
  const parts = path.split('/').filter((part) => part !== '');
  return parts.map((_, depth) => `/${parts.slice(0, depth + 1).join('/')}`);
};

const fakeFs = (tree: Tree): RepoFs & { reads: string[] } => {
  const files = tree.files ?? {};
  const links = tree.links ?? {};
  const directories = new Set([
    '/', ...(tree.directories ?? []).flatMap(parentsOf),
    ...[...Object.keys(files), ...Object.keys(links), ...(tree.other ?? [])].flatMap((path) => parentsOf(path).slice(0, -1)),
  ]);
  const reads: string[] = [];
  const kindOf = (path: string): EntryKind | null => {
    if (links[path] !== undefined || (tree.other ?? []).includes(path)) return 'other';
    if (files[path] !== undefined) return 'file';
    return directories.has(path) ? 'directory' : null;
  };
  return {
    reads,
    realpath: async (path) => {
      const normalized = `/${path.split('/').reduce<string[]>((parts, part) => {
        if (part === '..') return parts.slice(0, -1);
        return part === '' || part === '.' ? parts : [...parts, part];
      }, []).join('/')}`;
      const resolved = links[normalized] ?? normalized;
      return kindOf(resolved) === null ? null : resolved;
    },
    lstat: async (path) => kindOf(path),
    readText: async (path) => {
      reads.push(path);
      const text = files[path];
      if (text === undefined) throw new Error(`ENOENT ${path}`);
      return text;
    },
    listWorktrees: async (directory) => tree.worktrees?.[directory] ?? null,
    gitTopLevel: async (directory) => {
      const listed = tree.gitTops?.[directory];
      if (listed !== undefined) return listed;
      return kindOf(`${directory}/.git`) === 'directory' ? directory : null;
    },
  };
};

const listing = (main: string, worktree: string, bare = false) =>
  `worktree ${main}\n${bare ? 'bare' : 'HEAD 0123\nbranch refs/heads/main'}\n\nworktree ${worktree}\nHEAD 4567\nbranch refs/heads/wt\n`;

const project = { version: 1, workspaceId: 'wsp_01hw938nkre008000000000001', mode: 'project', projectId: 'prj_01hw938nkre008000000000002' };
const declined = { version: 1, declined: true, askedAt: '2026-12-01' };
const config = (value: unknown) => JSON.stringify(value);
const validationError = { ok: false, error: { code: 'validation' } };

describe('findRepoConfig', () => {
  it('reads the config at the git top level from a nested directory', async () => {
    const fs = fakeFs({ directories: ['/home/me/repo/.git', '/home/me/repo/packages/app'], files: { '/home/me/repo/.taskoid.json': config(project) } });
    expect(await findRepoConfig('/home/me/repo/packages/app', fs)).toEqual({ ok: true, value: { path: '/home/me/repo/.taskoid.json', config: project } });
  });

  it('never climbs past an unmapped repository', async () => {
    const fs = fakeFs({ directories: ['/home/me/repo/.git'], files: { '/home/me/.taskoid.json': config(project) } });
    expect(await findRepoConfig('/home/me/repo', fs)).toEqual({ ok: true, value: null });
    expect(fs.reads).toEqual([]);
  });

  it('walks every ancestor when cwd is outside a repository', async () => {
    expect(await findRepoConfig('/a/b', fakeFs({ directories: ['/a/b'] }))).toEqual({ ok: true, value: null });
    expect(await findRepoConfig('/a', fakeFs({ directories: ['/a'], files: { '/.taskoid.json': config(declined) } })))
      .toMatchObject({ ok: true, value: { path: '/.taskoid.json', config: { declined: true } } });
  });

  it('prefers the main checkout of a linked worktree over the worktree itself', async () => {
    const fs = fakeFs({
      directories: ['/repo/.git/worktrees/wt'],
      files: {
        '/wt/.git': 'gitdir: /repo/.git/worktrees/wt\n', '/repo/.git/worktrees/wt/commondir': '../..\n',
        '/repo/.taskoid.json': config(project), '/wt/.taskoid.json': config(declined),
      },
      worktrees: { '/wt': listing('/repo', '/wt') },
    });
    expect(await findRepoConfig('/wt', fs)).toMatchObject({ ok: true, value: { path: '/repo/.taskoid.json' } });
  });

  it('falls back to the worktree config when the main checkout has none', async () => {
    const fs = fakeFs({
      directories: ['/repo/.git/worktrees/wt'],
      files: { '/wt/.git': 'gitdir: /repo/.git/worktrees/wt', '/repo/.git/worktrees/wt/commondir': '../..', '/wt/.taskoid.json': config(declined) },
      worktrees: { '/wt': listing('/repo', '/wt') },
    });
    expect(await findRepoConfig('/wt', fs)).toMatchObject({ ok: true, value: { path: '/wt/.taskoid.json' } });
  });

  it('treats a .git file without commondir (a submodule) as its own top level', async () => {
    const fs = fakeFs({ directories: ['/repo/.git/modules/sub'], files: { '/repo/sub/.git': 'gitdir: ../.git/modules/sub', '/repo/.taskoid.json': config(project) } });
    expect(await findRepoConfig('/repo/sub', fs)).toEqual({ ok: true, value: null });
  });

  it('fails closed on a corrupt .git or a worktree with a separate git dir', async () => {
    expect(await findRepoConfig('/wt', fakeFs({ files: { '/wt/.git': 'nonsense' } }))).toMatchObject(validationError);
    expect(await findRepoConfig('/wt', fakeFs({ files: { '/wt/.git': 'gitdir: /missing' } }))).toMatchObject(validationError);
    expect(await findRepoConfig('/wt', fakeFs({ directories: ['/wt'], other: ['/wt/.git'] }))).toMatchObject(validationError);
    const separate = fakeFs({
      directories: ['/store/repo.git/worktrees/wt'],
      files: { '/wt/.git': 'gitdir: /store/repo.git/worktrees/wt', '/store/repo.git/worktrees/wt/commondir': '../..', '/store/.taskoid.json': config(project) },
    });
    expect(await findRepoConfig('/wt', separate)).toMatchObject(validationError);
    expect(separate.reads).not.toContain('/store/.taskoid.json');
  });

  describe('a main checkout created with --separate-git-dir', () => {
    const tree = (worktrees: Record<string, string> | undefined): Tree => ({
      directories: ['/tmp/ext/.git/worktrees/wt', '/home/me/main'],
      files: {
        '/home/me/main/.git': 'gitdir: /tmp/ext/.git\n', '/wt/.git': 'gitdir: /tmp/ext/.git/worktrees/wt\n',
        '/tmp/ext/.git/worktrees/wt/commondir': '../..\n',
        '/tmp/ext/.taskoid.json': config(declined), '/home/me/main/.taskoid.json': config(project),
      },
      ...(worktrees === undefined ? {} : { worktrees }),
    });

    it('never takes the parent of the external git dir as the main checkout', async () => {
      for (const worktrees of [undefined, { '/wt': listing('/elsewhere', '/wt') }, { '/wt': listing('/tmp/ext/.git', '/wt', true) }]) {
        const fs = fakeFs(tree(worktrees));
        expect(await findRepoConfig('/wt', fs)).toMatchObject(validationError);
        expect(fs.reads).not.toContain('/tmp/ext/.taskoid.json');
      }
    });

    it('accepts the main checkout git lists when its .git file points at the common dir', async () => {
      const fs = fakeFs(tree({ '/wt': listing('/home/me/main', '/wt') }));
      expect(await findRepoConfig('/wt', fs)).toMatchObject({ ok: true, value: { path: '/home/me/main/.taskoid.json' } });
      expect(fs.reads).not.toContain('/tmp/ext/.taskoid.json');
    });
  });

  it('resolves cwd through symlinks and rejects a symlinked or non-regular config', async () => {
    const linkedCwd = fakeFs({ directories: ['/real/repo/.git'], links: { '/link': '/real/repo' }, files: { '/real/repo/.taskoid.json': config(project) } });
    expect(await findRepoConfig('/link', linkedCwd)).toMatchObject({ ok: true, value: { path: '/real/repo/.taskoid.json' } });
    const linkedConfig = fakeFs({ directories: ['/r/.git'], links: { '/r/.taskoid.json': '/etc/passwd' }, files: { '/etc/passwd': config(project) } });
    expect(await findRepoConfig('/r', linkedConfig)).toMatchObject(validationError);
    expect(await findRepoConfig('/r', fakeFs({ directories: ['/r/.git', '/r/.taskoid.json'] }))).toMatchObject(validationError);
    expect(await findRepoConfig('/missing', fakeFs({}))).toMatchObject(validationError);
  });

  it('never falls back past an invalid primary config', async () => {
    const fs = fakeFs({
      directories: ['/repo/.git/worktrees/wt'],
      files: {
        '/wt/.git': 'gitdir: /repo/.git/worktrees/wt', '/repo/.git/worktrees/wt/commondir': '../..',
        '/repo/.taskoid.json': '{', '/wt/.taskoid.json': config(project),
      },
      worktrees: { '/wt': listing('/repo', '/wt') },
    });
    expect(await findRepoConfig('/wt', fs)).toMatchObject(validationError);
  });

  it('accepts the .taskoid.json that migrate todoist-json writes, with a workspace slug', async () => {
    const migrated = { version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_01hw938nkre008000000000002', displayName: 'App' };
    const shared = { version: 1, workspaceId: 'acme', mode: 'shared', routes: [{ projectId: 'prj_01hw938nkre008000000000002', label: 'Notes' }] };
    for (const value of [migrated, shared]) {
      const fs = fakeFs({ directories: ['/r/.git'], files: { '/r/.taskoid.json': config(value) } });
      expect(await findRepoConfig('/r', fs)).toEqual({ ok: true, value: { path: '/r/.taskoid.json', config: value } });
    }
  });

  it('fails closed on a .git directory that git does not recognise as this repository', async () => {
    for (const gitTops of [{ '/r': null }, { '/r': '/' }]) {
      const fs = fakeFs({ directories: ['/r/.git'], files: { '/r/.taskoid.json': config(project), '/.taskoid.json': config(declined) }, gitTops });
      expect(await findRepoConfig('/r', fs)).toMatchObject(validationError);
      expect(fs.reads).toEqual([]);
    }
  });

  it('rejects malformed JSON, schema mismatches and oversized files', async () => {
    const at = (text: string) => findRepoConfig('/r', fakeFs({ directories: ['/r/.git'], files: { '/r/.taskoid.json': text } }));
    expect(await at('{')).toMatchObject(validationError);
    expect(await at(config({ ...project, mode: 'team' }))).toMatchObject(validationError);
    expect(await at(config({ ...project, sessionLogTaskId: '123' }))).toMatchObject(validationError);
    expect(await at(' '.repeat(70_000))).toMatchObject(validationError);
  });
});
