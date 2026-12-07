import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';

import { z } from 'zod';

import { safeParseTaskoidJson, type TaskoidJson, type TaskoidJsonRoute } from '@taskoid/domain';

export const TASKOID_JSON = '.taskoid.json';

const GIT_TIMEOUT_MS = 2_000;
const GIT_ENV_OVERRIDES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_CEILING_DIRECTORIES'];

export type GitDiscovery =
  | { kind: 'repo'; topLevel: string; mainRoot: string; linkedWorktree: boolean }
  | { kind: 'not-git' }
  | { kind: 'git-error'; rootHint: string; gitPath: string; message: string };

export const gitEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(
    ([key]) => !GIT_ENV_OVERRIDES.includes(key) && key !== 'GIT_CONFIG' && !key.startsWith('GIT_CONFIG_'),
  ));

const realpathOrSelf = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

const nearestGitEntry = (directory: string): string | null => {
  let current = directory;
  const root = parse(current).root;
  while (true) {
    const candidate = join(current, '.git');
    if (exists(candidate)) return candidate;
    if (current === root) return null;
    current = dirname(current);
  }
};

type GitRun = { ok: true; stdout: string } | { ok: false; message: string; notARepository: boolean };

const runGit = (cwd: string, args: readonly string[], timeout: number): GitRun => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'], timeout });
  if (result.error !== undefined) return { ok: false, message: `git ${args[0] ?? ''} failed: ${result.error.message}`, notARepository: false };
  const stderr = result.stderr.trim();
  if (result.status !== 0) {
    const message = stderr === '' ? `git ${args[0] ?? ''} exited with ${String(result.status ?? result.signal)}` : stderr;
    return { ok: false, message, notARepository: /not a git repository/i.test(stderr) };
  }
  return { ok: true, stdout: result.stdout };
};

const gitError = (directory: string, gitPath: string | null, message: string): GitDiscovery => {
  const path = gitPath ?? join(directory, '.git');
  return { kind: 'git-error', rootHint: dirname(path), gitPath: path, message };
};

const gitdirOf = (worktree: string): string | null => {
  const entry = join(worktree, '.git');
  try {
    if (lstatSync(entry).isDirectory()) return realpathOrSelf(entry);
    const match = /^gitdir: (.+)$/mu.exec(readFileSync(entry, 'utf8'));
    return match?.[1] === undefined ? null : realpathOrSelf(resolve(worktree, match[1].trim()));
  } catch {
    return null;
  }
};

const listedMainWorktree = (topLevel: string, commonDir: string, timeout: number): string | null => {
  const listed = runGit(topLevel, ['worktree', 'list', '--porcelain'], timeout);
  if (!listed.ok) return null;
  const [firstLine, ...rest] = listed.stdout.split('\n\n')[0]?.split('\n') ?? [];
  if (firstLine?.startsWith('worktree ') !== true || rest.includes('bare')) return null;
  const path = realpathOrSelf(firstLine.slice('worktree '.length));
  return gitdirOf(path) === commonDir ? path : null;
};

