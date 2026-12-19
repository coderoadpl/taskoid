import { spawnSync } from 'node:child_process';
import { accessSync, constants, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  planTodoistJsonMigration,
  stripUrlUserinfo,
  validation,
  type TaskoidJson,
  type TodoistJsonCandidate,
  type TodoistJsonConversionOptions,
  type TodoistJsonPlanItem,
} from '@taskoid/domain';

import { discoverGit, gitEnv, TASKOID_JSON, taskoidJsonText, writeTaskoidJsonAtomically } from './repo-config.js';

const TODOIST_JSON_MAX_DEPTH = 4;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.turbo', '.cache']);

const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;

const isPresent = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    return !hasCode(error, 'ENOENT');
  }
};

const todoistJsonIn = (directory: string): string | null => {
  const path = join(directory, '.claude', 'todoist.json');
  return isPresent(path) ? path : null;
};

const canonicalEntryPath = (path: string): string => {
  const absolute = resolvePath(path);
  try {
    if (basename(dirname(absolute)) === '.claude') {
      return join(realpathSync(dirname(dirname(absolute))), '.claude', basename(absolute));
    }
    return join(realpathSync(dirname(absolute)), basename(absolute));
  } catch {
    return absolute;
  }
};

const isWalkableDirectory = (path: string): boolean => {
  const absolute = resolvePath(path);
  if (basename(absolute) === 'todoist.json' && basename(dirname(absolute)) === '.claude') return false;
  try {
    lstatSync(absolute);
    return statSync(absolute).isDirectory();
  } catch {
    return false;
  }
};

const discoverEntries = (start: string, maxDepth = TODOIST_JSON_MAX_DEPTH): { sources: string[]; unreadable: TodoistJsonCandidate[] } => {
  if (!isWalkableDirectory(start)) return { sources: [canonicalEntryPath(start)], unreadable: [] };
  let root: string;
  try {
    root = realpathSync(start);
  } catch {
    return { sources: [canonicalEntryPath(start)], unreadable: [] };
  }
  const sources: string[] = [];
  const unreadableDirs: TodoistJsonCandidate[] = [];
  const visit = (directory: string, depth: number): void => {
    const own = todoistJsonIn(directory);
    if (own !== null) sources.push(own);
    if (depth >= maxDepth) return;
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      if (depth === 0) {
        unreadableDirs.push({
          source: directory,
          target: own === null ? join(directory, TASKOID_JSON) : directory,
          primary: true,
          error: unreadable('Directory is not readable', error instanceof Error ? error.message : String(error)),
        });
      }
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIPPED_DIRECTORIES.has(entry.name)) continue;
      visit(join(directory, entry.name), depth + 1);
    }
  };
  visit(root, 0);
  return { sources, unreadable: unreadableDirs };
};

export const discoverTodoistJson = (start: string, maxDepth = TODOIST_JSON_MAX_DEPTH): string[] =>
  discoverEntries(start, maxDepth).sources;

const legacyRepositoryUrl = (document: unknown): string | null => {
  if (typeof document !== 'object' || document === null || !('repositoryUrl' in document)) return null;
  return typeof document.repositoryUrl === 'string' ? document.repositoryUrl : null;
};

const localPathFromUrl = (value: string): string | null => {
  if (/^file:/iu.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'file:' || (url.hostname !== '' && url.hostname.toLowerCase() !== 'localhost')) return null;
      return fileURLToPath(url);
    } catch {
      return null;
    }
  }
  if (!value.includes('://') && !/^(?:[^@/]+@)?[^:/]+:.+$/u.test(value)) return value;
  return null;
};

const isConfirmedGitRoot = (directory: string): string | null => {
  const result = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir', '--is-inside-work-tree'], {
    cwd: directory,
    encoding: 'utf8',
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 2_000,
  });
  if (result.status !== 0) return null;
  const [commonDirLine = '', gitDirLine = '', insideLine = ''] = result.stdout.split('\n');
  if (commonDirLine === '' || gitDirLine === '' || insideLine === '') return null;
  try {
    const commonDir = realpathSync(commonDirLine);
    const gitDir = realpathSync(gitDirLine);
    if (insideLine.trim() === 'true') {
      const top = spawnSync('git', ['rev-parse', '--path-format=absolute', '--show-toplevel'], {
        cwd: directory,
        encoding: 'utf8',
        env: gitEnv(),
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 2_000,
      });
      const [topLevelLine = ''] = top.stdout.split('\n');
      if (top.status !== 0 || topLevelLine === '' || realpathSync(topLevelLine) !== directory) return null;
    } else if (gitDir !== directory) {
      return null;
    }
    return basename(commonDir) === '.git' ? dirname(commonDir) : commonDir;
  } catch {
    return null;
  }
};

