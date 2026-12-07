import { z } from 'zod';
import { err, ok, validation, type AppError, type Result } from '@taskoid/domain';

export const REPO_CONFIG_FILE = '.taskoid.json';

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
export type ReadTextFile = (path: string) => Promise<string | null>;

const ancestors = (cwd: string): string[] => {
  const parts = cwd.split('/').filter((part) => part !== '');
  const directories: string[] = [];
  for (let depth = parts.length; depth >= 0; depth -= 1) directories.push(`/${parts.slice(0, depth).join('/')}`);
  return directories;
};

const parseJson = (text: string): Result<unknown, AppError> => {
  try {
    return ok(JSON.parse(text));
  } catch {
    return err(validation(`${REPO_CONFIG_FILE} is not valid JSON`));
  }
};

export const findRepoConfig = async (cwd: string, read: ReadTextFile): Promise<Result<RepoConfigMatch | null, AppError>> => {
  for (const directory of ancestors(cwd)) {
    const path = directory === '/' ? `/${REPO_CONFIG_FILE}` : `${directory}/${REPO_CONFIG_FILE}`;
    const text = await read(path);
    if (text === null) continue;
    const json = parseJson(text);
    if (!json.ok) return json;
    const config = repoConfigSchema.safeParse(json.value);
    if (!config.success) return err(validation(`${path} does not match the ${REPO_CONFIG_FILE} schema`, z.treeifyError(config.error)));
    return ok({ path, config: config.data });
  }
  return ok(null);
};
