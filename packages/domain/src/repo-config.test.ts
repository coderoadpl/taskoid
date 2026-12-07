import { describe, expect, it } from 'vitest';

import { safeParseTaskoidJson, taskoidJsonSchema } from './repo-config.js';

const project = {
  version: 1,
  origin: 'https://taskoid.example',
  workspaceId: 'acme',
  mode: 'project',
  projectId: 'prj_1',
  displayName: 'Taskoid',
  defaultLabelIds: ['lbl_1'],
};

const shared = {
  version: 1,
  workspaceId: 'acme',
  mode: 'shared',
  routes: [{ projectId: 'prj_1', label: 'Book', description: 'chapters' }, { projectId: 'prj_2', label: 'Blog' }],
};

describe('taskoidJsonSchema', () => {
  it('accepts the three §24.8 shapes', () => {
    expect(taskoidJsonSchema.parse(project)).toEqual(project);
    expect(taskoidJsonSchema.parse(shared)).toEqual(shared);
    expect(taskoidJsonSchema.parse({ version: 1, declined: true, askedAt: '2026-11-07' })).toEqual({ version: 1, declined: true, askedAt: '2026-11-07' });
    expect(taskoidJsonSchema.safeParse({ version: 1, declined: true, askedAt: '2026-11-07T10:00:00+01:00' }).success).toBe(true);
  });

  it('accepts a project mapping without the optional fields', () => {
    expect(taskoidJsonSchema.safeParse({ version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_1' }).success).toBe(true);
  });

  it('rejects sensitivity, which is a server-side project property', () => {
    expect(taskoidJsonSchema.safeParse({ ...project, sensitivity: 'private' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...shared, routes: [{ projectId: 'prj_1', label: 'Book', sensitivity: 'private' }] }).success).toBe(false);
  });

  it('rejects unknown keys, wrong versions and mixed shapes', () => {
    expect(taskoidJsonSchema.safeParse({ ...project, sessionLogTaskId: '1' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...project, version: 2 }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...project, routes: shared.routes }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...shared, mode: 'project' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ version: 1, declined: true, askedAt: '2026-11-07', workspaceId: 'acme' }).success).toBe(false);
  });

  it('requires a canonical origin', () => {
    expect(taskoidJsonSchema.safeParse({ ...project, origin: 'https://taskoid.example/api' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...project, origin: 'https://taskoid.example/' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...project, origin: 'not a url' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...project, origin: 'http://localhost:46317' }).success).toBe(true);
  });

  it('rejects an invalid askedAt, an empty route list and blank ids', () => {
    expect(taskoidJsonSchema.safeParse({ version: 1, declined: true, askedAt: 'yesterday' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ version: 1, declined: false, askedAt: '2026-11-07' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...shared, routes: [] }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...project, projectId: '  ' }).success).toBe(false);
    expect(taskoidJsonSchema.safeParse({ ...project, workspaceId: '' }).success).toBe(false);
  });

  it('caps the label ids and the routes', () => {
    expect(taskoidJsonSchema.safeParse({ ...project, defaultLabelIds: Array.from({ length: 51 }, (_, index) => `lbl_${String(index)}`) }).success).toBe(false);
    const routes = Array.from({ length: 101 }, (_, index) => ({ projectId: `prj_${String(index)}`, label: `P${String(index)}` }));
    expect(taskoidJsonSchema.safeParse({ ...shared, routes }).success).toBe(false);
  });
});

describe('safeParseTaskoidJson', () => {
  const issuePaths = (raw: unknown): string[] => {
    const parsed = safeParseTaskoidJson(raw);
    return parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
  };

  it('reports issues against the shape the document claims', () => {
    expect(issuePaths({ ...project, sensitivity: 'private' })).toEqual([':unrecognized_keys']);
    expect(issuePaths({ ...shared, routes: [] })).toEqual(['routes:too_small']);
    expect(issuePaths({ version: 1, declined: true, askedAt: 'soon' })).toEqual(['askedAt:invalid_union']);
    expect(issuePaths('text')).toEqual([':invalid_type']);
    expect(issuePaths(null)).toEqual([':invalid_type']);
  });

  it('parses every valid shape', () => {
    expect(safeParseTaskoidJson(project).data).toEqual(project);
    expect(safeParseTaskoidJson(shared).data).toEqual(shared);
  });
});
