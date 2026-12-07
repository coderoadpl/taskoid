import { z } from 'zod';
import { err, ok, validation, type AppError, type Result } from '@taskoid/domain';

export const REPO_CONFIG_FILE = '.taskoid.json';
const MAX_CONFIG_LENGTH = 65_536;

const workspaceRef = z.string().regex(/^wsp_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
const projectRef = z.string().regex(/^prj_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);
const labelRef = z.string().regex(/^lbl_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$/);

export const repoConfigSchema = z.union([
  z.object({ version: z.literal(1), declined: z.literal(true), askedAt: z.string().min(1) }),
  z.object({
    version: z.literal(1), origin: z.string().optional(), workspaceId: workspaceRef, mode: z.literal('project'), projectId: projectRef,
    displayName: z.string().optional(), defaultLabelIds: z.array(labelRef).optional(),
  }),
  z.object({
    version: z.literal(1), origin: z.string().optional(), workspaceId: workspaceRef, mode: z.literal('shared'),
    routes: z.array(z.object({ projectId: projectRef, label: z.string().min(1), description: z.string().optional() })).min(1),
  }),
]);
export type RepoConfig = z.infer<typeof repoConfigSchema>;

export interface RepoConfigMatch {
  path: string;
  config: RepoConfig;
}

export type RepoConfigResolver = (cwd: string | undefined) => Promise<Result<RepoConfigMatch | null, AppError>>;

export type EntryKind = 'file' | 'directory' | 'other';

export interface RepoFs {
  realpath: (path: string) => Promise<string | null>;
  lstat: (path: string) => Promise<EntryKind | null>;
  readText: (path: string) => Promise<string>;
  listWorktrees: (directory: string) => Promise<string | null>;
}

interface GitCheckout {
  top: string;
  main: string;
}

type Lookup<T> = Promise<Result<T, AppError>>;

const join = (directory: string, name: string) => (directory === '/' ? `/${name}` : `${directory}/${name}`);
const resolveFrom = (base: string, path: string) => (path.startsWith('/') ? path : join(base, path));

const ancestors = (cwd: string): string[] => {
  const parts = cwd.split('/').filter((part) => part !== '');
  const directories: string[] = [];
  for (let depth = parts.length; depth >= 0; depth -= 1) directories.push(`/${parts.slice(0, depth).join('/')}`);
  return directories;
};

const corrupt = (directory: string, reason: string) => err(validation(`${join(directory, '.git')} is not a usable git checkout: ${reason}`));

const gitDirTarget = (text: string) => /^gitdir: (.+)$/m.exec(text)?.[1]?.trim();

const gitDirOf = async (worktree: string, fs: RepoFs): Promise<string | null> => {
  const dotGit = join(worktree, '.git');
  const kind = await fs.lstat(dotGit);
  if (kind === 'directory') return fs.realpath(dotGit);
  if (kind !== 'file') return null;
  const target = gitDirTarget(await fs.readText(dotGit));
  return target === undefined || target === '' ? null : fs.realpath(resolveFrom(worktree, target));
};

const listedMainWorktree = async (top: string, commonDir: string, fs: RepoFs): Promise<string | null> => {
  const listing = await fs.listWorktrees(top);
  const block = listing?.split('\n\n')[0]?.split('\n') ?? [];
  const listed = /^worktree (.+)$/.exec(block[0] ?? '')?.[1];
  if (listed === undefined || block.includes('bare')) return null;
  const main = await fs.realpath(listed);
  return main !== null && await gitDirOf(main, fs) === commonDir ? main : null;
};

const mainCheckoutOf = async (top: string, fs: RepoFs): Lookup<string> => {
  const target = gitDirTarget(await fs.readText(join(top, '.git')));
  if (target === undefined || target === '') return corrupt(top, 'missing gitdir');
  const gitDir = await fs.realpath(resolveFrom(top, target));
  if (gitDir === null) return corrupt(top, 'gitdir does not exist');
  const commonDirKind = await fs.lstat(join(gitDir, 'commondir'));
  if (commonDirKind === null) return ok(top);
  if (commonDirKind !== 'file') return corrupt(top, 'commondir is not a regular file');
  const commonDir = await fs.realpath(resolveFrom(gitDir, (await fs.readText(join(gitDir, 'commondir'))).trim()));
  if (commonDir === null) return corrupt(top, 'commondir does not exist');
  const main = await listedMainWorktree(top, commonDir, fs);
  if (main === null) return corrupt(top, 'git lists no main checkout whose git dir is this worktree\'s common dir (separate git dir or bare repository)');
  return ok(main);
};

const gitCheckoutOf = async (cwd: string, fs: RepoFs): Lookup<GitCheckout | null> => {
  for (const directory of ancestors(cwd)) {
    const kind = await fs.lstat(join(directory, '.git'));
    if (kind === null) continue;
    if (kind === 'directory') return ok({ top: directory, main: directory });
    if (kind !== 'file') return corrupt(directory, 'not a file or directory');
    const main = await mainCheckoutOf(directory, fs);
    return main.ok ? ok({ top: directory, main: main.value }) : main;
  }
  return ok(null);
};

const parseJson = (text: string): Result<unknown, AppError> => {
  try {
    return ok(JSON.parse(text));
  } catch {
    return err(validation(`${REPO_CONFIG_FILE} is not valid JSON`));
  }
};

const readConfig = async (path: string, fs: RepoFs): Lookup<RepoConfigMatch | null> => {
  const kind = await fs.lstat(path);
  if (kind === null) return ok(null);
  if (kind !== 'file') return err(validation(`${path} is not a regular file`));
  const text = await fs.readText(path);
  if (text.length > MAX_CONFIG_LENGTH) return err(validation(`${path} exceeds ${MAX_CONFIG_LENGTH} characters`));
  const json = parseJson(text);
  if (!json.ok) return json;
  const config = repoConfigSchema.safeParse(json.value);
  if (!config.success) return err(validation(`${path} does not match the ${REPO_CONFIG_FILE} schema`, z.treeifyError(config.error)));
  return ok({ path, config: config.data });
};

const firstConfig = async (directories: readonly string[], fs: RepoFs): Lookup<RepoConfigMatch | null> => {
  for (const directory of directories) {
    const found = await readConfig(join(directory, REPO_CONFIG_FILE), fs);
    if (!found.ok || found.value !== null) return found;
  }
  return ok(null);
};

export const findRepoConfig = async (cwd: string, fs: RepoFs): Lookup<RepoConfigMatch | null> => {
  const canonical = await fs.realpath(cwd);
  if (canonical === null) return err(validation(`${cwd} does not exist`));
  const checkout = await gitCheckoutOf(canonical, fs);
  if (!checkout.ok) return checkout;
  if (checkout.value === null) return firstConfig(ancestors(canonical), fs);
  const { main, top } = checkout.value;
  return firstConfig(main === top ? [main] : [main, top], fs);
};
