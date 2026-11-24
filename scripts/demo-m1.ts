import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { z } from 'zod';

import {
  auditPageSchema,
  auditRevertOutputSchema,
  currentMeSchema,
  dryRunSchema,
  EXIT_CODE_BY_ERROR_CODE,
  labelWireSchema,
  pageSchema,
  projectWireSchema,
  sectionWireSchema,
  taskBulkOutputSchema,
  taskCreateOutputSchema,
  taskGetOutputSchema,
  tasksListOutputSchema,
  trashPageSchema,
} from '@taskoid/contract';

import { createCliAgent, DEMO_CREDENTIAL } from './cli-agent.js';
import { assert, SmokeFailure } from './smoke-cli.js';

const baseUrl = process.env['TASKOID_API_URL'] ?? process.env['BASE_URL'] ?? 'http://localhost:46317';
const tenant = process.env['TASKOID_TENANT'] ?? 'acme';
const echoLineCap = process.env['DEMO_ECHO_LINES'];
const ECHO_LINE_LIMIT = echoLineCap === undefined || echoLineCap === '' ? Number.POSITIVE_INFINITY : Number(echoLineCap);

const echo = (text: string): void => {
  const lines = text.split('\n');
  const shown = lines.slice(0, ECHO_LINE_LIMIT);
  console.log(shown.join('\n') + (lines.length > shown.length ? `\n  … ${String(lines.length - shown.length)} more lines` : ''));
};

let stepNumber = 0;
const step = (title: string): void => {
  stepNumber += 1;
  console.log(`\n## ${String(stepNumber)}. ${title}`);
};

const runId = `${new Date().toISOString().slice(0, 10)}-${randomBytes(3).toString('hex')}`;
const randomKey = (): string => Array.from(randomBytes(5), (byte) => String.fromCharCode(65 + (byte % 26))).join('');

