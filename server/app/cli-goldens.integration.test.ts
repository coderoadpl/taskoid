import { execFileSync, fork, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { encodePublicId } from '@taskoid/domain';

import { buildCliBundle } from '../../scripts/cli-binary.js';
import { createGoldenNormalizer, listGoldens, readGolden, removeGolden, writeGolden, type GoldenRecord } from '../../scripts/cli-goldens.js';
import { hookPrelude, SUPERVISOR_WAITS_FOR_THE_WORKER, WORKER_BUDGET_AND_REQUEST_CLOCK_RUNS_60X_SLOW } from '../../scripts/hook-preludes.js';
import { integrationTimeout } from '../../scripts/runner-speed.js';
import { startSeededServer, type SeededServer } from '../../scripts/seeded-stack.js';
import { run, type Run } from '../../scripts/smoke-cli.js';
import { isAdminShutdown } from '../../scripts/test-database.js';

type Home = 'owner' | 'member' | 'anon' | 'agent';

interface Step {
  name: string;
  home: Home;
  argv: string[];
  stdin?: string | unknown[];
  capture?: Record<string, string>;
  env?: Record<string, string>;
  unhurriedHook?: true;
  before?: (vars: Map<string, string>, db: pg.Client) => Promise<void>;
  after?: (parsed: unknown, db: pg.Client) => Promise<void>;
}

const OWNER = ['--email', 'demo@taskoid.test', '--password', 'demo-taskoid-1234'];
const MEMBER_EMAIL = 'golden-member@taskoid.test';
const TAILSCALE_ORIGIN = 'https://service.example-tailnet.ts.net';
const MISSING_PROJECT = 'prj_01j0000000e008000000000000';

const bindMember = async (_vars: Map<string, string>, db: pg.Client): Promise<void> => {
  await db.query(
    `INSERT INTO members (id, tenant_id, user_id, email, display_name, created_at)
     SELECT 'member-acme-golden', 'tenant-acme', id, email, name, '2026-01-01T00:00:00.000Z' FROM "user" WHERE email = $1`,
    [MEMBER_EMAIL],
  );
};

const latestTaskUpdate = async (vars: Map<string, string>, db: pg.Client): Promise<void> => {
  const { rows } = await db.query<{ id: string }>("SELECT id FROM audit_events WHERE tenant_id = 'tenant-acme' AND action = 'task.update' ORDER BY seq DESC LIMIT 1");
  const id = encodePublicId('aud', rows[0]?.id);
  if (id === null) throw new Error('no task.update audit event to revert');
  vars.set('lastEvent', id);
};

const writeBulkFile = async (vars: Map<string, string>): Promise<void> => {
  const file = join(vars.get('workDir') ?? tmpdir(), 'bulk.json');
  writeFileSync(file, JSON.stringify({ mode: 'atomic', ops: [
    { clientItemId: 'a', op: 'create', input: { title: 'Bulk one', projectId: vars.get('web') } },
    { clientItemId: 'b', op: 'create', input: { title: 'Bulk two', projectId: vars.get('web') } },
  ] }));
  vars.set('bulkFile', file);
};

const setTodoistFixture = async (vars: Map<string, string>): Promise<void> => {
  vars.set('todoistFixture', fileURLToPath(new URL('../../packages/domain/src/todoist-import-fixture.json', import.meta.url)));
};

const writeJson = (path: string, value: unknown): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};

const gitRepo = (path: string): void => {
  mkdirSync(path, { recursive: true });
  for (const args of [['init', '-q'], ['commit', '-q', '--allow-empty', '-m', 'init']]) {
    execFileSync('git', ['-c', 'user.name=taskoid', '-c', 'user.email=taskoid@example.test', '-c', 'init.defaultBranch=main', ...args], { cwd: path, stdio: 'ignore' });
  }
};

const linkedWorktree = (repo: string, path: string): void => {
  execFileSync('git', ['worktree', 'add', '-q', path], { cwd: repo, stdio: 'ignore' });
};

