import { z } from 'zod';

import {
  auditPageSchema,
  auditRevertOutputSchema,
  labelWireSchema,
  labelsListOutputSchema,
  pageSchema,
  projectWireSchema,
  sectionWireSchema,
  taskCreateOutputSchema,
  tasksListOutputSchema,
  trashPageSchema,
} from '@taskoid/contract';

import { DEMO_CREDENTIAL, type CliAgent } from './cli-agent.js';
import { assert } from './smoke-cli.js';

export const DR_PROJECT_KEY = 'DRILL';

export const drStateSchema = z.object({
  projects: z.array(z.unknown()),
  labels: z.array(z.unknown()),
  tasks: z.array(z.unknown()),
  trash: z.array(z.unknown()),
  audit: z.array(z.object({ id: z.string(), action: z.string(), entityId: z.string() }).loose()),
});
export type DrState = z.infer<typeof drStateSchema>;

export const signIn = async (agent: CliAgent): Promise<void> => {
  await agent.ok(['login', '--email', DEMO_CREDENTIAL.email, '--password', DEMO_CREDENTIAL.password], z.unknown());
};

export const writeDrWorkload = async (agent: CliAgent): Promise<void> => {
  const project = await agent.ok(['project', 'add', '--key', DR_PROJECT_KEY, '--name', 'Disaster recovery drill'], projectWireSchema);
  const sections = [];
  for (const name of ['Backlog', 'Doing']) {
    sections.push(await agent.ok(['section', 'add', '--project', project.id, '--name', name], sectionWireSchema));
  }
  const [backlog, doing] = sections;
  assert(backlog !== undefined && doing !== undefined, 'both drill sections must exist');
  const urgent = await agent.ok(['label', 'add', 'dr-urgent'], labelWireSchema);
  const ops = await agent.ok(['label', 'add', 'dr-ops'], labelWireSchema);
  const spec = (await agent.ok(['task', 'add', 'Write the restore runbook', '--project', project.id, '--label', urgent.id, '--label', ops.id], taskCreateOutputSchema)).task;
  const review = (await agent.ok(['task', 'add', 'Review the restore runbook', '--project', project.id, '--label', ops.id], taskCreateOutputSchema)).task;
  const subtask = (await agent.ok(['task', 'add', 'Time the drill', '--project', project.id, '--parent', spec.id], taskCreateOutputSchema)).task;
  await agent.ok(['task', 'move', review.id, '--section', backlog.id], taskCreateOutputSchema);
  const moved = (await agent.ok(['task', 'move', review.id, '--section', doing.id], taskCreateOutputSchema)).task;
  assert(moved.sectionId === doing.id, 'the drill move must land in the Doing section');
  await agent.ok(['task', 'complete', subtask.id], taskCreateOutputSchema);
  const completed = (await agent.ok(['task', 'complete', spec.id], taskCreateOutputSchema)).task;
  assert(completed.completedAt !== null, 'the drill task must be completed');
  await agent.ok(['task', 'update', review.id, '--title', 'Review the runbook (draft title)'], taskCreateOutputSchema);
  const audit = await agent.ok(['audit', 'list', '--all'], auditPageSchema);
  const rename = audit.items.filter((event) => event.entityId === review.id && event.action === 'task.update').at(-1);
  assert(rename !== undefined, 'the drill rename must be audited');
  const reverted = await agent.ok(['audit', 'revert', rename.id], auditRevertOutputSchema);
  assert('title' in reverted.entity && reverted.entity.title === 'Review the restore runbook', 'audit revert must restore the drill title');
};

export const captureDrState = async (agent: CliAgent): Promise<DrState> => {
  const projects = await agent.ok(['project', 'list', '--all', '--include-archived'], pageSchema(projectWireSchema));
  const labels = await agent.ok(['label', 'list'], labelsListOutputSchema);
  const tasks = await agent.ok(['task', 'list', '--all'], tasksListOutputSchema);
  const trash = await agent.ok(['trash', 'list', '--all'], trashPageSchema);
  const audit = await agent.ok(['audit', 'list', '--all'], auditPageSchema);
  return drStateSchema.parse({ projects: projects.items, labels: labels.items, tasks: tasks.items, trash: trash.items, audit: audit.items });
};

export const assertDrWorkloadPresent = (state: DrState): void => {
  const actions = new Set(state.audit.map((event) => event.action));
  for (const action of ['task.create', 'task.update', 'task.completed', 'task.revert']) {
    assert(actions.has(action), `the captured audit log must contain ${action}`);
  }
  assert(JSON.stringify(state.projects).includes(`"key":"${DR_PROJECT_KEY}"`), `the captured projects must include ${DR_PROJECT_KEY}`);
};

const stable = (value: unknown): string => JSON.stringify(value);

export const diffDrStates = (expected: DrState, actual: DrState): string[] =>
  (['projects', 'labels', 'tasks', 'trash', 'audit'] as const).flatMap((key) => {
    if (stable(expected[key]) === stable(actual[key])) return [];
    return [`${key}: expected ${String(expected[key].length)} rows, restored ${String(actual[key].length)} rows${expected[key].length === actual[key].length ? ' with different content' : ''}`];
  });

export type TableCounts = Readonly<Record<string, number>>;

export const diffTableCounts = (expected: TableCounts, actual: TableCounts): string[] => {
  const tables = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort();
  return tables.flatMap((table) =>
    expected[table] === actual[table] ? [] : [`${table}: expected ${String(expected[table] ?? 'no table')}, restored ${String(actual[table] ?? 'no table')}`]);
};

export const parseTableCounts = (psqlOutput: string): TableCounts =>
  Object.fromEntries(psqlOutput.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const match = /^([\w.]+)\|(\d+)$/.exec(line);
    if (match?.[1] === undefined || match[2] === undefined) throw new Error(`not a table count line: ${line}`);
    return [match[1], Number(match[2])];
  }));