const home = mkdtempSync(join(tmpdir(), 'demo-m1-'));
try {
  console.log(`# Taskoid M1 demo — run ${runId} against ${baseUrl} (workspace ${tenant})`);
  const agent = createCliAgent({ baseUrl, tenant, home, echo });

  step('Health and sign-in');
  await agent.ok(['health'], z.object({ status: z.literal('ok') }).loose());
  await agent.ok(['login', '--email', DEMO_CREDENTIAL.email, '--password', DEMO_CREDENTIAL.password], z.unknown());
  const me = await agent.ok(['me'], currentMeSchema);

  step('Create a project with two sections');
  const existing = new Set((await agent.ok(['project', 'list', '--all', '--include-archived'], pageSchema(projectWireSchema))).items.map((project) => project.key));
  let key = `M${randomKey()}`;
  while (existing.has(key)) key = `M${randomKey()}`;
  const project = await agent.ok(['project', 'add', '--key', key, '--name', `M1 demo ${runId}`], projectWireSchema);
  const todo = await agent.ok(['section', 'add', '--project', project.id, '--name', 'To do'], sectionWireSchema);
  const doing = await agent.ok(['section', 'add', '--project', project.id, '--name', 'Doing'], sectionWireSchema);

  step('Add labels, tasks and a subtask');
  const agentLabel = await agent.ok(['label', 'add', `m1-agent-${runId}`], labelWireSchema);
  const urgentLabel = await agent.ok(['label', 'add', `m1-urgent-${runId}`], labelWireSchema);
  const notes = (await agent.ok(['task', 'add', 'Draft the release notes', '--project', project.id, '--section', todo.id, '--label', agentLabel.id, '--label', urgentLabel.id], taskCreateOutputSchema)).task;
  const migration = (await agent.ok(['task', 'add', 'Check the migration', '--project', project.id, '--section', todo.id, '--label', agentLabel.id], taskCreateOutputSchema)).task;
  const screenshots = (await agent.ok(['task', 'add', 'Collect screenshots', '--project', project.id, '--parent', notes.id], taskCreateOutputSchema)).task;
  const shown = await agent.ok(['task', 'show', notes.ref], taskGetOutputSchema);
  assert(shown.labels.length === 2, 'the first task must carry both labels');

  step('Move a task between sections, then into another project');
  const inDoing = (await agent.ok(['task', 'move', migration.id, '--section', doing.id], taskCreateOutputSchema)).task;
  assert(inDoing.sectionId === doing.id, 'the move must land in Doing');
  const inInbox = (await agent.ok(['task', 'move', migration.id, '--project', me.inboxProjectId, '--section', 'null'], taskCreateOutputSchema)).task;
  assert(inInbox.projectId === me.inboxProjectId && inInbox.sectionId === null, 'the move must land in the Inbox project without a section');

  step('Complete a parent: the open_subtasks guard, then the real completion');
  const guarded = await agent.problem(['task', 'complete', notes.id], EXIT_CODE_BY_ERROR_CODE.conflict, 'conflict');
  assert(JSON.stringify(guarded.details).includes('open_subtasks'), 'the guard must name open_subtasks');
  await agent.ok(['task', 'complete', screenshots.id], taskCreateOutputSchema);
  const completed = (await agent.ok(['task', 'complete', notes.id], taskCreateOutputSchema)).task;
  assert(completed.completedAt !== null, 'the parent must be completed');

  step('Revert a change through the audit log');
  await agent.ok(['task', 'update', migration.id, '--title', 'Chek the migraton'], taskCreateOutputSchema);
  const audit = await agent.ok(['audit', 'list', '--all'], auditPageSchema);
  const typo = audit.items.filter((event) => event.entityId === migration.id && event.action === 'task.update').at(-1);
  assert(typo !== undefined, 'the rename must be audited');
  const reverted = await agent.ok(['audit', 'revert', typo.id], auditRevertOutputSchema);
  assert('title' in reverted.entity && reverted.entity.title === 'Check the migration', 'audit revert must restore the title');

  step('A three-operation bulk: dry run first, then apply');
  const bulkFile = join(home, 'bulk.json');
  writeFileSync(bulkFile, JSON.stringify([
    { clientItemId: 'follow-up', op: 'create', input: { title: 'Announce the release', projectId: project.id, labelIds: [urgentLabel.id] } },
    { clientItemId: 'prioritise', op: 'update', id: migration.id, input: { priority: 1 } },
    { clientItemId: 'finish', op: 'complete', id: migration.id },
  ], null, 2));
  const countTasks = async (): Promise<number> => (await agent.ok(['task', 'list', '--all', '--project', project.id], tasksListOutputSchema)).items.length;
  const migrationNow = async () => (await agent.ok(['task', 'get', migration.id], taskGetOutputSchema)).task;
  const before = await countTasks();
  const migrationBefore = await migrationNow();
  assert(migrationBefore.priority !== 1 && migrationBefore.completedAt === null, 'the bulk target must start open and not at priority 1');
  const preview = await agent.ok(['--dry-run', 'task', 'bulk', '--file', bulkFile], dryRunSchema(taskBulkOutputSchema));
  assert(preview.result.results.every((result) => result.ok), 'every planned bulk op must validate');
  assert(await countTasks() === before, 'a dry-run bulk must create nothing');
  const migrationAfterPreview = await migrationNow();
  assert(migrationAfterPreview.priority === migrationBefore.priority && migrationAfterPreview.completedAt === null, 'a dry-run bulk must neither update nor complete a task');
  const applied = await agent.ok(['task', 'bulk', '--file', bulkFile], taskBulkOutputSchema);
  assert(applied.results.length === 3 && applied.results.every((result) => result.ok), 'all three bulk ops must apply');
  assert(await countTasks() === before + 1, 'the bulk must create exactly one task in the project');
  const migrationApplied = await migrationNow();
  assert(migrationApplied.priority === 1 && migrationApplied.completedAt !== null, 'the applied bulk must set priority 1 and complete the task');

  step('Delete a task and restore it from the trash');
  const scratch = (await agent.ok(['task', 'add', 'Scratch note', '--project', project.id], taskCreateOutputSchema)).task;
  await agent.ok(['task', 'delete', scratch.id], taskCreateOutputSchema);
  const trash = await agent.ok(['trash', 'list', '--type', 'task', '--all'], trashPageSchema);
  assert(trash.items.some((item) => item.id === scratch.id), 'the deleted task must be in the trash');
  const restored = (await agent.ok(['task', 'restore', scratch.id], taskCreateOutputSchema)).task;
  assert(restored.id === scratch.id, 'restore must bring the same task back');

  step('The audit trail of this run');
  const entityIds = new Set([project.id, todo.id, doing.id, agentLabel.id, urgentLabel.id, notes.id, migration.id, screenshots.id, scratch.id,
    ...applied.results.flatMap((result) => (result.ok ? [result.task.id] : []))]);
  const trail = (await agent.ok(['audit', 'list', '--all'], auditPageSchema)).items.filter((event) => entityIds.has(event.entityId));
  for (const event of trail) {
    console.log(`  ${event.seq.padStart(5)}  ${event.action.padEnd(16)} ${event.entityId}${event.revertedEventId ? ` (reverts ${event.revertedEventId})` : ''}`);
  }
  assert(trail.some((event) => event.action === 'task.revert') && trail.some((event) => event.action === 'task.delete') && trail.some((event) => event.action === 'task.restore'),
    'the trail must show the revert, the delete and the restore');

  console.log(`\ndemo:m1: PASS (run ${runId}, project ${key}, ${String(trail.length)} audit events)`);
} catch (error) {
  console.error(`\ndemo:m1: FAIL\n${error instanceof SmokeFailure ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  rmSync(home, { recursive: true, force: true });
}
