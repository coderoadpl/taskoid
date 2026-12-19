import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, lstatSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, parse, resolve } from 'node:path';

import { z } from 'zod';

import { safeParseTaskoidJson, type TaskoidJson, type TaskoidJsonRoute } from '@taskoid/domain';

import { HOOK_INNER_ENV } from './hook-supervisor.js';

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

const gitOutcome = (args: readonly string[], status: number | null, signal: string | null, stdout: string, stderrText: string): GitRun => {
  const stderr = stderrText.trim();
  if (status !== 0) {
    const message = stderr === '' ? `git ${args[0] ?? ''} exited with ${String(status ?? signal)}` : stderr;
    return { ok: false, message, notARepository: /not a git repository/i.test(stderr) };
  }
  return { ok: true, stdout };
};

const runGit = (cwd: string, args: readonly string[], timeout: number): GitRun => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'], timeout });
  if (result.error !== undefined) return { ok: false, message: `git ${args[0] ?? ''} failed: ${result.error.message}`, notARepository: false };
  return gitOutcome(args, result.status, result.signal, result.stdout, result.stderr);
};

const killGroup = (pid: number | undefined): void => {
  if (pid === undefined) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
};

const runGitAsync = (cwd: string, args: readonly string[], timeout: number, signal?: AbortSignal): Promise<GitRun> => new Promise((resolve) => {
  if (timeout <= 0 || signal?.aborted === true) {
    resolve({ ok: false, message: `git ${args[0] ?? ''} had no time left`, notARepository: false });
    return;
  }
  const child = spawn('git', args, { cwd, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'], detached: process.env[HOOK_INNER_ENV] !== '1' });
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let settled = false;
  const settle = (run: GitRun) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    resolve(run);
  };
  const stop = (message: string) => {
    killGroup(child.pid);
    child.stdout.destroy();
    child.stderr.destroy();
    child.unref();
    settle({ ok: false, message, notARepository: false });
  };
  const abort = () => { stop(`git ${args[0] ?? ''} was cancelled`); };
  const timer = Number.isFinite(timeout) ? setTimeout(() => { stop(`git ${args[0] ?? ''} timed out after ${String(timeout)} ms`); }, timeout) : undefined;
  signal?.addEventListener('abort', abort, { once: true });
  child.stdout.on('data', (chunk: Buffer) => { stdout.push(chunk); });
  child.stderr.on('data', (chunk: Buffer) => { stderr.push(chunk); });
  child.once('error', (error) => { settle({ ok: false, message: `git ${args[0] ?? ''} failed: ${error.message}`, notARepository: false }); });
  child.once('close', (status, signal) => {
    settle(gitOutcome(args, status, signal, Buffer.concat(stdout).toString('utf8'), Buffer.concat(stderr).toString('utf8')));
  });
});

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

const REV_PARSE = ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir'];
const WORKTREE_LIST = ['worktree', 'list', '--porcelain'];

const mainWorktreeIn = (listed: GitRun, commonDir: string): string | null => {
  if (!listed.ok) return null;
  const [firstLine, ...rest] = listed.stdout.split('\n\n')[0]?.split('\n') ?? [];
  if (firstLine?.startsWith('worktree ') !== true || rest.includes('bare')) return null;
  const path = realpathOrSelf(firstLine.slice('worktree '.length));
  return gitdirOf(path) === commonDir ? path : null;
};

type Located = { kind: 'done'; discovery: GitDiscovery } | { kind: 'linked'; topLevel: string; commonDir: string; gitEntry: string | null };

const locate = (directory: string, gitEntry: string | null, located: GitRun): Located => {
  const done = (discovery: GitDiscovery): Located => ({ kind: 'done', discovery });
  if (!located.ok) {
    return done(gitEntry === null && located.notARepository ? { kind: 'not-git' } : gitError(directory, gitEntry, located.message));
  }
  const [topLevelLine = '', commonDirLine = '', gitDirLine = ''] = located.stdout.split('\n');
  if (topLevelLine === '' || commonDirLine === '' || gitDirLine === '') {
    return done(gitError(directory, gitEntry, 'git rev-parse returned no repository root'));
  }
  const topLevel = realpathOrSelf(topLevelLine);
  if (gitEntry !== null && realpathOrSelf(dirname(gitEntry)) !== topLevel) {
    return done(gitError(directory, gitEntry, `git ignored ${gitEntry} and resolved ${topLevel} instead; ${gitEntry} is not a usable repository`));
  }
  const commonDir = realpathOrSelf(commonDirLine);
  if (realpathOrSelf(gitDirLine) === commonDir) return done({ kind: 'repo', topLevel, mainRoot: topLevel, linkedWorktree: false });
  return { kind: 'linked', topLevel, commonDir, gitEntry };
};

const linkedDiscovery = (directory: string, linked: Extract<Located, { kind: 'linked' }>, listed: GitRun): GitDiscovery => {
  const mainRoot = mainWorktreeIn(listed, linked.commonDir);
  if (mainRoot === null) {
    return gitError(directory, linked.gitEntry, `the main checkout of linked worktree ${linked.topLevel} cannot be located from its git directory ${linked.commonDir}`);
  }
  return { kind: 'repo', topLevel: linked.topLevel, mainRoot, linkedWorktree: mainRoot !== linked.topLevel };
};

export const discoverGit = (directory: string, timeout = GIT_TIMEOUT_MS): GitDiscovery => {
  const located = locate(directory, nearestGitEntry(directory), runGit(directory, REV_PARSE, timeout));
  return located.kind === 'done' ? located.discovery : linkedDiscovery(directory, located, runGit(located.topLevel, WORKTREE_LIST, timeout));
};

const discoverGitBefore = async (directory: string, deadline: number, now: () => number, signal?: AbortSignal): Promise<GitDiscovery> => {
  const located = locate(directory, nearestGitEntry(directory), await runGitAsync(directory, REV_PARSE, deadline - now(), signal));
  if (located.kind === 'done') return located.discovery;
  return linkedDiscovery(directory, located, await runGitAsync(located.topLevel, WORKTREE_LIST, deadline - now(), signal));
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

const fromDiscovery = (cwd: string, git: GitDiscovery): RepoResolution => {
  if (git.kind === 'git-error') {
    return { cwd, repoRoot: null, mainRepoRoot: null, linkedWorktree: false, status: 'invalid', reason: 'git', configPath: git.gitPath, issues: [git.message] };
  }
  if (git.kind === 'not-git') {
    const base = { cwd, repoRoot: null, mainRepoRoot: null, linkedWorktree: false };
    const configPath = nearestAncestorConfig(cwd);
    return configPath === null ? { ...base, status: 'unmapped', configPath } : fromConfig(base, configPath);
  }
  const base = { cwd, repoRoot: git.topLevel, mainRepoRoot: git.mainRoot, linkedWorktree: git.linkedWorktree };
  const configPath = join(git.mainRoot, TASKOID_JSON);
  return isPresent(configPath) ? fromConfig(base, configPath) : { ...base, status: 'unmapped', configPath: null };
};

export const resolveRepoConfig = (directory: string, gitTimeoutMs = GIT_TIMEOUT_MS): RepoResolution => {
  const cwd = realpathSync(directory);
  return fromDiscovery(cwd, discoverGit(cwd, gitTimeoutMs));
};

export const resolveRepoConfigBefore = async (directory: string, deadline: number, now: () => number, signal?: AbortSignal): Promise<RepoResolution> => {
  const cwd = realpathSync(directory);
  return fromDiscovery(cwd, await discoverGitBefore(cwd, deadline, now, signal));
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
