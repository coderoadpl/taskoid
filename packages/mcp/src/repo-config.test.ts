import { describe, expect, it } from 'vitest';

import { findRepoConfig, type ReadTextFile } from './repo-config.js';

const files = (entries: Record<string, string>): ReadTextFile => async (path) => entries[path] ?? null;

const project = { version: 1, workspaceId: 'wsp_01hw938nkre008000000000001', mode: 'project', projectId: 'prj_01hw938nkre008000000000002' };

describe('findRepoConfig', () => {
  it('walks up from cwd to the nearest .taskoid.json', async () => {
    const result = await findRepoConfig('/home/me/repo/packages/app', files({ '/home/me/repo/.taskoid.json': JSON.stringify(project) }));
    expect(result).toEqual({ ok: true, value: { path: '/home/me/repo/.taskoid.json', config: project } });
  });

  it('returns null when no ancestor has one, including the filesystem root', async () => {
    expect(await findRepoConfig('/a/b', files({}))).toEqual({ ok: true, value: null });
    expect(await findRepoConfig('/a', files({ '/.taskoid.json': JSON.stringify({ version: 1, declined: true, askedAt: '2026-12-01' }) })))
      .toMatchObject({ ok: true, value: { path: '/.taskoid.json', config: { declined: true } } });
  });

  it('rejects malformed JSON and files that do not match the schema', async () => {
    expect(await findRepoConfig('/r', files({ '/r/.taskoid.json': '{' }))).toMatchObject({ ok: false, error: { code: 'validation' } });
    expect(await findRepoConfig('/r', files({ '/r/.taskoid.json': JSON.stringify({ ...project, projectId: 'INB' }) })))
      .toMatchObject({ ok: false, error: { code: 'validation' } });
  });
});
