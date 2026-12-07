import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, parse } from 'node:path';

import { z } from 'zod';

import { safeParseTaskoidJson, type TaskoidJson, type TaskoidJsonRoute } from '@taskoid/domain';

export const TASKOID_JSON = '.taskoid.json';

const GIT_TIMEOUT_MS = 2_000;
const GIT_ENV_OVERRIDES = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_CEILING_DIRECTORIES'];

export interface GitLocation {
  topLevel: string;
  mainRoot: string;
  linkedWorktree: boolean;
}

const gitEnv = (): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !GIT_ENV_OVERRIDES.includes(key)));

const realpathOrSelf = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

export const gitLocation = (directory: string): GitLocation | null => {
  let output: string;
  try {
    output = execFileSync('git', ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], {
      cwd: directory,
      encoding: 'utf8',
      env: gitEnv(),
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
    });
  } catch {
    return null;
  }
  const [topLevelLine, commonDirLine] = output.split('\n');
  if (topLevelLine === undefined || topLevelLine === '' || commonDirLine === undefined || commonDirLine === '') return null;
  const topLevel = realpathOrSelf(topLevelLine);
  const commonDir = realpathOrSelf(commonDirLine);
  const mainRoot = basename(commonDir) === '.git' ? dirname(commonDir) : topLevel;
  return { topLevel, mainRoot, linkedWorktree: mainRoot !== topLevel };
};

interface ResolutionBase {
  cwd: string;
  repoRoot: string | null;
  mainRepoRoot: string | null;
  linkedWorktree: boolean;
}

export type RepoResolution =
  | ResolutionBase & { status: 'unmapped'; configPath: null }
  | ResolutionBase & { status: 'invalid'; configPath: string; issues: string[] }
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

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const parseTaskoidJson = (path: string): { ok: true; value: TaskoidJson } | { ok: false; issues: string[] } => {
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
  if (!parsed.ok) return { ...base, status: 'invalid', configPath, issues: parsed.issues };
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
    if (isFile(candidate)) return candidate;
    if (current === root) return null;
    current = dirname(current);
  }
};

export const resolveRepoConfig = (directory: string): RepoResolution => {
  const cwd = realpathSync(directory);
  const git = gitLocation(cwd);
  if (git === null) {
    const base = { cwd, repoRoot: null, mainRepoRoot: null, linkedWorktree: false };
    const configPath = nearestAncestorConfig(cwd);
    return configPath === null ? { ...base, status: 'unmapped', configPath } : fromConfig(base, configPath);
  }
  const base = { cwd, repoRoot: git.topLevel, mainRepoRoot: git.mainRoot, linkedWorktree: git.linkedWorktree };
  const configPath = [join(git.mainRoot, TASKOID_JSON), join(git.topLevel, TASKOID_JSON)].find(isFile);
  return configPath === undefined ? { ...base, status: 'unmapped', configPath: null } : fromConfig(base, configPath);
};

export const taskoidJsonText = (config: TaskoidJson): string => `${JSON.stringify(config, null, 2)}\n`;

export const writeTaskoidJsonAtomically = (path: string, config: TaskoidJson): void => {
  const tempFile = join(dirname(path), `.taskoid.json.${String(process.pid)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tempFile, taskoidJsonText(config), { encoding: 'utf8', flag: 'wx' });
    renameSync(tempFile, path);
  } catch (error) {
    rmSync(tempFile, { force: true });
    throw error;
  }
};

export const isDirectory = (path: string): boolean => existsSync(path) && statSync(path).isDirectory();