export const discoverGit = (directory: string, timeout = GIT_TIMEOUT_MS): GitDiscovery => {
  const gitEntry = nearestGitEntry(directory);
  const located = runGit(directory, ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir'], timeout);
  if (!located.ok) {
    return gitEntry === null && located.notARepository ? { kind: 'not-git' } : gitError(directory, gitEntry, located.message);
  }
  const [topLevelLine = '', commonDirLine = '', gitDirLine = ''] = located.stdout.split('\n');
  if (topLevelLine === '' || commonDirLine === '' || gitDirLine === '') {
    return gitError(directory, gitEntry, 'git rev-parse returned no repository root');
  }
  const topLevel = realpathOrSelf(topLevelLine);
  if (gitEntry !== null && realpathOrSelf(dirname(gitEntry)) !== topLevel) {
    return gitError(directory, gitEntry, `git ignored ${gitEntry} and resolved ${topLevel} instead; ${gitEntry} is not a usable repository`);
  }
  const commonDir = realpathOrSelf(commonDirLine);
  if (realpathOrSelf(gitDirLine) === commonDir) return { kind: 'repo', topLevel, mainRoot: topLevel, linkedWorktree: false };
  const mainRoot = listedMainWorktree(topLevel, commonDir, timeout);
  if (mainRoot === null) {
    return gitError(directory, gitEntry, `the main checkout of linked worktree ${topLevel} cannot be located from its git directory ${commonDir}`);
  }
  return { kind: 'repo', topLevel, mainRoot, linkedWorktree: mainRoot !== topLevel };
};

interface ResolutionBase {
  cwd: string;
  repoRoot: string | null;
  mainRepoRoot: string | null;
  linkedWorktree: boolean;
}

export type RepoResolution =
  | ResolutionBase & { status: 'unmapped'; configPath: null }
  | ResolutionBase & { status: 'invalid'; reason: 'config' | 'git'; configPath: string; issues: string[] }
  | ResolutionBase & { status: 'declined'; configPath: string; askedAt: string }
  | ResolutionBase & {
    status: 'project';
    configPath: string;
    origin: string | null;
    workspaceId: string;
    projectId: string;
    displayName: string | null;
    defaultLabelIds: string[];
  }
  | ResolutionBase & { status: 'shared'; configPath: string; origin: string | null; workspaceId: string; candidates: TaskoidJsonRoute[] };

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

const isRegularFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const parseTaskoidJson = (path: string): { ok: true; value: TaskoidJson } | { ok: false; issues: string[] } => {
  if (!isRegularFile(path)) return { ok: false, issues: [`${TASKOID_JSON} is not a regular file`] };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { ok: false, issues: [`${TASKOID_JSON} is not readable JSON: ${error instanceof Error ? error.message : String(error)}`] };
  }
  const parsed = safeParseTaskoidJson(raw);
  if (parsed.success) return { ok: true, value: parsed.data };
  return { ok: false, issues: z.prettifyError(parsed.error).split('\n').filter((line) => line.trim() !== '') };
};

const fromConfig = (base: ResolutionBase, configPath: string): RepoResolution => {
  const parsed = parseTaskoidJson(configPath);
  if (!parsed.ok) return { ...base, status: 'invalid', reason: 'config', configPath, issues: parsed.issues };
  const config = parsed.value;
  if ('declined' in config) return { ...base, status: 'declined', configPath, askedAt: config.askedAt };
  const target = { configPath, origin: config.origin ?? null, workspaceId: config.workspaceId };
  return config.mode === 'project'
    ? {
      ...base, ...target, status: 'project', projectId: config.projectId,
      displayName: config.displayName ?? null, defaultLabelIds: config.defaultLabelIds ?? [],
    }
    : { ...base, ...target, status: 'shared', candidates: config.routes };
};

const nearestAncestorConfig = (directory: string): string | null => {
  let current = directory;
  const root = parse(current).root;
  while (true) {
    const candidate = join(current, TASKOID_JSON);
    if (isPresent(candidate)) return candidate;
    if (current === root) return null;
    current = dirname(current);
  }
};

export const resolveRepoConfig = (directory: string, gitTimeoutMs = GIT_TIMEOUT_MS): RepoResolution => {
  const cwd = realpathSync(directory);
  const git = discoverGit(cwd, gitTimeoutMs);
  if (git.kind === 'git-error') {
    return { cwd, repoRoot: null, mainRepoRoot: null, linkedWorktree: false, status: 'invalid', reason: 'git', configPath: git.gitPath, issues: [git.message] };
  }
  if (git.kind === 'not-git') {
    const base = { cwd, repoRoot: null, mainRepoRoot: null, linkedWorktree: false };
    const configPath = nearestAncestorConfig(cwd);
    return configPath === null ? { ...base, status: 'unmapped', configPath } : fromConfig(base, configPath);
  }
  const base = { cwd, repoRoot: git.topLevel, mainRepoRoot: git.mainRoot, linkedWorktree: git.linkedWorktree };
  const configPath = [join(git.mainRoot, TASKOID_JSON), join(git.topLevel, TASKOID_JSON)].find(isPresent);
  return configPath === undefined ? { ...base, status: 'unmapped', configPath: null } : fromConfig(base, configPath);
};

export const taskoidJsonText = (config: TaskoidJson): string => `${JSON.stringify(config, null, 2)}\n`;

export const writeTaskoidJsonAtomically = (path: string, config: TaskoidJson): void => {
  const tempFile = join(dirname(path), `.taskoid.json.${String(process.pid)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tempFile, taskoidJsonText(config), { encoding: 'utf8', flag: 'wx' });
    linkSync(tempFile, path);
  } finally {
    rmSync(tempFile, { force: true });
  }
};

export const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
