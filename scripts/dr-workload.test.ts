import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createCliAgent, DEMO_CREDENTIAL, displayCommand, redactSecrets } from './cli-agent.js';
import { assertDrWorkloadPresent, diffDrStates, diffTableCounts, drStateSchema, parseTableCounts } from './dr-workload.js';

const event = (action: string, id = action) => ({ id, action, entityId: 'tsk_x' });
const state = drStateSchema.parse({
  projects: [{ key: 'DRILL' }],
  labels: [],
  tasks: [{ id: 'tsk_1' }],
  trash: [],
  audit: ['task.create', 'task.update', 'task.completed', 'task.revert'].map((action) => event(action)),
});

describe('drill state comparison', () => {
  it('finds no difference between identical captures', () => {
    expect(diffDrStates(state, drStateSchema.parse(JSON.parse(JSON.stringify(state))))).toEqual([]);
  });

  it('names the collections that differ by size or content', () => {
    const changed = { ...state, tasks: [{ id: 'tsk_2' }], audit: state.audit.slice(1) };
    expect(diffDrStates(state, changed)).toEqual([
      'tasks: expected 1 rows, restored 1 rows with different content',
      'audit: expected 4 rows, restored 3 rows',
    ]);
  });

  it('requires the workload to be visible in the capture', () => {
    expect(() => assertDrWorkloadPresent(state)).not.toThrow();
    expect(() => assertDrWorkloadPresent({ ...state, audit: [event('task.create')] })).toThrow(/task.update/);
    expect(() => assertDrWorkloadPresent({ ...state, projects: [] })).toThrow(/DRILL/);
  });
});

describe('table counts', () => {
  it('parses psql unaligned output', () => {
    expect(parseTableCounts('public.tasks|3\ndrizzle.__drizzle_migrations|20\n\n')).toEqual({ 'public.tasks': 3, 'drizzle.__drizzle_migrations': 20 });
    expect(() => parseTableCounts('public.tasks 3')).toThrow(/not a table count line/);
  });

  it('reports missing tables and differing counts', () => {
    expect(diffTableCounts({ 'public.tasks': 3, 'public.labels': 1 }, { 'public.tasks': 3, 'public.labels': 1 })).toEqual([]);
    expect(diffTableCounts({ 'public.tasks': 3, 'public.labels': 1 }, { 'public.tasks': 2, 'public.extra': 0 })).toEqual([
      'public.extra: expected no table, restored 0',
      'public.labels: expected 1, restored no table',
      'public.tasks: expected 3, restored 2',
    ]);
  });
});

describe('command echo', () => {
  it('prints a copy-pasteable command line', () => {
    expect(displayCommand(['task', 'add', "Write the runbook's draft", '--label', 'lbl_1'])).toBe(`taskoid --json task add 'Write the runbook'\\''s draft' --label lbl_1`);
  });

  it('never echoes a password or a session token', () => {
    expect(displayCommand(['login', '--email', 'a@b.test', '--password', 'hunter2'])).toBe(`taskoid --json login --email a@b.test --password '<redacted>'`);
    expect(redactSecrets({ ok: true, data: { token: 'abc', nested: [{ password: 'x', title: 'kept' }], count: 1 } }))
      .toEqual({ ok: true, data: { token: '<redacted>', nested: [{ password: '<redacted>', title: 'kept' }], count: 1 } });
  });
});

describe('credentials on the CLI command line', () => {
  const agent = createCliAgent({ baseUrl: 'http://127.0.0.1:1', tenant: 'acme', home: '/nonexistent' });

  it.each([
    ['login', '--email', 'ops@example.test', '--password', 'operator-secret'],
    ['me', 'password', '--current-password', 'operator-secret', '--new-password', DEMO_CREDENTIAL.password],
  ])('refuses to spawn the CLI with a real password in its argv (%s)', async (...args) => {
    await expect(agent.ok(args, z.unknown())).rejects.toThrow(/refusing to pass --(current-)?password on a command line/);
  });
});
