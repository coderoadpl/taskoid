import { describe, expect, it } from 'vitest';

import { validation } from './errors.js';

import { convertTodoistJson, planTodoistJsonMigration, todoistProjectMapSchema, type TodoistJsonCandidate } from './todoist-json-migration.js';

const options = { workspaceId: 'acme', origin: 'https://taskoid.example' };
const PRJ_A = 'prj_01j2g00000e008000000000001';
const PRJ_B = 'prj_01j2g00000e008000000000002';

const converted = (source: unknown, conversionOptions: Parameters<typeof convertTodoistJson>[1] = options) => {
  const result = convertTodoistJson(source, conversionOptions);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
};

const failure = (source: unknown, conversionOptions: Parameters<typeof convertTodoistJson>[1] = options) => {
  const result = convertTodoistJson(source, conversionOptions);
  if (result.ok) throw new Error('expected a failure');
  return result.error;
};

describe('convertTodoistJson — single project', () => {
  it('maps a project file and keeps the Todoist id with a warning when no map is given', () => {
    const { taskoidJson, warnings } = converted({
      projectId: '6Jf8',
      projectName: 'Taskoid',
      sessionLogTaskId: '9xyz',
      sections: { todo: 's1' },
      sensitive: true,
    });
    expect(taskoidJson).toEqual({
      version: 1, origin: 'https://taskoid.example', workspaceId: 'acme', mode: 'project', projectId: '6Jf8', displayName: 'Taskoid',
    });
    expect(warnings.map((warning) => [warning.code, warning.path])).toEqual([
      ['fields-dropped', '$'],
      ['sensitive-dropped', '$.sensitive'],
      ['project-id-kept', '$.projectId'],
    ]);
    expect(warnings[0]?.message).toBe('Not carried into .taskoid.json: sections, sessionLogTaskId');
  });

  it('prefers displayName and carries defaultLabelIds', () => {
    const { taskoidJson } = converted(
      { projectId: 'a', projectName: 'Raw', displayName: ' Shown ', defaultLabelIds: ['l1'] },
      { workspaceId: 'acme', projectMap: { a: 'prj_a' } },
    );
    expect(taskoidJson).toEqual({ version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_a', displayName: 'Shown', defaultLabelIds: ['l1'] });
  });

  it('omits the display name when neither name is set', () => {
    expect(converted({ projectId: 'a', projectName: '  ' }, { workspaceId: 'acme' }).taskoidJson)
      .toEqual({ version: 1, workspaceId: 'acme', mode: 'project', projectId: 'a' });
  });

  it('drops label names with a warning', () => {
    const { taskoidJson, warnings } = converted({ projectId: 'a', defaultLabels: ['ig-archive'] });
    expect(taskoidJson).not.toHaveProperty('defaultLabelIds');
    expect(warnings).toContainEqual(expect.objectContaining({ code: 'default-labels-dropped', path: '$.defaultLabels' }));
  });

  it('never turns repositoryUrl or workspaceRoot into the origin', () => {
    const { taskoidJson, warnings } = converted(
      { projectId: 'a', repositoryUrl: 'https://github.com/x/y', workspaceRoot: '/Users/x/book' },
      { workspaceId: 'acme' },
    );
    expect(taskoidJson).not.toHaveProperty('origin');
    expect(warnings[0]?.message).toBe('Not carried into .taskoid.json: repositoryUrl, workspaceRoot');
  });

  it('requires a workspace id', () => {
    const error = failure({ projectId: 'a' }, {});
    expect(error.code).toBe('validation');
    expect(error.details).toEqual({ issues: ['workspaceId: pass --workspace <id>'] });
    expect(failure({ projectId: 'a' }, { workspaceId: '   ' }).code).toBe('validation');
  });

  it('rejects a project id missing from the given map', () => {
    const error = failure({ projectId: 'a' }, { workspaceId: 'acme', projectMap: { b: 'prj_b' } });
    expect(error.message).toBe('Project map is incomplete');
    expect(error.details).toEqual({ issues: ['$.projectId: Todoist project a has no entry in the project map'] });
  });

  it('rejects an invalid origin and an unrecognized shape', () => {
    expect(failure({ projectId: 'a' }, { workspaceId: 'acme', origin: 'https://taskoid.example/path' }).message)
      .toBe('The converted .taskoid.json is invalid');
    expect(failure({ name: 'no id' }).message).toBe('Unrecognized .claude/todoist.json shape');
    expect(failure([]).message).toBe('Unrecognized .claude/todoist.json shape');
    expect(failure({ projectId: 'a', alternatives: 'b' }).code).toBe('validation');
  });
});

describe('convertTodoistJson — declined', () => {
  it('converts a declined marker without a workspace', () => {
    expect(converted({ declined: true, askedAt: '2026-11-07' }, {})).toEqual({
      taskoidJson: { version: 1, declined: true, askedAt: '2026-11-07' },
      warnings: [],
    });
  });

  it('reports extra keys and rejects an unparseable date', () => {
    expect(converted({ declined: true, askedAt: '2026-11-07T08:00:00Z', note: 'x' }, {}).warnings)
      .toEqual([{ code: 'fields-dropped', path: '$', message: 'Not carried into .taskoid.json: note' }]);
    expect(failure({ declined: true, askedAt: 'last week' }, {}).message).toBe('The converted .taskoid.json is invalid');
  });
});

describe('convertTodoistJson — shared', () => {
  it('turns sharedCwd with string and array themes into routes, main project first', () => {
    const { taskoidJson, warnings } = converted({
      projectId: 'main',
      projectName: 'Repositories',
      sharedCwd: true,
      themes: 'misc',
      alternatives: [
        { projectId: 'book', displayName: 'Book', themes: ['chapters', 'edits'], description: 'the manuscript', sensitive: false },
        { projectId: 'ads', projectName: 'Ads', themes: '  ' },
        { projectId: 'bare' },
      ],
    }, { ...options, projectMap: { main: 'prj_main', book: 'prj_book', ads: 'prj_ads', bare: 'prj_bare' } });
    expect(taskoidJson).toEqual({
      version: 1,
      origin: 'https://taskoid.example',
      workspaceId: 'acme',
      mode: 'shared',
      routes: [
        { projectId: 'prj_main', label: 'Repositories', description: 'misc' },
        { projectId: 'prj_book', label: 'Book', description: 'chapters; edits; the manuscript' },
        { projectId: 'prj_ads', label: 'Ads' },
        { projectId: 'prj_bare', label: 'bare' },
      ],
    });
    expect(warnings).toEqual([{ code: 'sensitive-dropped', path: '$.alternatives[0].sensitive', message: expect.stringContaining('false') }]);
  });

  it('treats alternatives without sharedCwd as shared and drops default labels', () => {
    const { taskoidJson, warnings } = converted({
      projectId: 'main', alternatives: [{ projectId: 'alt', note: 'x' }], defaultLabels: ['a'], defaultLabelIds: ['b'],
    });
    expect(taskoidJson).toMatchObject({ mode: 'shared', routes: [{ projectId: 'main', label: 'main' }, { projectId: 'alt', label: 'alt' }] });
    expect(warnings.map((warning) => [warning.code, warning.path])).toEqual([
      ['fields-dropped', '$.alternatives[0]'],
      ['fields-dropped', '$'],
      ['project-id-kept', '$.projectId'],
      ['project-id-kept', '$.alternatives[0].projectId'],
    ]);
  });

  it('merges routes that point at the same project', () => {
    const { taskoidJson, warnings } = converted({
      projectId: 'a', projectName: 'A', sharedCwd: true, themes: 'one',
      alternatives: [{ projectId: 'b', projectName: 'B', themes: 'two' }, { projectId: 'c', projectName: 'C', themes: 'one' }, { projectId: 'd', projectName: 'D' }],
    }, { workspaceId: 'acme', projectMap: { a: 'prj_x', b: 'prj_y', c: 'prj_x', d: 'prj_y' } });
    expect(taskoidJson).toMatchObject({
      routes: [{ projectId: 'prj_x', label: 'A', description: 'one' }, { projectId: 'prj_y', label: 'B', description: 'two' }],
    });
    expect(warnings.filter((warning) => warning.code === 'duplicate-route-merged').map((warning) => warning.path))
      .toEqual(['$.alternatives[1]', '$.alternatives[2]']);
  });

  it('joins distinct descriptions of merged routes', () => {
    const { taskoidJson } = converted({
      projectId: 'a', projectName: 'A', sharedCwd: true, alternatives: [{ projectId: 'b', themes: 'two' }, { projectId: 'c', themes: 'three' }],
    }, { workspaceId: 'acme', projectMap: { a: 'prj_x', b: 'prj_x', c: 'prj_x' } });
    expect(taskoidJson).toMatchObject({ routes: [{ projectId: 'prj_x', label: 'A', description: 'two; three' }] });
  });

  it('lists every id missing from the map', () => {
    const error = failure(
      { projectId: 'a', sharedCwd: true, alternatives: [{ projectId: 'b' }, { projectId: 'c' }] },
      { workspaceId: 'acme', projectMap: { b: 'prj_b' } },
    );
    expect(error.details).toEqual({ issues: [
      '$.projectId: Todoist project a has no entry in the project map',
      '$.alternatives[1].projectId: Todoist project c has no entry in the project map',
    ] });
  });

  it('allows a sharedCwd file without alternatives', () => {
    expect(converted({ projectId: 'a', sharedCwd: true }).taskoidJson).toMatchObject({ mode: 'shared', routes: [{ projectId: 'a', label: 'a' }] });
  });
});

describe('convertTodoistJson — write', () => {
  const write = { ...options, write: true };

  it('refuses raw Todoist ids without a project map and names the flag', () => {
    const single = failure({ projectId: '2203306141' }, write);
    expect(single.message).toBe('Writing needs Taskoid project ids; pass --project-map');
    expect(single.details).toEqual({ issues: ['$.projectId: Todoist project 2203306141 is not a Taskoid project id; pass --project-map'] });
    const shared = failure({ projectId: '1', sharedCwd: true, alternatives: [{ projectId: PRJ_B }, { projectId: '3' }] }, write);
    expect(shared.details).toEqual({ issues: [
      '$.projectId: Todoist project 1 is not a Taskoid project id; pass --project-map',
      '$.alternatives[1].projectId: Todoist project 3 is not a Taskoid project id; pass --project-map',
    ] });
  });

  it('still converts a declined marker and an id that already is a Taskoid project id', () => {
    expect(converted({ declined: true, askedAt: '2026-11-07' }, { write: true }).taskoidJson).toEqual({ version: 1, declined: true, askedAt: '2026-11-07' });
    expect(converted({ projectId: PRJ_A }, write).taskoidJson).toMatchObject({ mode: 'project', projectId: PRJ_A });
  });

  it('writes mapped ids and rejects a map entry that is not a Taskoid project id', () => {
    expect(converted({ projectId: '1', sharedCwd: true, alternatives: [{ projectId: '2' }] }, { ...write, projectMap: { 1: PRJ_A, 2: PRJ_B } }).taskoidJson)
      .toMatchObject({ mode: 'shared', routes: [{ projectId: PRJ_A }, { projectId: PRJ_B }] });
    const error = failure({ projectId: '1' }, { ...write, projectMap: { 1: 'prj_a' } });
    expect(error.message).toBe('Project map is incomplete');
    expect(error.details).toEqual({ issues: ['$.projectId: the project map sends 1 to prj_a, which is not a Taskoid project id'] });
  });

  it('keeps raw ids in a dry run', () => {
    expect(converted({ projectId: '2203306141' }, { ...options, write: false }).taskoidJson).toMatchObject({ projectId: '2203306141' });
  });
});

describe('todoistProjectMapSchema', () => {
  it('maps non-empty ids only', () => {
    expect(todoistProjectMapSchema.safeParse({ a: 'prj_a' }).success).toBe(true);
    expect(todoistProjectMapSchema.safeParse({ a: '' }).success).toBe(false);
    expect(todoistProjectMapSchema.safeParse(['a']).success).toBe(false);
  });
});

describe('planTodoistJsonMigration', () => {
  const candidate = (source: string, target: string, primary: boolean, document: unknown): TodoistJsonCandidate => ({ source, target, primary, document });

  it('keeps the main checkout and marks identical worktree copies as duplicates', () => {
    const plan = planTodoistJsonMigration([
      candidate('/wt/.claude/todoist.json', '/repo/.taskoid.json', false, { projectId: 'a' }),
      candidate('/repo/.claude/todoist.json', '/repo/.taskoid.json', true, { projectId: 'a' }),
      candidate('/clone/.claude/todoist.json', '/clone/.taskoid.json', true, { projectId: 'a' }),
    ], options);
    expect(plan.map((item) => [item.status, item.source])).toEqual([
      ['duplicate', '/wt/.claude/todoist.json'],
      ['convert', '/repo/.claude/todoist.json'],
      ['convert', '/clone/.claude/todoist.json'],
    ]);
    expect(plan[0]).toMatchObject({ duplicateOf: '/repo/.claude/todoist.json' });
  });

  it('flags a differing mapping for the same target as a conflict', () => {
    const plan = planTodoistJsonMigration([
      candidate('/repo/.claude/todoist.json', '/repo/.taskoid.json', true, { projectId: 'a' }),
      candidate('/repo/tools/.claude/todoist.json', '/repo/.taskoid.json', false, { projectId: 'b' }),
    ], options);
    expect(plan[1]).toMatchObject({ status: 'conflict', scope: 'target', conflictsWith: ['/repo/.claude/todoist.json'], taskoidJson: { projectId: 'b' } });
  });

  it('reports invalid documents without blocking the others', () => {
    const plan = planTodoistJsonMigration([
      candidate('/bad/.claude/todoist.json', '/bad/.taskoid.json', true, { nope: true }),
      candidate('/ok/.claude/todoist.json', '/ok/.taskoid.json', true, { declined: true, askedAt: '2026-11-07' }),
      { source: '/unread/.claude/todoist.json', target: '/unread/.taskoid.json', primary: true, error: validation('unreadable') },
    ]);
    expect(plan.map((item) => item.status)).toEqual(['invalid', 'convert', 'invalid']);
    expect(plan[2]).toMatchObject({ error: { message: 'unreadable' } });
  });

  it('blocks a worktree mapping when the main checkout mapping is invalid', () => {
    const plan = planTodoistJsonMigration([
      candidate('/wt/.claude/todoist.json', '/repo/.taskoid.json', false, { projectId: 'a' }),
      { source: '/repo/.claude/todoist.json', target: '/repo/.taskoid.json', primary: true, error: validation('unreadable') },
    ], options);
    expect(plan.map((item) => item.status)).toEqual(['conflict', 'invalid']);
    expect(plan[0]).toMatchObject({ scope: 'target', conflictsWith: ['/repo/.claude/todoist.json'] });
  });

  it('lets a declined main checkout win over a worktree project mapping', () => {
    const plan = planTodoistJsonMigration([
      { source: '/wt/.claude/todoist.json', target: '/repo/.taskoid.json', primary: false, repoKey: 'github.com/x/y', document: { projectId: 'a' } },
      { source: '/repo/.claude/todoist.json', target: '/repo/.taskoid.json', primary: true, repoKey: 'github.com/x/y', document: { declined: true, askedAt: '2026-11-07' } },
    ], options);
    expect(plan.map((item) => item.status)).toEqual(['conflict', 'convert']);
    expect(plan[1]).toMatchObject({ taskoidJson: { declined: true } });
  });

  const clone = (source: string, target: string, repoKey: string | null, document: unknown): TodoistJsonCandidate =>
    ({ source, target, primary: true, repoKey, document });

  it('marks an agreeing clone of the same repository as a duplicate that keeps its own target', () => {
    const plan = planTodoistJsonMigration([
      clone('/a/.claude/todoist.json', '/a/.taskoid.json', 'github.com/x/y', { projectId: 'p' }),
      clone('/b/.claude/todoist.json', '/b/.taskoid.json', 'github.com/x/y', { projectId: 'p' }),
      clone('/c/.claude/todoist.json', '/c/.taskoid.json', null, { projectId: 'p' }),
    ], options);
    expect(plan.map((item) => [item.status, item.target])).toEqual([
      ['convert', '/a/.taskoid.json'], ['duplicate', '/b/.taskoid.json'], ['convert', '/c/.taskoid.json'],
    ]);
    expect(plan[1]).toMatchObject({ scope: 'repository', duplicateOf: '/a/.claude/todoist.json', taskoidJson: { projectId: 'p' } });
  });

  it('flags every disagreeing clone of the same repository as a conflict', () => {
    const plan = planTodoistJsonMigration([
      clone('/a/.claude/todoist.json', '/a/.taskoid.json', 'github.com/x/y', { projectId: 'p' }),
      clone('/b/.claude/todoist.json', '/b/.taskoid.json', 'github.com/x/y', { projectId: 'q' }),
      clone('/c/.claude/todoist.json', '/c/.taskoid.json', 'github.com/x/y', { projectId: 'p' }),
    ], options);
    expect(plan.map((item) => item.status)).toEqual(['conflict', 'conflict', 'conflict']);
    expect(plan[1]).toMatchObject({ scope: 'repository', conflictsWith: ['/a/.claude/todoist.json', '/c/.claude/todoist.json'], taskoidJson: { projectId: 'q' } });
  });

  it('blocks a clone when a sibling clone of the same repository has an incomplete project map or unreadable JSON', () => {
    const incomplete = planTodoistJsonMigration([
      clone('/a/.claude/todoist.json', '/a/.taskoid.json', 'github.com/x/y', { projectId: 'a' }),
      clone('/b/.claude/todoist.json', '/b/.taskoid.json', 'github.com/x/y', { projectId: 'b' }),
    ], { ...options, projectMap: { a: PRJ_A }, write: true });
    expect(incomplete.map((item) => item.status)).toEqual(['conflict', 'invalid']);
    expect(incomplete[0]).toMatchObject({ scope: 'repository', conflictsWith: ['/b/.claude/todoist.json'] });

    const brokenSibling = planTodoistJsonMigration([
      clone('/a/.claude/todoist.json', '/a/.taskoid.json', 'github.com/x/y', { projectId: 'a' }),
      { source: '/b/.claude/todoist.json', target: '/b/.taskoid.json', primary: true, repoKey: 'github.com/x/y', error: validation('unreadable') },
    ], { ...options, projectMap: { a: PRJ_A }, write: true });
    expect(brokenSibling.map((item) => item.status)).toEqual(['conflict', 'invalid']);
    expect(brokenSibling[0]).toMatchObject({ scope: 'repository', conflictsWith: ['/b/.claude/todoist.json'] });
  });

  it('keeps warnings on duplicates and conflicts and carries duplicate warnings onto the winner', () => {
    const plan = planTodoistJsonMigration([
      candidate('/repo/.claude/todoist.json', '/repo/.taskoid.json', true, { projectId: 'a' }),
      candidate('/wt/.claude/todoist.json', '/repo/.taskoid.json', false, { projectId: 'a', sensitive: true }),
      candidate('/wt2/.claude/todoist.json', '/repo/.taskoid.json', false, { projectId: 'b', sensitive: false }),
    ], options);
    const codes = (index: number) => {
      const item = plan[index];
      return item === undefined || item.status === 'invalid' ? [] : item.warnings.map((warning) => warning.code);
    };
    expect(plan.map((item) => item.status)).toEqual(['convert', 'duplicate', 'conflict']);
    expect(codes(0)).toEqual(['project-id-kept', 'sensitive-dropped']);
    expect(codes(1)).toEqual(['sensitive-dropped', 'project-id-kept']);
    expect(codes(2)).toEqual(['sensitive-dropped', 'project-id-kept']);
  });

  it('blocks conflicting non-primary worktrees without a main checkout regardless of order', () => {
    const wt1: TodoistJsonCandidate = {
      source: '/wt1/.claude/todoist.json', target: '/repo/.taskoid.json', primary: false, repoKey: 'github.com/x/y', document: { projectId: 'a' },
    };
    const wt2: TodoistJsonCandidate = {
      source: '/wt2/.claude/todoist.json', target: '/repo/.taskoid.json', primary: false, repoKey: 'github.com/x/y', document: { projectId: 'b' },
    };
    const cloneOther = clone('/clone/.claude/todoist.json', '/clone/.taskoid.json', 'github.com/x/y', { projectId: 'a' });

    const forward = planTodoistJsonMigration([wt1, wt2, cloneOther], options);
    const reversed = planTodoistJsonMigration([wt2, wt1, cloneOther], options);
    expect(forward.map((item) => [item.status, 'scope' in item ? item.scope : null])).toEqual([['conflict', 'target'], ['conflict', 'target'], ['conflict', 'repository']]);
    expect(reversed.map((item) => [item.status, 'scope' in item ? item.scope : null])).toEqual([['conflict', 'target'], ['conflict', 'target'], ['conflict', 'repository']]);
    expect(forward[0]).toMatchObject({ conflictsWith: ['/wt2/.claude/todoist.json'] });
    expect(forward[1]).toMatchObject({ conflictsWith: ['/wt1/.claude/todoist.json'] });

    const withInvalid = planTodoistJsonMigration([
      wt1,
      { source: '/wt2/.claude/todoist.json', target: '/repo/.taskoid.json', primary: false, repoKey: 'github.com/x/y', error: validation('unreadable') },
    ], options);
    expect(withInvalid.map((item) => item.status)).toEqual(['conflict', 'invalid']);
    expect(withInvalid[0]).toMatchObject({ scope: 'target', conflictsWith: ['/wt2/.claude/todoist.json'] });
  });

  it('collects repository keys from agreeing duplicates so clone conflict checks do not depend on input order', () => {
    const wtNoKey: TodoistJsonCandidate = {
      source: '/wt-a/.claude/todoist.json', target: '/repo/.taskoid.json', primary: false, repoKey: null, document: { projectId: 'a' },
    };
    const wtWithKey: TodoistJsonCandidate = {
      source: '/wt-b/.claude/todoist.json', target: '/repo/.taskoid.json', primary: false, repoKey: 'github.com/x/y', document: { projectId: 'a' },
    };
    const disagreeClone = clone('/other/.claude/todoist.json', '/other/.taskoid.json', 'github.com/x/y', { projectId: 'b' });

    const firstNoKey = planTodoistJsonMigration([wtNoKey, wtWithKey, disagreeClone], options);
    const firstWithKey = planTodoistJsonMigration([wtWithKey, wtNoKey, disagreeClone], options);
    expect(firstNoKey.map((item) => [item.status, 'scope' in item ? item.scope : null])).toEqual([
      ['conflict', 'repository'], ['duplicate', 'target'], ['conflict', 'repository'],
    ]);
    expect(firstWithKey.map((item) => [item.status, 'scope' in item ? item.scope : null])).toEqual([
      ['conflict', 'repository'], ['duplicate', 'target'], ['conflict', 'repository'],
    ]);
  });

  it('propagates repository conflicts and duplicates transitively across targets sharing multiple repoKeys', () => {
    const targetAX: TodoistJsonCandidate = {
      source: '/a/.claude/todoist.json', target: '/a/.taskoid.json', primary: true, repoKey: 'x', document: { projectId: 'a' },
    };
    const targetAY: TodoistJsonCandidate = {
      source: '/a-wt/.claude/todoist.json', target: '/a/.taskoid.json', primary: false, repoKey: 'y', document: { projectId: 'a', sensitive: true },
    };
    const cloneBDisagree = clone('/b/.claude/todoist.json', '/b/.taskoid.json', 'x', { projectId: 'b' });
    const cloneCAgree = clone('/c/.claude/todoist.json', '/c/.taskoid.json', 'y', { projectId: 'a' });

    for (const order of [
      [targetAX, targetAY, cloneBDisagree, cloneCAgree],
      [cloneCAgree, targetAY, targetAX, cloneBDisagree],
      [cloneBDisagree, cloneCAgree, targetAX, targetAY],
    ]) {
      const plan = planTodoistJsonMigration(order, options);
      expect(plan.filter((item) => item.status === 'convert')).toEqual([]);
      expect(plan.filter((item) => item.status === 'duplicate' && item.scope === 'repository')).toEqual([]);
      const conflicts = plan.filter((item) => item.status === 'conflict' && item.scope === 'repository');
      expect(conflicts.map((item) => item.target).sort()).toEqual(['/a/.taskoid.json', '/b/.taskoid.json', '/c/.taskoid.json']);
    }

    const withInvalidSibling = planTodoistJsonMigration([
      cloneCAgree,
      targetAX,
      targetAY,
      { source: '/b/.claude/todoist.json', target: '/b/.taskoid.json', primary: true, repoKey: 'x', error: validation('unreadable') },
    ], options);
    expect(withInvalidSibling.map((item) => [item.status, 'scope' in item ? item.scope : null])).toEqual([
      ['conflict', 'repository'], ['conflict', 'repository'], ['duplicate', 'target'], ['invalid', null],
    ]);

    const allAgree = planTodoistJsonMigration([
      targetAX,
      targetAY,
      clone('/b/.claude/todoist.json', '/b/.taskoid.json', 'x', { projectId: 'a' }),
      { ...cloneCAgree, document: { projectId: 'a', archived: true } },
    ], options);
    expect(allAgree.map((item) => [item.status, 'scope' in item ? item.scope : null])).toEqual([
      ['convert', null], ['duplicate', 'target'], ['duplicate', 'repository'], ['duplicate', 'repository'],
    ]);
    expect(allAgree[0]?.status === 'convert' ? allAgree[0].warnings.map((w) => w.code) : []).toEqual([
      'project-id-kept', 'sensitive-dropped', 'fields-dropped',
    ]);
  });

  it('tracks unresolved losing entries at a winning target when they carry a distinct repoKey', () => {
    const targetWinnerZ: TodoistJsonCandidate = {
      source: '/t/.claude/todoist.json', target: '/t/.taskoid.json', primary: true, repoKey: 'z', document: { projectId: 'a' },
    };
    const loserDifferentKey: TodoistJsonCandidate = {
      source: '/t-wt-y/.claude/todoist.json', target: '/t/.taskoid.json', primary: false, repoKey: 'y', document: { projectId: 'b' },
    };
    const loserSameKey: TodoistJsonCandidate = {
      source: '/t-wt-z/.claude/todoist.json', target: '/t/.taskoid.json', primary: false, repoKey: 'z', document: { projectId: 'b' },
    };
    const cloneAX: TodoistJsonCandidate = {
      source: '/a/.claude/todoist.json', target: '/a/.taskoid.json', primary: true, repoKey: 'x', document: { projectId: 'a' },
    };
    const cloneAY: TodoistJsonCandidate = {
      source: '/a-wt/.claude/todoist.json', target: '/a/.taskoid.json', primary: false, repoKey: 'y', document: { projectId: 'a' },
    };
    const cloneBX = clone('/b/.claude/todoist.json', '/b/.taskoid.json', 'x', { projectId: 'a' });

    const plan = planTodoistJsonMigration([targetWinnerZ, loserDifferentKey, loserSameKey, cloneAX, cloneAY, cloneBX], options);
    expect(plan.map((item) => [item.source, item.status, 'scope' in item ? item.scope : null])).toEqual([
      ['/t/.claude/todoist.json', 'convert', null],
      ['/t-wt-y/.claude/todoist.json', 'conflict', 'target'],
      ['/t-wt-z/.claude/todoist.json', 'conflict', 'target'],
      ['/a/.claude/todoist.json', 'conflict', 'repository'],
      ['/a-wt/.claude/todoist.json', 'duplicate', 'target'],
      ['/b/.claude/todoist.json', 'conflict', 'repository'],
    ]);
    expect(plan[3]).toMatchObject({ conflictsWith: ['/b/.claude/todoist.json', '/t-wt-y/.claude/todoist.json'] });
    expect(plan[5]).toMatchObject({ conflictsWith: ['/a/.claude/todoist.json', '/t-wt-y/.claude/todoist.json'] });
  });

  it('keeps losing entries under a key shared only with target duplicates in unresolved repository conflicts', () => {
    const targetWinnerZ: TodoistJsonCandidate = {
      source: '/t/.claude/todoist.json', target: '/t/.taskoid.json', primary: true, repoKey: 'z', document: { projectId: 'a' },
    };
    const dupAtTargetY: TodoistJsonCandidate = {
      source: '/t-wt-dup/.claude/todoist.json', target: '/t/.taskoid.json', primary: false, repoKey: 'y', document: { projectId: 'a' },
    };
    const loserY: TodoistJsonCandidate = {
      source: '/t-wt-bad/.claude/todoist.json', target: '/t/.taskoid.json', primary: false, repoKey: 'y', document: { projectId: 'b' },
    };
    const cloneC = clone('/c/.claude/todoist.json', '/c/.taskoid.json', 'y', { projectId: 'a' });

    const plan = planTodoistJsonMigration([targetWinnerZ, dupAtTargetY, loserY, cloneC], options);
    expect(plan.map((item) => [item.source, item.status, 'scope' in item ? item.scope : null])).toEqual([
      ['/t/.claude/todoist.json', 'conflict', 'repository'],
      ['/t-wt-dup/.claude/todoist.json', 'duplicate', 'target'],
      ['/t-wt-bad/.claude/todoist.json', 'conflict', 'target'],
      ['/c/.claude/todoist.json', 'conflict', 'repository'],
    ]);
    expect(plan[3]).toMatchObject({ conflictsWith: ['/t/.claude/todoist.json', '/t-wt-bad/.claude/todoist.json'] });
  });
});