const canonicalLocalRepo = (candidate: string): string | null => {
  for (const probe of candidate.endsWith('.git') ? [candidate] : [candidate, `${candidate}.git`]) {
    try {
      const canonical = realpathSync(probe);
      const stats = statSync(canonical);
      const target = stats.isDirectory() ? canonical : (stats.isFile() && basename(canonical) === '.git' ? dirname(canonical) : null);
      if (target === null) continue;
      const confirmed = isConfirmedGitRoot(target);
      if (confirmed !== null) return confirmed;
    } catch {
      continue;
    }
  }
  return null;
};

const localRepositoryKey = (raw: string, baseDir?: string): string | null => {
  const path = localPathFromUrl(raw);
  if (path === null) return null;
  const resolved = isAbsolute(path) ? path : (typeof baseDir === 'string' && baseDir !== '' ? resolvePath(baseDir, path) : null);
  if (resolved === null) return null;
  const canonical = canonicalLocalRepo(resolved);
  return canonical === null ? null : `local:${canonical}`;
};

const SCP_RESERVED_HOSTS = new Set(['http', 'https', 'ssh', 'git', 'ftp', 'file', 'javascript', 'data']);
const SCP_FALLBACK = /^([a-z0-9._-]+(?::[^@\s/]*)?@)?([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?):(\/*[^\s/][^\s]*)$/iu;

const stripScpFallback = (value: string): string | null => {
  if (value.includes('://') || value.includes('\\')) return null;
  const match = SCP_FALLBACK.exec(value);
  if (match === null) return null;
  const [, userinfo, host = '', path = ''] = match;
  if ((userinfo === undefined && SCP_RESERVED_HOSTS.has(host.toLowerCase())) || /^\/*[^/]*@/u.test(path)) return null;
  return `${host}:${path}`;
};

export const repositoryKey = (url: string, baseDir?: string): string | null => {
  const trimmed = url.trim();
  if (trimmed === '') return null;
  const localKey = localRepositoryKey(trimmed, baseDir);
  if (localKey !== null) return localKey;
  let stripped: string | null = null;
  try {
    stripped = stripUrlUserinfo(trimmed);
  } catch {
    stripped = stripScpFallback(trimmed);
  }
  if (stripped === null) return null;
  const parsed = stripped.includes('://') && URL.canParse(stripped) ? new URL(stripped) : null;
  const scp = parsed === null ? /^(?:[^@/]+@)?([^:/]+):(.+)$/u.exec(stripped) : null;
  const parsedPort = parsed === null || ((parsed.protocol === 'ssh:' || parsed.protocol === 'git+ssh:') && parsed.port === '22') ? '' : parsed.port;
  const host = parsed !== null
    ? `${parsed.hostname.toLowerCase()}${parsedPort === '' ? '' : `:${parsedPort}`}`
    : (scp?.[1] ?? '').toLowerCase();
  const rawPath = parsed !== null ? parsed.pathname : (scp === null ? null : `/${scp[2] ?? ''}`);
  if (host === '' || rawPath === null) return null;
  const path = rawPath.replace(/\/+$/u, '').replace(/\.git$/u, '').replace(/\/{2,}/gu, '/').replace(/^\/+/u, '');
  return path === '' ? null : `${host}/${path}`;
};

const originUrl = (directory: string): string | null => {
  const result = spawnSync('git', ['config', '--local', '--get', 'remote.origin.url'], {
    cwd: directory,
    encoding: 'utf8',
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 2_000,
  });
  const url = result.status === 0 ? result.stdout.trim() : '';
  return url === '' ? null : url;
};

const unreadable = (message: string, issue: string) => validation(message, { issues: [issue] });

const isRegularFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const isReadable = (path: string): boolean => {
  try {
    accessSync(path, constants.R_OK);
    return true;
  } catch {
    return false;
  }
};

const candidateFor = (source: string): TodoistJsonCandidate => {
  const owner = basename(dirname(source)) === '.claude' ? dirname(dirname(source)) : dirname(source);
  if (!isDirectory(owner)) {
    return {
      source,
      target: join(owner, TASKOID_JSON),
      primary: true,
      error: unreadable('Path is not accessible', 'Expected a regular file or directory'),
    };
  }
  if (!isReadable(owner)) {
    return {
      source,
      target: join(owner, TASKOID_JSON),
      primary: true,
      error: isRegularFile(source)
        ? unreadable('Directory is not readable; no .taskoid.json target is safe', 'Expected a readable directory')
        : unreadable('.claude/todoist.json is not a regular file', 'Expected a regular file'),
    };
  }
  const git = discoverGit(owner);
  if (git.kind === 'git-error') {
    return { source, target: join(git.rootHint, TASKOID_JSON), primary: true, error: unreadable('Git repository is unreadable; no .taskoid.json target is safe', git.message) };
  }
  const targetDirectory = git.kind === 'repo' ? git.mainRoot : owner;
  const target = join(targetDirectory, TASKOID_JSON);
  const primary = owner === targetDirectory;
  const remote = git.kind === 'repo' ? originUrl(git.topLevel) : null;
  const remoteRepoKey = remote === null ? null : repositoryKey(remote, targetDirectory);
  if (!isRegularFile(source)) {
    return {
      source, target, primary, repoKey: remoteRepoKey,
      error: unreadable('.claude/todoist.json is not a regular file', 'Expected a regular file'),
    };
  }
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(source, 'utf8'));
  } catch (error) {
    return {
      source, target, primary, repoKey: remoteRepoKey,
      error: unreadable('.claude/todoist.json is not readable JSON', error instanceof Error ? error.message : String(error)),
    };
  }
  const legacy = legacyRepositoryUrl(document);
  const repoKey = remoteRepoKey ?? (legacy === null ? null : repositoryKey(legacy));
  return { source, target, primary, repoKey, document };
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

type WriteAttempt = { ok: true; write: TargetState } | { ok: false; error: ReturnType<typeof validation> };

const targetState = (target: string, config: TaskoidJson, write: boolean): WriteAttempt => {
  const existing = existingTarget(target, taskoidJsonText(config));
  if (existing !== 'absent') return { ok: true, write: existing === 'same' ? 'unchanged' : 'target-exists' };
  if (!write) return { ok: true, write: 'dry-run' };
  try {
    writeTaskoidJsonAtomically(target, config);
  } catch (error) {
    if (hasCode(error, 'EEXIST')) return { ok: true, write: 'target-exists' };
    return { ok: false, error: unreadable('Could not write .taskoid.json', error instanceof Error ? error.message : String(error)) };
  }
  return { ok: true, write: 'written' };
};

const writesTarget = (item: TodoistJsonPlanItem): item is Extract<TodoistJsonPlanItem, { status: 'convert' | 'duplicate' }> =>
  item.status === 'convert' || (item.status === 'duplicate' && item.scope === 'repository');

export const migrateTodoistJson = (
  paths: readonly string[],
  options: TodoistJsonConversionOptions & { write: boolean },
): MigrationReport => {
  const discoveredEntries = paths.map((path) => discoverEntries(path));
  const discovered = [...new Set(discoveredEntries.flatMap((entry) => entry.sources))].map(candidateFor);
  const unreadableCandidates = [...new Map(
    discoveredEntries.flatMap((entry) => entry.unreadable).map((candidate) => [candidate.source, candidate]),
  ).values()];
  const known = new Set([...discovered, ...unreadableCandidates].map((candidate) => candidate.source));
  const mainCheckouts = [...new Set(mainCheckoutSources(discovered))].filter((source) => !known.has(source)).map(candidateFor);
  const candidates = [...mainCheckouts, ...discovered, ...unreadableCandidates];
  const items = planTodoistJsonMigration(candidates, options).map((item): MigrationItem => {
    if (!writesTarget(item)) return { ...item, write: 'skipped' };
    const outcome = targetState(item.target, item.taskoidJson, options.write);
    return outcome.ok
      ? { ...item, write: outcome.write }
      : { status: 'invalid', source: item.source, target: item.target, error: outcome.error, write: 'skipped' };
  });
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
