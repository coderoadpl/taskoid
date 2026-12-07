import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  planTodoistJsonMigration,
  stripUrlUserinfo,
  validation,
  type TaskoidJson,
  type TodoistJsonCandidate,
  type TodoistJsonConversionOptions,
  type TodoistJsonPlanItem,
} from '@taskoid/domain';

import { discoverGit, TASKOID_JSON, taskoidJsonText, writeTaskoidJsonAtomically } from './repo-config.js';

const TODOIST_JSON_MAX_DEPTH = 4;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache']);

const todoistJsonIn = (directory: string): string | null => {
  const path = join(directory, '.claude', 'todoist.json');
  try {
    return statSync(path).isFile() ? path : null;
  } catch {
    return null;
  }
};

export const discoverTodoistJson = (start: string, maxDepth = TODOIST_JSON_MAX_DEPTH): string[] => {
  const root = realpathSync(start);
  if (statSync(root).isFile()) return [root];
  const found: string[] = [];
  const visit = (directory: string, depth: number): void => {
    const own = todoistJsonIn(directory);
    if (own !== null) found.push(own);
    if (depth >= maxDepth) return;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      visit(join(directory, entry.name), depth + 1);
    }
  };
  visit(root, 0);
  return found;
};

const legacyRepositoryUrl = (document: unknown): string | null => {
  if (typeof document !== 'object' || document === null || !('repositoryUrl' in document)) return null;
  return typeof document.repositoryUrl === 'string' ? document.repositoryUrl : null;
};

export const repositoryKey = (url: string): string | null => {
  let stripped: string;
  try {
    stripped = stripUrlUserinfo(url.trim());
  } catch {
    return null;
  }
  const parsed = stripped.includes('://') && URL.canParse(stripped) ? new URL(stripped) : null;
  const scp = parsed === null ? /^(?:[^@/]+@)?([^:/]+):(.+)$/u.exec(stripped) : null;
  const hostAndPath = parsed === null ? scp && `${scp[1] ?? ''}/${scp[2] ?? ''}` : `${parsed.hostname}${parsed.pathname}`;
  if (hostAndPath === null) return null;
  const key = hostAndPath.toLowerCase().replace(/\/+$/u, '').replace(/\.git$/u, '').replace(/\/{2,}/gu, '/');
  return key === '' ? null : key;
};

const originUrl = (directory: string): string | null => {
  const result = spawnSync('git', ['config', '--get', 'remote.origin.url'], { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2_000 });
  const url = result.status === 0 ? result.stdout.trim() : '';
  return url === '' ? null : url;
};

const unreadable = (message: string, issue: string) => validation(message, { issues: [issue] });

const candidateFor = (source: string): TodoistJsonCandidate => {
  const owner = basename(dirname(source)) === '.claude' ? dirname(dirname(source)) : dirname(source);
  const git = discoverGit(owner);
  if (git.kind === 'git-error') {
    return { source, target: join(git.rootHint, TASKOID_JSON), primary: true, error: unreadable('Git repository is unreadable; no .taskoid.json target is safe', git.message) };
  }
  const targetDirectory = git.kind === 'repo' ? git.mainRoot : owner;
  const target = join(targetDirectory, TASKOID_JSON);
  const primary = owner === targetDirectory;
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(source, 'utf8'));
  } catch (error) {
    return { source, target, primary, error: unreadable('.claude/todoist.json is not readable JSON', error instanceof Error ? error.message : String(error)) };
  }
  const remote = git.kind === 'repo' ? originUrl(owner) : null;
  const legacy = legacyRepositoryUrl(document);
  const repoKey = (remote === null ? null : repositoryKey(remote)) ?? (legacy === null ? null : repositoryKey(legacy));
  return { source, target, primary, repoKey, document };
};

const isPresent = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

const mainCheckoutSources = (candidates: readonly TodoistJsonCandidate[]): string[] => candidates.flatMap((candidate) => {
  if (candidate.primary) return [];
  const legacy = join(dirname(candidate.target), '.claude', 'todoist.json');
  return isPresent(legacy) ? [legacy] : [];
});

type TargetState = 'dry-run' | 'written' | 'unchanged' | 'target-exists' | 'skipped';

type MigrationItem = TodoistJsonPlanItem & { write: TargetState };

export interface MigrationReport {
  write: boolean;
  items: MigrationItem[];
  counts: Record<TodoistJsonPlanItem['status'] | 'written' | 'unchanged' | 'targetExists', number>;
}

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;

const existingTarget = (path: string, expected: string): 'absent' | 'same' | 'other' => {
  let isRegularFile: boolean;
  try {
    isRegularFile = lstatSync(path).isFile();
  } catch (error) {
    return hasCode(error, 'ENOENT') ? 'absent' : 'other';
  }
  if (!isRegularFile) return 'other';
  try {
    return readFileSync(path, 'utf8') === expected ? 'same' : 'other';
  } catch {
    return 'other';
  }
};

const targetState = (target: string, config: TaskoidJson, write: boolean): TargetState => {
  const existing = existingTarget(target, taskoidJsonText(config));
  if (existing !== 'absent') return existing === 'same' ? 'unchanged' : 'target-exists';
  if (!write) return 'dry-run';
  try {
    writeTaskoidJsonAtomically(target, config);
  } catch (error) {
    if (hasCode(error, 'EEXIST')) return 'target-exists';
    throw error;
  }
  return 'written';
};

const writesTarget = (item: TodoistJsonPlanItem): item is Extract<TodoistJsonPlanItem, { status: 'convert' | 'duplicate' }> =>
  item.status === 'convert' || (item.status === 'duplicate' && item.scope === 'repository');

export const migrateTodoistJson = (
  paths: readonly string[],
  options: TodoistJsonConversionOptions & { write: boolean },
): MigrationReport => {
  const discovered = [...new Set(paths.flatMap((path) => discoverTodoistJson(path)))].map(candidateFor);
  const known = new Set(discovered.map((candidate) => candidate.source));
  const mainCheckouts = [...new Set(mainCheckoutSources(discovered))].filter((source) => !known.has(source)).map(candidateFor);
  const candidates = [...mainCheckouts, ...discovered];
  const items = planTodoistJsonMigration(candidates, options).map((item): MigrationItem => ({
    ...item,
    write: writesTarget(item) ? targetState(item.target, item.taskoidJson, options.write) : 'skipped',
  }));
  const count = (predicate: (item: MigrationItem) => boolean): number => items.filter(predicate).length;
  return {
    write: options.write,
    items,
    counts: {
      convert: count((item) => item.status === 'convert'),
      duplicate: count((item) => item.status === 'duplicate'),
      conflict: count((item) => item.status === 'conflict'),
      invalid: count((item) => item.status === 'invalid'),
      written: count((item) => item.write === 'written'),
      unchanged: count((item) => item.write === 'unchanged'),
      targetExists: count((item) => item.write === 'target-exists'),
    },
  };
};
