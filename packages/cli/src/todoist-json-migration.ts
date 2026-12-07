import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import {
  planTodoistJsonMigration,
  validation,
  type TaskoidJson,
  type TodoistJsonCandidate,
  type TodoistJsonConversionOptions,
  type TodoistJsonPlanItem,
} from '@taskoid/domain';

import { gitLocation, TASKOID_JSON, taskoidJsonText, writeTaskoidJsonAtomically } from './repo-config.js';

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

type Candidate = TodoistJsonCandidate | { source: string; target: string; readError: string };

const candidateFor = (source: string): Candidate => {
  const owner = basename(dirname(source)) === '.claude' ? dirname(dirname(source)) : dirname(source);
  const git = gitLocation(owner);
  const targetDirectory = git === null ? owner : git.mainRoot;
  const target = join(targetDirectory, TASKOID_JSON);
  try {
    return { source, target, primary: owner === targetDirectory, document: JSON.parse(readFileSync(source, 'utf8')) };
  } catch (error) {
    return { source, target, readError: error instanceof Error ? error.message : String(error) };
  }
};

type TargetState = 'dry-run' | 'written' | 'unchanged' | 'target-exists' | 'skipped';

type MigrationItem = TodoistJsonPlanItem & { write: TargetState };

export interface MigrationReport {
  write: boolean;
  items: MigrationItem[];
  counts: Record<TodoistJsonPlanItem['status'] | 'written' | 'unchanged' | 'targetExists', number>;
}

const existingText = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

const targetState = (target: string, config: TaskoidJson, write: boolean): TargetState => {
  const existing = existingText(target);
  if (existing !== null) return existing === taskoidJsonText(config) ? 'unchanged' : 'target-exists';
  if (!write) return 'dry-run';
  writeTaskoidJsonAtomically(target, config);
  return 'written';
};

export const migrateTodoistJson = (
  paths: readonly string[],
  options: TodoistJsonConversionOptions & { write: boolean },
): MigrationReport => {
  const sources = [...new Set(paths.flatMap((path) => discoverTodoistJson(path)))];
  const candidates = sources.map(candidateFor);
  const planned = new Map(planTodoistJsonMigration(
    candidates.flatMap((candidate) => 'document' in candidate ? [candidate] : []),
    options,
  ).map((item) => [item.source, item]));
  const plan = candidates.map((candidate): TodoistJsonPlanItem => 'readError' in candidate
    ? { status: 'invalid', source: candidate.source, target: candidate.target, error: validation('.claude/todoist.json is not readable JSON', { issues: [candidate.readError] }) }
    : planned.get(candidate.source) ?? { status: 'invalid', source: candidate.source, target: candidate.target, error: validation('Not planned') });
  const items = plan.map((item): MigrationItem => ({
    ...item,
    write: item.status === 'convert' ? targetState(item.target, item.taskoidJson, options.write) : 'skipped',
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