const writeLocalFixtures = async (vars: Map<string, string>): Promise<void> => {
  const root = join(vars.get('workDir') ?? tmpdir(), 'local');
  gitRepo(join(root, 'mapped'));
  writeJson(join(root, 'mapped', '.taskoid.json'), { version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_01j0000000e008000000000001', displayName: 'Mapped' });
  linkedWorktree(join(root, 'mapped'), join(root, 'mapped-wt'));
  mkdirSync(join(root, 'mapped-wt', 'src'));
  writeJson(join(root, 'shared', '.taskoid.json'), { version: 1, workspaceId: 'acme', mode: 'shared', routes: [
    { projectId: 'prj_01j0000000e008000000000002', label: 'Book', description: 'chapters' },
    { projectId: 'prj_01j0000000e008000000000003', label: 'Blog' },
  ] });
  mkdirSync(join(root, 'shared', 'notes'));
  writeJson(join(root, 'invalid', '.taskoid.json'), { version: 1, workspaceId: 'acme', mode: 'project', projectId: 'prj_01j0000000e008000000000001', sensitivity: 'private' });
  const todoist = join(root, 'todoist');
  gitRepo(join(todoist, 'app'));
  writeJson(join(todoist, 'app', '.claude', 'todoist.json'), { projectId: '2203306141', projectName: 'App', sessionLogTaskId: '9001', sensitive: false });
  linkedWorktree(join(todoist, 'app'), join(todoist, 'app-wt'));
  writeJson(join(todoist, 'app-wt', '.claude', 'todoist.json'), { projectId: '2203306141', projectName: 'App', sessionLogTaskId: '9001', sensitive: false });
  writeJson(join(todoist, 'print3d', '.claude', 'todoist.json'), { declined: true, askedAt: '2026-11-07' });
  writeJson(join(todoist, 'repositories', '.claude', 'todoist.json'), {
    projectId: '2203306142', projectName: 'Repositories', sharedCwd: true, themes: 'misc',
    alternatives: [
      { projectId: '2203306143', displayName: 'Book', themes: ['chapters', 'edits'], sensitive: true },
      { projectId: '2203306144', projectName: 'Ads', themes: 'campaigns' },
    ],
  });
  writeJson(join(root, 'todoist-map.json'), {
    2203306141: 'prj_01j2g00000e008000000000001',
    2203306142: 'prj_01j2g00000e008000000000002',
    2203306143: 'prj_01j2g00000e008000000000003',
    2203306144: 'prj_01j2g00000e008000000000004',
  });
  vars.set('local', root);
};

const T3_THREAD = 'https://app.t3.codes/threads/golden-env/golden-thread';

const SCENARIO: Step[] = [
  { name: 'version', home: 'anon', argv: ['--json', 'version'] },
  { name: 'health', home: 'anon', argv: ['--json', 'health'] },
  { name: 'task-list--unauthorized', home: 'anon', argv: ['--json', 'task', 'list'] },
  { name: 'login--wrong-password', home: 'anon', argv: ['--json', 'login', '--email', 'demo@taskoid.test', '--password', 'not-the-password'] },
  { name: 'login', home: 'owner', argv: ['--json', 'login', ...OWNER] },
  {
    name: 'token-create', home: 'owner', argv: ['--json', 'token', 'create', '--name', 'Golden agent', '--scope', 'profile:read,projects:read,tasks:read', '--expires-in-days', '30'],
    capture: { goldenTokenId: 'data.token.id', goldenTokenSecret: 'data.secret' },
  },
  { name: 'login--token', home: 'agent', argv: ['--json', 'login', '--token'], stdin: '{{goldenTokenSecret}}' },
  { name: 'token-list--token-caller', home: 'agent', argv: ['--json', 'token', 'list'] },
  { name: 'logout--token', home: 'agent', argv: ['--json', 'logout'] },
  { name: 'token-list', home: 'owner', argv: ['--json', 'token', 'list'] },
  {
    name: 'token-rotate', home: 'owner', argv: ['--json', 'token', 'rotate', '{{goldenTokenId}}', '--overlap-seconds', '60'],
    capture: { goldenRotatedId: 'data.token.id', goldenRotatedSecret: 'data.secret' },
  },
  { name: 'token-rotate--compromised', home: 'owner', argv: ['--json', 'token', 'rotate', '{{goldenRotatedId}}', '--compromised'], capture: { goldenLastId: 'data.token.id' } },
  { name: 'login--token-revoked', home: 'agent', argv: ['--json', 'login', '--token'], stdin: '{{goldenRotatedSecret}}' },
  { name: 'token-revoke', home: 'owner', argv: ['--json', 'token', 'revoke', '{{goldenLastId}}', '--reason', 'golden run'] },
  { name: 'whoami', home: 'owner', argv: ['--json', 'whoami'] },
  { name: 'me', home: 'owner', argv: ['--json', 'me'] },
  { name: 'workspace-show', home: 'owner', argv: ['--json', 'workspace', 'show'] },
  { name: 'workspace-update--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'workspace', 'update', '--locale', 'pl'] },
  { name: 'workspace-update', home: 'owner', argv: ['--json', 'workspace', 'update', '--timezone', 'Europe/Warsaw'] },
  { name: 'project-list', home: 'owner', argv: ['--json', 'project', 'list'] },
  { name: 'project-create', home: 'owner', argv: ['--json', 'project', 'create', '--key', 'WEB', '--name', 'Website'], capture: { web: 'data.id' } },
  { name: 'project-create--alias-add', home: 'owner', argv: ['--json', 'project', 'add', '--key', 'OPS', '--name', 'Operations'], capture: { ops: 'data.id' } },
  { name: 'project-create--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'project', 'create', '--key', 'TMP', '--name', 'Temporary'] },
  { name: 'project-create--validation', home: 'owner', argv: ['--json', 'project', 'create', '--key', 'bad key', '--name', 'Bad'] },
  { name: 'project-get', home: 'owner', argv: ['--json', 'project', 'get', '{{web}}'] },
  { name: 'project-get--alias-show', home: 'owner', argv: ['--json', 'project', 'show', '{{ops}}'] },
  { name: 'project-get--not-found', home: 'owner', argv: ['--json', 'project', 'get', MISSING_PROJECT] },
  { name: 'project-update', home: 'owner', argv: ['--json', 'project', 'update', '{{web}}', '--description', 'The public site'] },
  { name: 'project-archive', home: 'owner', argv: ['--json', 'project', 'archive', '{{ops}}'] },
  { name: 'project-unarchive', home: 'owner', argv: ['--json', 'project', 'unarchive', '{{ops}}'] },
  { name: 'status-set-list', home: 'owner', argv: ['--json', 'status-set', 'list', '--project', 'WEB'] },
  { name: 'status-set-list--alias-status', home: 'owner', argv: ['--json', 'status', 'list', '--project-id', '{{web}}'] },
  { name: 'status-set-list--missing-project', home: 'owner', argv: ['--json', 'status-set', 'list'] },
  { name: 'status-set-create', home: 'owner', argv: ['--json', 'status-set', 'create', '--project', 'WEB', '--name', 'QA', '--category', 'started'], capture: { qa: 'data.id' } },
  { name: 'status-set-create--alias-add', home: 'owner', argv: ['--json', 'status-set', 'add', '--project', 'web', '--name', 'Parked', '--category', 'backlog'], capture: { parked: 'data.id' } },
  { name: 'status-set-get', home: 'owner', argv: ['--json', 'status-set', 'get', '{{qa}}'] },
  { name: 'status-set-get--alias-show', home: 'owner', argv: ['--json', 'status-set', 'show', '{{parked}}'] },
  { name: 'status-set-update', home: 'owner', argv: ['--json', 'status-set', 'update', '{{qa}}', '--project', 'WEB', '--name', 'QA review'] },
  { name: 'status-set-delete', home: 'owner', argv: ['--json', 'status-set', 'delete', '{{parked}}', '--project', 'WEB'] },
  { name: 'section-list', home: 'owner', argv: ['--json', 'section', 'list', '--project', 'WEB'] },
  { name: 'section-create', home: 'owner', argv: ['--json', 'section', 'create', '--project', 'WEB', '--name', 'Copy'], capture: { copy: 'data.id' } },
  { name: 'section-create--alias-add', home: 'owner', argv: ['--json', 'section', 'add', '--project-id', '{{web}}', '--name', 'Later'], capture: { later: 'data.id' } },
  { name: 'section-get', home: 'owner', argv: ['--json', 'section', 'get', '{{copy}}'] },
  { name: 'section-get--alias-show', home: 'owner', argv: ['--json', 'section', 'show', '{{later}}'] },
  { name: 'section-update', home: 'owner', argv: ['--json', 'section', 'update', '{{copy}}', '--project', 'WEB', '--name', 'Copywriting'] },
  { name: 'section-update--project-mismatch', home: 'owner', argv: ['--json', 'section', 'update', '{{copy}}', '--project', 'OPS', '--name', 'Wrong project'] },
  { name: 'section-archive', home: 'owner', argv: ['--json', 'section', 'archive', '{{later}}'] },
  { name: 'section-delete', home: 'owner', argv: ['--json', 'section', 'delete', '{{later}}'] },
  { name: 'label-list', home: 'owner', argv: ['--json', 'label', 'list'] },
  { name: 'label-create', home: 'owner', argv: ['--json', 'label', 'create', 'Urgent', '--color', 'red'], capture: { urgent: 'data.id' } },
  { name: 'label-create--alias-add', home: 'owner', argv: ['--json', 'label', 'add', 'Later'], capture: { someday: 'data.id' } },
  { name: 'label-update', home: 'owner', argv: ['--json', 'label', 'update', '{{urgent}}', '--color', 'orange'] },
  { name: 'label-rename', home: 'owner', argv: ['--json', 'label', 'rename', '{{someday}}', 'Someday'] },
  { name: 'label-delete', home: 'owner', argv: ['--json', 'label', 'delete', '{{someday}}'] },
  { name: 'label-restore', home: 'owner', argv: ['--json', 'label', 'restore', '{{someday}}'] },
  { name: 'task-add', home: 'owner', argv: ['--json', 'task', 'add', 'Write', 'homepage', 'copy', '--project', 'WEB', '--priority', '2', '--due', '2026-12-01', '--label', '{{urgent}}'], capture: { task: 'data.task.id' } },
  { name: 'task-add--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'task', 'add', 'Preview only', '--project', 'WEB'] },
  { name: 'task-add--subtask', home: 'owner', argv: ['--json', 'task', 'add', 'Draft the hero section', '--project', 'WEB', '--parent', '{{task}}'], capture: { subtask: 'data.task.id' } },
  { name: 'task-list', home: 'owner', argv: ['--json', 'task', 'list', '--project', 'WEB'] },
  { name: 'task-get', home: 'owner', argv: ['--json', 'task', 'get', 'WEB-1'] },
  { name: 'task-get--alias-show', home: 'owner', argv: ['--json', 'task', 'show', '{{subtask}}'] },
  { name: 'task-get--not-found', home: 'owner', argv: ['--json', 'task', 'get', 'WEB-999'] },
  { name: 'task-move', home: 'owner', argv: ['--json', 'task', 'move', 'WEB-1', '--section', '{{copy}}'] },
  { name: 'task-update--stale-if-match', home: 'owner', argv: ['--json', 'task', 'update', 'WEB-1', '--title', 'Lost update', '--if-match', '"1"'] },
  { name: 'task-complete--open-subtasks', home: 'owner', argv: ['--json', 'task', 'complete', 'WEB-1'] },
  { name: 'task-complete--status-mismatch', home: 'owner', argv: ['--json', 'task', 'complete', '{{subtask}}', '--status', '{{qa}}'] },
  { name: 'task-complete', home: 'owner', argv: ['--json', 'task', 'complete', '{{subtask}}'] },
  { name: 'task-reopen', home: 'owner', argv: ['--json', 'task', 'reopen', '{{subtask}}'] },
  { name: 'task-cancel', home: 'owner', argv: ['--json', 'task', 'cancel', '{{subtask}}'] },
  { name: 'task-bulk', home: 'owner', argv: ['--json', 'task', 'bulk', '--file', '{{bulkFile}}'], before: writeBulkFile },
  { name: 'task-delete', home: 'owner', argv: ['--json', 'task', 'delete', '{{subtask}}'] },
  { name: 'trash-list', home: 'owner', argv: ['--json', 'trash', 'list'] },
  { name: 'task-restore', home: 'owner', argv: ['--json', 'task', 'restore', '{{subtask}}'] },
  { name: 'task-update', home: 'owner', argv: ['--json', 'task', 'update', 'WEB-1', '--title', 'Write the homepage copy', '--label-add', '{{someday}}'] },
  { name: 'task-comment-add--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'task', 'comment', 'add', 'WEB-1', 'Do not persist'] },
  { name: 'task-comment-add', home: 'owner', argv: ['--json', 'task', 'comment', 'add', 'WEB-1', '**Why** this title?', '--kind', 'question'], capture: { comment: 'data.comment.id' } },
  { name: 'task-comment-list', home: 'owner', argv: ['--json', 'task', 'comment', 'list', 'WEB-1'] },
  { name: 'comment-edit--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'comment', 'edit', '{{comment}}', 'Do not persist', '--if-match', '"1"'] },
  { name: 'comment-edit', home: 'owner', argv: ['--json', 'comment', 'edit', '{{comment}}', 'Edited question', '--if-match', '"1"'] },
  { name: 'comment-delete--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'comment', 'delete', '{{comment}}'] },
  { name: 'comment-delete', home: 'owner', argv: ['--json', 'comment', 'delete', '{{comment}}'] },
  { name: 'comment-restore--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'comment', 'restore', '{{comment}}'] },
  { name: 'comment-restore', home: 'owner', argv: ['--json', 'comment', 'restore', '{{comment}}'] },
  { name: 'audit-list', home: 'owner', argv: ['--json', 'audit', 'list', '--limit', '3'] },
  { name: 'audit-revert', home: 'owner', argv: ['--json', 'audit', 'revert', '{{lastEvent}}'], before: latestTaskUpdate },
  { name: 'epic-list', home: 'owner', argv: ['--json', 'epic', 'list'] },
  { name: 'epic-create', home: 'owner', argv: ['--json', 'epic', 'create', 'Launch', 'hosted', 'beta', '--target-on', '2026-12-12'], capture: { epic: 'data.epic.id' } },
  { name: 'epic-create--alias-add', home: 'owner', argv: ['--json', 'epic', 'add', 'Docs', 'refresh'], capture: { epic2: 'data.epic.id' } },
  { name: 'epic-create--validation', home: 'owner', argv: ['--json', 'epic', 'create', 'Backwards', '--start-on', '2026-12-10', '--target-on', '2026-12-01'] },
  { name: 'epic-create--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'epic', 'create', 'Preview', 'only'] },
  { name: 'epic-get', home: 'owner', argv: ['--json', 'epic', 'get', 'E-1'] },
  { name: 'epic-get--alias-show', home: 'owner', argv: ['--json', 'epic', 'show', '{{epic2}}'] },
  { name: 'epic-get--not-found', home: 'owner', argv: ['--json', 'epic', 'get', 'E-99'] },
  { name: 'epic-update', home: 'owner', argv: ['--json', 'epic', 'update', 'E-1', '--description', 'Server, pricing page and backups'] },
  { name: 'epic-update--alias-edit', home: 'owner', argv: ['--json', 'epic', 'edit', 'E-2', '--color', 'red', '--if-match', '"1"'] },
  { name: 'epic-update--stale-if-match', home: 'owner', argv: ['--json', 'epic', 'update', 'E-2', '--name', 'Lost', '--if-match', '"1"'] },
  { name: 'epic-start', home: 'owner', argv: ['--json', 'epic', 'start', 'E-1'] },
  { name: 'task-add--epic', home: 'owner', argv: ['--json', 'task', 'add', 'Pricing', 'page', '--project', 'WEB', '--epic', 'E-1'], capture: { epicTask: 'data.task.id' } },
  { name: 'task-add--epic-inbox', home: 'owner', argv: ['--json', 'task', 'add', 'Nightly', 'backups', '--epic', '{{epic}}'], capture: { epicTask2: 'data.task.id' } },
  { name: 'task-add--epic-subtask', home: 'owner', argv: ['--json', 'task', 'add', 'Draft', 'tiers', '--project', 'WEB', '--parent', '{{epicTask}}', '--epic', 'E-1'] },
  { name: 'task-list--epic', home: 'owner', argv: ['--json', 'task', 'list', '--epic', 'E-1'] },
  { name: 'task-update--epic', home: 'owner', argv: ['--json', 'task', 'update', '{{epicTask2}}', '--epic', 'E-2'] },
  { name: 'task-update--epic-null', home: 'owner', argv: ['--json', 'task', 'update', '{{epicTask2}}', '--epic', 'null'] },
  { name: 'task-update--alias-edit', home: 'owner', argv: ['--json', 'task', 'edit', '{{epicTask2}}', '--title', 'Nightly backups with restore drill'] },
  { name: 'epic-complete--open-tasks', home: 'owner', argv: ['--json', 'epic', 'complete', 'E-1'] },
  { name: 'epic-complete--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'epic', 'complete', 'E-1', '--open-tasks', 'detach'] },
  { name: 'epic-complete', home: 'owner', argv: ['--json', 'epic', 'complete', 'E-1', '--open-tasks', 'keep'] },
  { name: 'task-update--epic-closed', home: 'owner', argv: ['--json', 'task', 'update', '{{epicTask2}}', '--epic', 'E-1'] },
  { name: 'epic-reopen', home: 'owner', argv: ['--json', 'epic', 'reopen', 'E-1'] },
  { name: 'epic-cancel', home: 'owner', argv: ['--json', 'epic', 'cancel', 'E-1', '--open-tasks', 'detach'] },
  { name: 'epic-complete--alias-close', home: 'owner', argv: ['--json', 'epic', 'close', 'E-2'] },
  { name: 'epic-delete', home: 'owner', argv: ['--json', 'epic', 'delete', 'E-2'] },
  { name: 'trash-list--type-epic', home: 'owner', argv: ['--json', 'trash', 'list', '--type', 'epic'] },
  { name: 'epic-restore', home: 'owner', argv: ['--json', 'epic', 'restore', '{{epic2}}'] },
  { name: 'worklog-upsert', home: 'owner', argv: ['--json', 'worklog', 'upsert', 'codex', 'golden-session', '--host', 'golden-host', '--title', 'Pricing page', '--state', 'active', '--local-sequence', '2'], capture: { worklog: 'data.workLog.id' } },
  { name: 'worklog-upsert--repeat', home: 'owner', argv: ['--json', 'worklog', 'upsert', 'codex', 'golden-session', '--host', 'golden-host', '--title', 'Pricing page', '--state', 'active', '--local-sequence', '2'] },
  { name: 'worklog-upsert--stale-sequence', home: 'owner', argv: ['--json', 'worklog', 'upsert', 'codex', 'golden-session', '--host', 'golden-host', '--title', 'Older', '--local-sequence', '1'] },
  { name: 'worklog-upsert--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'worklog', 'upsert', 'codex', 'golden-preview', '--host', 'golden-host'] },
  { name: 'worklog-list', home: 'owner', argv: ['--json', 'worklog', 'list', '--unrouted'] },
  { name: 'worklog-route', home: 'owner', argv: ['--json', 'worklog', 'route', '{{worklog}}', 'WEB'] },
  { name: 'worklog-link-task', home: 'owner', argv: ['--json', 'worklog', 'link-task', '{{worklog}}', 'WEB-1', '--relation', 'supporting'] },
  { name: 'worklog-link-task--not-found', home: 'owner', argv: ['--json', 'worklog', 'link-task', '{{worklog}}', 'WEB-99'] },
  { name: 'worklog-event', home: 'owner', argv: ['--json', 'worklog', 'event', '{{worklog}}', 'turn.completed', '--source-event-id', 'golden-evt-1', '--occurred-at', '2026-12-01T10:00:00Z', '--data', '{"turns":1}', '--state', 'idle', '--local-sequence', '3'] },
  { name: 'worklog-event--duplicate', home: 'owner', argv: ['--json', 'worklog', 'event', '{{worklog}}', 'turn.completed', '--source-event-id', 'golden-evt-1'] },
  { name: 'worklog-update', home: 'owner', argv: ['--json', 'worklog', 'update', '{{worklog}}', '--summary', 'Pricing copy drafted', '--if-match', '"4"'] },
  { name: 'worklog-update--alias-edit', home: 'owner', argv: ['--json', 'worklog', 'edit', '{{worklog}}', '--state', 'ended', '--ended-at', '2026-12-01T11:00:00Z'] },
  { name: 'worklog-update--stale-if-match', home: 'owner', argv: ['--json', 'worklog', 'update', '{{worklog}}', '--title', 'Lost', '--if-match', '"1"'] },
  { name: 'worklog-get', home: 'owner', argv: ['--json', 'worklog', 'get', '{{worklog}}'] },
  { name: 'worklog-get--alias-show', home: 'owner', argv: ['--json', 'worklog', 'show', '{{worklog}}'] },
  { name: 'worklog-list--task', home: 'owner', argv: ['--json', 'worklog', 'list', '--task', 'WEB-1'] },
  { name: 'worklog-route--unroute', home: 'owner', argv: ['--json', 'worklog', 'route', '{{worklog}}', 'none'] },
  { name: 'worklog-upsert--t3-env', home: 'owner', argv: ['--json', 'worklog', 'upsert', 't3-code', 'golden-t3', '--host', 'golden-host'], env: { T3CODE_THREAD_ID: 'golden-thread', T3CODE_ENVIRONMENT_ID: 'golden-env' }, capture: { t3Log: 'data.workLog.id' } },
  { name: 'worklog-upsert--t3-legacy', home: 'owner', argv: ['--json', 'worklog', 'upsert', 't3-code', 'golden-t3-legacy', '--host', 'golden-studio'], env: { T3CODE_THREAD_ID: 'legacy-thread' }, capture: { legacyLog: 'data.workLog.id' } },
  { name: 'worklog-upsert--t3-internal-uri', home: 'owner', argv: ['--json', 'worklog', 'upsert', 't3-code', 'golden-t3-bad', '--host', 'golden-host'], env: { T3CODE_THREAD_ID: 't3-thread://golden-env/golden-thread' } },
  { name: 't3-map-host--dry-run', home: 'owner', argv: ['--json', '--dry-run', 't3', 'map-host', 'golden-studio', 'studio-env'] },
  { name: 't3-map-host', home: 'owner', argv: ['--json', 't3', 'map-host', 'golden-studio', 'https://app.t3.codes/threads/studio-env/any-thread'] },
  { name: 't3-map-host--validation', home: 'owner', argv: ['--json', 't3', 'map-host', 'golden-studio', 'studio env'] },
  { name: 't3-host-mappings', home: 'owner', argv: ['--json', 't3', 'host-mappings'] },
  { name: 'worklog-get--t3-mapped', home: 'owner', argv: ['--json', 'worklog', 'get', '{{legacyLog}}'] },
  { name: 'worklog-open--print-t3', home: 'owner', argv: ['--json', 'worklog', 'open', '{{t3Log}}', '--print', '--platform', 'linux', '--local-host', 'golden-host'] },
  { name: 't3-unmap-host--dry-run', home: 'owner', argv: ['--json', '--dry-run', 't3', 'unmap-host', 'golden-studio'] },
  { name: 't3-unmap-host', home: 'owner', argv: ['--json', 't3', 'unmap-host', 'golden-studio'] },
  { name: 't3-unmap-host--not-found', home: 'owner', argv: ['--json', 't3', 'unmap-host', 'golden-studio'] },
  { name: 'worklog-get--t3-unmapped', home: 'owner', argv: ['--json', 'worklog', 'get', '{{legacyLog}}'] },
  { name: 'worklog-upsert--claude', home: 'owner', argv: ['--json', 'worklog', 'upsert', 'claude-code', 'golden-claude', '--host', 'golden-host', '--cwd', '/work/golden'], capture: { claudeLog: 'data.workLog.id' } },
  { name: 'worklog-open--print-terminal', home: 'owner', argv: ['--json', 'worklog', 'open', '{{claudeLog}}', '--print', '--platform', 'linux', '--local-host', 'golden-host'] },
  { name: 'worklog-open--print-remote', home: 'owner', argv: ['--json', 'worklog', 'open', '{{claudeLog}}', '--print', '--platform', 'linux', '--local-host', 'golden-other'] },
  { name: 'worklog-upsert--antigravity', home: 'owner', argv: ['--json', 'worklog', 'upsert', 'antigravity', '-', '--host', 'golden-host', '--hook-payload', '{"conversationId":"golden-conversation","workspaceRoot":"/work/golden"}'] },
  { name: 'worklog-link-thread--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'worklog', 'link-thread', '{{claudeLog}}', T3_THREAD] },
  { name: 'worklog-link-thread--internal-uri', home: 'owner', argv: ['--json', 'worklog', 'link-thread', '{{claudeLog}}', 't3-thread://golden-env/golden-thread'] },
  { name: 'worklog-link-thread', home: 'owner', argv: ['--json', 'worklog', 'link-thread', '{{claudeLog}}', T3_THREAD] },
  { name: 'status', home: 'owner', argv: ['--json', 'status'], env: { T3CODE_THREAD_ID: 'legacy-thread' } },
  { name: 'status--ambiguous', home: 'owner', argv: ['--json', 'status'], env: { T3CODE_THREAD_ID: 'golden-thread' } },
  { name: 'status--no-worklog', home: 'owner', argv: ['--json', 'status'], env: { T3CODE_THREAD_ID: 'golden-missing-thread' } },
  { name: 'status--unauthorized', home: 'anon', argv: ['--json', 'status'], env: { T3CODE_THREAD_ID: 'legacy-thread' } },
  { name: 'status--offline', home: 'anon', argv: ['--json', '--origin', 'http://127.0.0.1:9', 'status'] },
  { name: 'doctor', home: 'owner', argv: ['--json', 'doctor'] },
  { name: 'doctor--server', home: 'owner', argv: ['--json', 'doctor', '--server'] },
  { name: 'doctor--unauthorized', home: 'anon', argv: ['--json', 'doctor'] },
  { name: 'doctor--offline', home: 'anon', argv: ['--json', '--origin', 'http://127.0.0.1:9', 'doctor'] },
  { name: 'schema-task-add', home: 'anon', argv: ['--json', 'schema', 'task.add'] },
  { name: 'schema-task-add--words', home: 'anon', argv: ['--json', 'schema', 'task', 'add'] },
  { name: 'schema--list', home: 'anon', argv: ['--json', 'schema', '--list'] },
  { name: 'schema--unknown', home: 'anon', argv: ['--json', 'schema', 'task.fly'] },
  { name: 'schema--missing-name', home: 'anon', argv: ['--json', 'schema'] },
  { name: 'overview', home: 'owner', argv: ['--json', 'overview'] },
  { name: 'agent-feed', home: 'owner', argv: ['--json', 'agent-feed', '--kind', 'worklog', '--unrouted'] },
  { name: 'portfolio', home: 'owner', argv: ['--json', 'portfolio', '--from', '2020-01-01', '--to', '2020-01-31', '--include-closed'] },
  { name: 'portfolio--validation', home: 'owner', argv: ['--json', 'portfolio', '--from', '2026-12-05', '--to', '2026-12-01'] },
  { name: 'import-todoist', home: 'owner', argv: ['--json', '--dry-run', 'import', 'todoist', '--fixture', '{{todoistFixture}}'], before: setTodoistFixture },
  { name: 'project-delete', home: 'owner', argv: ['--json', 'project', 'delete', '{{ops}}'] },
  { name: 'project-restore', home: 'owner', argv: ['--json', 'project', 'restore', '{{ops}}'] },
  { name: 'register', home: 'member', argv: ['--json', 'register', '--name', 'Golden Member', '--email', MEMBER_EMAIL, '--password', 'golden-member-1234'] },
  { name: 'audit-list--forbidden', home: 'member', argv: ['--json', 'audit', 'list'], before: bindMember },
  { name: 'tenant-list', home: 'owner', argv: ['--json', 'tenant', 'list'] },
  { name: 'tenant-create', home: 'owner', argv: ['--json', 'tenant', 'create', 'Golden', 'Co', '--slug', 'golden-co'] },
  { name: 'task-add--foreign-relation-target', home: 'owner', argv: ['--json', '--workspace', 'golden-co', 'task', 'add', 'Foreign target'], capture: { foreignTask: 'data.task.id' } },
  { name: 'task-link--foreign-workspace', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-1', '--blocks', '{{foreignTask}}'] },
  { name: 'task-link--self', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-1', '--blocks', 'WEB-1'] },
  { name: 'task-link--missing-kind', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-1'] },
  { name: 'task-link--multiple-kinds', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-1', '--blocks', 'WEB-2', '--duplicate-of', 'WEB-2'] },
  { name: 'task-link--blocks', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-1', '--blocks', 'WEB-2'], capture: { blockEdge: 'data.relation.id' } },
  { name: 'task-link--blocked-by', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-2', '--blocked-by', 'WEB-1'] },
  { name: 'task-link--cycle', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-2', '--blocks', 'WEB-1'] },
  { name: 'task-link--relates-to', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-1', '--relates-to', 'WEB-2'] },
  { name: 'task-link--duplicate-of', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-1', '--duplicate-of', 'WEB-2'] },
  { name: 'task-get--relations', home: 'owner', argv: ['--json', 'task', 'get', 'WEB-2'] },
  { name: 'task-unlink--dry-run', home: 'owner', argv: ['--json', '--dry-run', 'task', 'unlink', 'WEB-1', '--blocks', 'WEB-2'] },
  { name: 'task-unlink--blocks', home: 'owner', argv: ['--json', '--idempotency-key', 'golden-unlink-retry', 'task', 'unlink', 'WEB-1', '--blocks', 'WEB-2'] },
  { name: 'task-unlink--replay', home: 'owner', argv: ['--json', '--idempotency-key', 'golden-unlink-retry', 'task', 'unlink', 'WEB-1', '--relation', '{{blockEdge}}'] },
  { name: 'task-unlink--missing', home: 'owner', argv: ['--json', 'task', 'unlink', 'WEB-1', '--blocks', 'WEB-2'] },
  { name: 'task-link--reverse-blocks', home: 'owner', argv: ['--json', 'task', 'link', 'WEB-2', '--blocks', 'WEB-1'] },
  { name: 'task-unlink--blocked-by', home: 'owner', argv: ['--json', 'task', 'unlink', 'WEB-1', '--blocked-by', 'WEB-2'] },
  { name: 'task-unlink--relates-to', home: 'owner', argv: ['--json', 'task', 'unlink', 'WEB-2', '--relates-to', 'WEB-1'] },
  { name: 'task-unlink--duplicate-of', home: 'owner', argv: ['--json', 'task', 'unlink', 'WEB-1', '--duplicate-of', 'WEB-2'] },
  { name: 'tenant-switch', home: 'owner', argv: ['--json', 'tenant', 'switch', 'acme'] },
  { name: 'origin-list', home: 'owner', argv: ['--json', 'origin', 'list'] },
  { name: 'origin-use', home: 'owner', argv: ['--json', 'origin', 'use', '{{origin}}'] },
  { name: 'origin-use--tailscale', home: 'anon', argv: ['--json', 'origin', 'use', TAILSCALE_ORIGIN, '--auth-mode', 'tailscale-single-owner'] },
  { name: 'origin-list--tailscale', home: 'anon', argv: ['--json', 'origin', 'list'] },
  { name: 'label-create--tailscale-invalid-attribution', home: 'anon', argv: ['--json', '--origin', TAILSCALE_ORIGIN, '--actor', 'other', '--session', 'invalid session', 'label', 'create', 'No write'] },
  { name: 'todo-list', home: 'owner', argv: ['--json', '--workspace', 'acme', 'todo', 'list'] },
  { name: 'todo-add', home: 'owner', argv: ['--json', '--tenant', 'acme', 'todo', 'add', 'Buy', 'milk'] },
  { name: 'card-list', home: 'owner', argv: ['--json', 'card', 'list'] },
  { name: 'card-add', home: 'owner', argv: ['--json', 'card', 'add', 'Ship', 'it'], capture: { card: 'data.card.id' } },
  { name: 'card-move', home: 'owner', argv: ['--json', 'card', 'move', '{{card}}', '--to', 'done'] },
  { name: 'member-list', home: 'owner', argv: ['--json', 'member', 'list'] },
  { name: 'member-ensure', home: 'owner', argv: ['--json', 'member', 'ensure', 'golden-customer@example.com', '--name', 'Golden Customer'], capture: { customer: 'data.member.id' } },
  { name: 'member-update', home: 'owner', argv: ['--json', 'member', 'update', '{{customer}}', '--tag', 'vip'] },
  { name: 'member-export', home: 'owner', argv: ['--json', 'member', 'export', '{{customer}}'] },
  { name: 'member-remove--dry-run-unsupported', home: 'owner', argv: ['--json', 'member', 'remove', '{{customer}}', '--dry-run'] },
  { name: 'member-remove', home: 'owner', argv: ['--json', 'member', 'remove', '{{customer}}'] },
  { name: 'task-add--quick-preview', home: 'owner', argv: ['--json', 'task', 'add', '--quick', 'Kupić uszczelkę 01.03.2027 o 10 #Website p2 @Urgent', '--preview'] },
  { name: 'task-add--quick-unrecognized-recurrence', home: 'owner', argv: ['--json', 'task', 'add', '--quick', 'Spotkanie co drugi czwartek miesiąca #WEB', '--preview'] },
  { name: 'task-add--quick', home: 'owner', argv: ['--json', 'task', 'add', '--quick', 'Kupić uszczelkę 01.03.2027 o 10 #Website p2 @Urgent na 45 min'] },
  { name: 'task-add--quick-dry-run', home: 'owner', argv: ['--json', '--dry-run', 'task', 'add', '--quick', 'Preview only 2027-03-02'] },
  { name: 'task-add--quick-unresolved', home: 'owner', argv: ['--json', 'task', 'add', '--quick', 'Wymienić olej #Garaż'] },
  { name: 'task-add--quick-one-off', home: 'owner', argv: ['--json', 'task', 'add', '--quick', 'Joga w każdy poniedziałek o 18', '--accept-one-off'] },
  { name: 'task-add--quick-with-title', home: 'owner', argv: ['--json', 'task', 'add', 'Title', '--quick', 'Kupić mleko'] },
  { name: 'staff-list', home: 'owner', argv: ['--json', 'staff', 'list'] },
  { name: 'staff-grant', home: 'owner', argv: ['--json', 'staff', 'grant', MEMBER_EMAIL] },
  { name: 'staff-revoke', home: 'owner', argv: ['--json', 'staff', 'revoke', '--email', MEMBER_EMAIL] },
  { name: 'domain-list', home: 'owner', argv: ['--json', 'domain', 'list'] },
  { name: 'domain-add', home: 'owner', argv: ['--json', 'domain', 'add', 'golden.example'] },
  { name: 'domain-check', home: 'owner', argv: ['--json', 'domain', 'check', 'golden.example'] },
  { name: 'domain-remove', home: 'owner', argv: ['--json', 'domain', 'remove', 'golden.example'] },
  { name: 'public-profile', home: 'anon', argv: ['--json', 'public', 'profile', 'acme'] },
  { name: 'login-link', home: 'anon', argv: ['--json', 'login-link', '--email', 'demo@taskoid.test'] },
  { name: 'account-request-password-reset', home: 'anon', argv: ['--json', 'account', 'request-password-reset', '--email', 'demo@taskoid.test'] },
  { name: 'account-change-password', home: 'member', argv: ['--json', 'account', 'change-password', '--current-password', 'golden-member-1234', '--new-password', 'golden-member-5678'] },
  { name: 'logout', home: 'member', argv: ['--json', 'logout'] },
  { name: 'repo-resolve', home: 'anon', argv: ['--json', 'repo', 'resolve', '--cwd', '{{local}}/mapped-wt/src'], before: writeLocalFixtures },
  { name: 'repo-resolve--shared', home: 'anon', argv: ['--json', 'repo', 'resolve', '--cwd', '{{local}}/shared/notes'] },
  { name: 'repo-resolve--invalid', home: 'anon', argv: ['--json', 'repo', 'resolve', '--cwd', '{{local}}/invalid'] },
  { name: 'migrate-todoist-json', home: 'anon', argv: ['--json', '--workspace', 'acme', '--origin', 'https://taskoid.example', 'migrate', 'todoist-json', '{{local}}/todoist'] },
  { name: 'migrate-todoist-json--write', home: 'anon', argv: ['--json', '--workspace', 'acme', 'migrate', 'todoist-json', '{{local}}/todoist', '--project-map', '{{local}}/todoist-map.json', '--write'] },
  { name: 'mcp', home: 'owner', argv: ['mcp'], stdin: [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'goldens', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'server/discover', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/list' },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'find_tasks', arguments: { projectId: '{{web}}', limit: 2 } } },
  ] },
  { name: 'init-codex--dry-run', home: 'anon', argv: ['--json', '--dry-run', 'init', 'codex', '--codex-home', '{{local}}/codex-home', '--project-dir', '{{local}}/codex-project'] },
  { name: 'init-codex', home: 'anon', argv: ['--json', 'init', 'codex', '--codex-home', '{{local}}/codex-home', '--project-dir', '{{local}}/codex-project'] },
  { name: 'init-codex--unchanged', home: 'anon', argv: ['--json', 'init', 'codex', '--codex-home', '{{local}}/codex-home', '--project-dir', '{{local}}/codex-project'] },
  { name: 'wrap--no-separator', home: 'anon', argv: ['--json', 'wrap', 'codex', 'exec'] },
  {
    name: 'hook', home: 'owner', argv: ['--json', 'hook', 'claude-code', 'SessionStart', '--outbox-dir', '{{local}}/outbox', '--budget-ms', '1000'],
    stdin: '{"session_id":"golden-hook","source":"startup","cwd":"{{local}}/shared/notes"}',
    unhurriedHook: true,
    after: async (parsed, db) => {
      expect(parsed, JSON.stringify(parsed, null, 2)).toMatchObject({ ok: true, data: { flushed: 1, pending: 0 } });
      const { rows } = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM work_logs WHERE native_session_id = 'golden-hook'");
      expect(rows[0]?.count).toBe(1);
    },
  },
  { name: 'epic-create--worklog-a', home: 'owner', argv: ['--json', 'epic', 'create', 'Worklog A'], capture: { worklogEpicA: 'data.epic.id' } },
  { name: 'epic-create--worklog-b', home: 'owner', argv: ['--json', 'epic', 'create', 'Worklog B'], capture: { worklogEpicB: 'data.epic.id' } },
  { name: 'task-add--worklog-a', home: 'owner', argv: ['--json', 'task', 'add', 'Epic A task', '--project', 'WEB', '--epic', '{{worklogEpicA}}'], capture: { worklogTaskA: 'data.task.id' } },
  { name: 'task-add--worklog-b', home: 'owner', argv: ['--json', 'task', 'add', 'Epic B task', '--project', 'WEB', '--epic', '{{worklogEpicB}}'], capture: { worklogTaskB: 'data.task.id' } },
  { name: 'worklog-upsert--epic-a', home: 'owner', argv: ['--json', 'worklog', 'upsert', 'codex', 'epic-a', '--host', 'golden-host'], capture: { worklogA: 'data.workLog.id' } },
  { name: 'worklog-upsert--epic-b', home: 'owner', argv: ['--json', 'worklog', 'upsert', 'codex', 'epic-b', '--host', 'golden-host'], capture: { worklogB: 'data.workLog.id' } },
  { name: 'worklog-link-task--epic-a', home: 'owner', argv: ['--json', 'worklog', 'link-task', '{{worklogA}}', '{{worklogTaskA}}'] },
  { name: 'worklog-link-task--epic-b', home: 'owner', argv: ['--json', 'worklog', 'link-task', '{{worklogB}}', '{{worklogTaskB}}'] },
  { name: 'worklog-list--epic', home: 'owner', argv: ['--json', 'worklog', 'list', '--epic', '{{worklogEpicA}}'] },
];

const cliEnv = (home: string): NodeJS.ProcessEnv => ({
  HOME: home, TASKOID_ORIGIN: server.baseUrl, TASKOID_WORKSPACE: 'acme',
  TASKOID_API_URL: undefined, TASKOID_TENANT: undefined, TASKOID_ACTOR: undefined, TASKOID_SESSION: undefined,
  T3CODE_THREAD_ID: undefined, T3CODE_ENVIRONMENT_ID: undefined, ANTIGRAVITY_CONVERSATION_ID: undefined,
});

const rpcIdSchema = z.object({ id: z.union([z.string(), z.number()]) });

const runStdin = (args: string[], env: NodeJS.ProcessEnv, cwd: string, input: string): Promise<Run> => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  const timer = setTimeout(() => child.kill('SIGKILL'), integrationTimeout(30_000));
  child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  child.on('error', reject);
  child.on('close', (code) => {
    clearTimeout(timer);
    resolve({ code: code ?? 1, stdout, stderr });
  });
  child.stdin.end(input);
});

const SUBPROCESS_STEPS = new Set(['version', 'health', 'task-list--unauthorized', 'login--wrong-password']);
const EXTERNAL_CLI_DEPS = ['commander', 'zod', '@taskoid/domain', '@taskoid/contract', '@taskoid/client', '@taskoid/auth-client', '@taskoid/mcp'] as const;

const workerReplySchema = z.object({
  id: z.number(),
  code: z.number(),
  stdout: z.string(),
  stderr: z.string(),
});

const WORKER_SCRIPT = `
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const programFile = process.argv[2];
const programCode = fs.readFileSync(programFile, 'utf8');
const compiled = new vm.Script('(function(exports, require, module, __filename, __dirname) {' + programCode + '\\n})', { filename: programFile });
const factory = compiled.runInThisContext();
const programDir = path.dirname(programFile);

const loadEntry = () => {
  const mod = { exports: {} };
  factory(mod.exports, require, mod, programFile, programDir);
  return mod.exports;
};

process.on('message', async (req) => {
  const savedEnv = { ...process.env };
  const savedCwd = process.cwd();
  const savedArgv = process.argv;
  const savedStdoutWrite = process.stdout.write.bind(process.stdout);
  const savedStderrWrite = process.stderr.write.bind(process.stderr);
  let stdout = '';
  let stderr = '';
  const capture = (append) => (chunk, encoding, cb) => {
    append(Buffer.isBuffer(chunk) ? chunk.toString(typeof encoding === 'string' ? encoding : 'utf8') : String(chunk));
    const callback = typeof encoding === 'function' ? encoding : cb;
    if (typeof callback === 'function') callback();
    return true;
  };
  process.stdout.write = capture((text) => { stdout += text; });
  process.stderr.write = capture((text) => { stderr += text; });
  for (const [key, value] of Object.entries(req.env)) {
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  process.chdir(req.cwd);
  process.argv = [process.execPath, 'taskoid', ...req.argv];
  process.exitCode = 0;
  try {
    const entry = loadEntry();
    await entry.executeCli(process.argv);
  } catch (error) {
    stderr += error && error.stack ? String(error.stack) : String(error);
    process.exitCode = 1;
  } finally {
    const code = typeof process.exitCode === 'number' ? process.exitCode : 0;
    process.stdout.write = savedStdoutWrite;
    process.stderr.write = savedStderrWrite;
    process.argv = savedArgv;
    process.chdir(savedCwd);
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    process.exitCode = 0;
    if (typeof process.send === 'function') process.send({ id: req.id, code, stdout, stderr });
  }
});
`;

interface GoldenWorker {
  run: (argv: string[], env: NodeJS.ProcessEnv, cwd: string) => Promise<Run>;
  stop: () => Promise<void>;
}

const buildGoldenWorker = async (dir: string): Promise<GoldenWorker> => {
  const depsFile = join(dir, 'cli-deps.cjs');
  const programFile = join(dir, 'cli-program.cjs');
  const workerFile = join(dir, 'golden-worker.cjs');
  const rootDir = join(fileURLToPath(new URL('../..', import.meta.url)));
  await build({
    stdin: {
      contents: [
        ...EXTERNAL_CLI_DEPS.map((dep, index) => `const d${String(index)} = require(${JSON.stringify(dep)});`),
        `module.exports = { ${EXTERNAL_CLI_DEPS.map((dep, index) => `${JSON.stringify(dep)}: d${String(index)}`).join(', ')} };`,
      ].join('\n'),
      resolveDir: join(rootDir, 'packages', 'cli'),
    },
    outfile: depsFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    logLevel: 'warning',
  });
  await build({
    stdin: {
      contents: `
        import { CommanderError } from 'commander';
        import { err, internal, validation } from '@taskoid/domain';
        import { emit } from './src/output.js';
        import { CliBail, enableHookSupervisor, program } from './src/program.js';
        export const executeCli = async (argv: string[]): Promise<void> => {
          enableHookSupervisor();
          const wantsJson = argv.includes('--json');
          try {
            await program.parseAsync(argv);
          } catch (error: unknown) {
            if (error instanceof CliBail) return;
            if (error instanceof CommanderError) {
              if (error.exitCode !== 0) emit(err(validation(error.message.replace(/^error:\\s*/i, ''))), wantsJson, () => '');
              return;
            }
            if (error instanceof Error && error.message.startsWith('taskoid:')) {
              emit(err(internal(error.message)), wantsJson, () => '');
              return;
            }
            throw error;
          }
        };
      `,
      resolveDir: join(rootDir, 'packages', 'cli'),
      loader: 'ts',
    },
    outfile: programFile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    external: [depsFile],
    logLevel: 'warning',
    plugins: [{
      name: 'external-cli-deps',
      setup(pluginBuild) {
        for (const dep of EXTERNAL_CLI_DEPS) {
          pluginBuild.onResolve({ filter: new RegExp(`^${dep.replace('/', '\\/')}$`) }, () => ({ path: dep, namespace: 'external-cli-dep' }));
        }
        pluginBuild.onLoad({ filter: /.*/, namespace: 'external-cli-dep' }, (args) => ({
          contents: `module.exports = require(${JSON.stringify(depsFile)})[${JSON.stringify(args.path)}];`,
          loader: 'js',
          resolveDir: dir,
        }));
      },
    }],
  });
  writeFileSync(workerFile, WORKER_SCRIPT);
  const child: ChildProcess = fork(workerFile, [programFile], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  let childStderr = '';
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => { childStderr += chunk; });
  let nextId = 0;
  const pending = new Map<number, { resolve: (result: Run) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();
  child.on('message', (raw: unknown) => {
    const parsed = workerReplySchema.safeParse(raw);
    if (!parsed.success) return;
    const entry = pending.get(parsed.data.id);
    if (entry === undefined) return;
    clearTimeout(entry.timer);
    pending.delete(parsed.data.id);
    entry.resolve({ code: parsed.data.code, stdout: parsed.data.stdout, stderr: parsed.data.stderr });
  });
  child.on('exit', (code, signal) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`Golden worker exited unexpectedly (code=${String(code)}, signal=${String(signal)}): ${childStderr}`));
      pending.delete(id);
    }
  });
  return {
    run: (argv, env, cwd) => new Promise((resolve, reject) => {
      nextId += 1;
      const id = nextId;
      const timeoutMs = integrationTimeout(30_000);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out after ${String(timeoutMs)} ms waiting for golden worker on argv ${JSON.stringify(argv)}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      const encodedEnv = Object.fromEntries(Object.entries(env).map(([key, value]) => [key, value === undefined ? null : value]));
      child.send({ id, argv, env: encodedEnv, cwd });
    }),
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 2_000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        child.disconnect();
        child.kill('SIGTERM');
      });
    },
  };
};

const byRequestOrder = (stdin: unknown[], replies: unknown[]): unknown[] => {
  const order = stdin.flatMap((message) => rpcIdSchema.safeParse(message).data?.id ?? []);
  return [...replies].sort((left, right) => order.indexOf(rpcIdSchema.parse(left).id) - order.indexOf(rpcIdSchema.parse(right).id));
};

const updating = process.env['TASKOID_CLI_GOLDENS'] === 'update';

const pick = (value: unknown, path: string): string => {
  let current = value;
  for (const segment of path.split('.')) {
    current = current !== null && typeof current === 'object' ? Object.entries(current).find(([key]) => key === segment)?.[1] : undefined;
  }
  if (typeof current !== 'string') throw new Error(`capture ${path} is not a string in ${JSON.stringify(value)}`);
  return current;
};

const fill = (arg: string, vars: Map<string, string>): string => arg.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
  const value = vars.get(name);
  if (value === undefined) throw new Error(`no value captured for {{${name}}}`);
  return value;
});

let server: SeededServer;
let workDir: string;
let bundle: string;
let unhurriedHook: string;
let goldenWorker: GoldenWorker | undefined;

beforeAll(async () => {
  workDir = mkdtempSync(join(tmpdir(), 'taskoid-cli-goldens-'));
  bundle = await buildCliBundle(join(workDir, 'taskoid.cjs'));
  goldenWorker = await buildGoldenWorker(workDir);
  unhurriedHook = join(workDir, 'unhurried-hook.cjs');
  writeFileSync(unhurriedHook, hookPrelude({ supervisor: SUPERVISOR_WAITS_FOR_THE_WORKER, worker: WORKER_BUDGET_AND_REQUEST_CLOCK_RUNS_60X_SLOW }));
  server = await startSeededServer('taskoid_cli_goldens', {
    AUTH_RATE_LIMIT: 'off', DOMAIN_PROVISIONER: 'noop', APP_COMMIT_SHA: undefined, TOKEN_PEPPERS: '1:cli-goldens-token-pepper-at-least-32-characters',
  });
}, integrationTimeout(60_000));

afterAll(async () => {
  await goldenWorker?.stop();
  await server?.stop();
  rmSync(workDir, { recursive: true, force: true });
});

describe('CLI golden corpus (NFR-17)', () => {
  it('golden tests cover --json output and exit codes 0, 2, 3, 4, 5, 6', async () => {
    let clientClosing = false;
    const client = new pg.Client({ connectionString: server.databaseUrl });
    client.on('error', (error) => {
      if (!(clientClosing && isAdminShutdown(error))) throw error;
    });
    await client.connect();
    const vars = new Map<string, string>([['origin', server.baseUrl], ['workDir', workDir]]);
    const homes = Object.fromEntries((['owner', 'member', 'anon', 'agent'] as const).map((home) => {
      const dir = join(workDir, home);
      mkdirSync(dir);
      return [home, dir];
    }));
    const normalize = createGoldenNormalizer(server.baseUrl, [workDir, realpathSync(workDir)]);
    const mismatches: string[] = [];
    try {
      for (const step of SCENARIO) {
        await step.before?.(vars, client);
        const argv = step.argv.map((arg) => fill(arg, vars));
        const home = homes[step.home] ?? workDir;
        const env = { ...cliEnv(home), ...step.env };
        if (Array.isArray(step.stdin)) {
          const stdin = step.stdin;
          const lines = stdin.map((message) => `${fill(JSON.stringify(message), vars)}\n`);
          const result = await runStdin([bundle, ...argv], env, home, lines.join(''));
          let replies: unknown[];
          try {
            replies = result.stdout.split('\n').filter((line) => line !== '').map((line): unknown => JSON.parse(line));
          } catch {
            throw new Error(`${step.name}: stdout is not JSON lines (exit ${String(result.code)})\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
          }
          const actual: GoldenRecord = { transport: 'stdio', argv: step.argv, stdin, exitCode: result.code, stdout: byRequestOrder(stdin, replies).map(normalize) };
          if (updating) writeGolden(step.name, actual);
          else {
            const expected = readGolden(step.name);
            if (expected === null) mismatches.push(`${step.name}: no golden (run pnpm run cli:goldens:update)`);
            else if (JSON.stringify(expected) !== JSON.stringify(actual)) mismatches.push(`${step.name}:\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`);
          }
          continue;
        }
        const result = typeof step.stdin === 'string'
          ? await runStdin([...(step.unhurriedHook === true ? ['--require', unhurriedHook] : []), bundle, ...argv], env, home, fill(step.stdin, vars))
          : SUBPROCESS_STEPS.has(step.name) || goldenWorker === undefined
            ? await run(process.execPath, [bundle, ...argv], env, home, integrationTimeout(30_000))
            : await goldenWorker.run(argv, env, home);
        let parsed: unknown;
        try {
          parsed = JSON.parse(result.stdout);
        } catch {
          throw new Error(`${step.name}: stdout is not one JSON document (exit ${String(result.code)})\nstdout: ${result.stdout}\nstderr: ${result.stderr}`);
        }
        for (const [name, path] of Object.entries(step.capture ?? {})) vars.set(name, pick(parsed, path));
        await step.after?.(parsed, client);
        const actual: GoldenRecord = { argv: step.argv, exitCode: result.code, stdout: normalize(parsed) };
        if (updating) {
          writeGolden(step.name, actual);
          continue;
        }
        const expected = readGolden(step.name);
        if (expected === null) mismatches.push(`${step.name}: no golden (run pnpm run cli:goldens:update)`);
        else if (JSON.stringify(expected) !== JSON.stringify(actual)) {
          mismatches.push(`${step.name}:\n  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`);
        }
      }
    } finally {
      clientClosing = true;
      await client.end().catch(() => undefined);
    }
    const names = new Set(SCENARIO.map((step) => step.name));
    const stale = listGoldens().filter((name) => !names.has(name));
    if (updating) stale.forEach((name) => removeGolden(name));
    else mismatches.push(...stale.map((name) => `${name}: golden without a scenario step`));
    expect(mismatches).toEqual([]);
    const exitCodes = new Set(listGoldens().map((name) => readGolden(name)?.exitCode));
    for (const code of [0, 2, 3, 4, 5, 6]) expect(exitCodes, `exit code ${String(code)}`).toContain(code);
  }, integrationTimeout(120_000));

  it('a Stop hook stays silent and exits 0', async () => {
    const home = join(workDir, 'stop-hook');
    const outbox = join(home, 'outbox');
    mkdirSync(home, { recursive: true });
    const result = await runStdin(
      ['--require', unhurriedHook, bundle, 'hook', 'claude-code', 'Stop', '--outbox-dir', outbox, '--budget-ms', '1000'], cliEnv(home), home,
      JSON.stringify({ session_id: 'golden-stop', cwd: home }),
    );
    const listing = existsSync(outbox) ? readdirSync(outbox, { recursive: true, encoding: 'utf8' }).sort() : [];
    const diagnostics = JSON.stringify({ result, outbox: listing }, null, 2);
    expect(result, diagnostics).toEqual({ code: 0, stdout: '', stderr: '' });
    const entries = existsSync(join(outbox, 'entries')) ? readdirSync(join(outbox, 'entries')) : [];
    expect(entries, diagnostics).toHaveLength(1);
    expect(readFileSync(join(outbox, 'entries', entries[0] ?? ''), 'utf8'), diagnostics).toContain('"golden-stop"');
  }, integrationTimeout(15_000));
});
