const MAX_PROJECT_DEPTH = 3;

export interface ProjectNode {
  readonly id: string;
  readonly name: string;
  readonly parentId: string | null;
  readonly isInbox: boolean;
}

export interface ParentOption {
  readonly id: string;
  readonly name: string;
  readonly depth: number;
}

const childrenOf = (projects: readonly ProjectNode[]) => {
  const ids = new Set(projects.map(({ id }) => id));
  const byParent = new Map<string | null, ProjectNode[]>();
  for (const project of projects) {
    const parent = project.parentId !== null && ids.has(project.parentId) ? project.parentId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), project]);
  }
  return byParent;
};

export const depthOf = (projects: readonly ProjectNode[], id: string) => {
  const byId = new Map(projects.map((project) => [project.id, project]));
  const seen = new Set<string>();
  let depth = 0;
  for (let current = byId.get(id); current !== undefined && !seen.has(current.id); current = current.parentId === null ? undefined : byId.get(current.parentId)) {
    seen.add(current.id);
    depth += 1;
  }
  return depth;
};

export const descendantsOf = (projects: readonly ProjectNode[], id: string) => {
  const byParent = childrenOf(projects);
  const found = new Set<string>();
  const pending = [id];
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const child of byParent.get(current) ?? []) {
      if (found.has(child.id) || child.id === id) continue;
      found.add(child.id);
      pending.push(child.id);
    }
  }
  return found;
};

export const subtreeHeight = (projects: readonly ProjectNode[], id: string) => {
  const below = descendantsOf(projects, id);
  const base = depthOf(projects, id);
  return 1 + Math.max(0, ...[...below].map((descendant) => depthOf(projects, descendant) - base));
};

const ordered = (projects: readonly ProjectNode[]): ParentOption[] => {
  const byParent = childrenOf(projects);
  const walk = (parentId: string | null, depth: number): ParentOption[] =>
    (byParent.get(parentId) ?? []).flatMap((project) => [{ id: project.id, name: project.name, depth }, ...walk(project.id, depth + 1)]);
  return walk(null, 1);
};

const placeable = (projects: readonly ProjectNode[]) => projects.filter((project) => !project.isInbox);

export const createParentOptions = (projects: readonly ProjectNode[]): ParentOption[] =>
  ordered(placeable(projects)).filter((option) => option.depth < MAX_PROJECT_DEPTH);

export const editParentOptions = (projects: readonly ProjectNode[], id: string): ParentOption[] => {
  const excluded = descendantsOf(projects, id).add(id);
  const height = subtreeHeight(projects, id);
  return ordered(placeable(projects)).filter((option) => !excluded.has(option.id) && option.depth + height <= MAX_PROJECT_DEPTH);
};

export const canHaveSubproject = (projects: readonly ProjectNode[], id: string) => {
  const project = projects.find((candidate) => candidate.id === id);
  return project !== undefined && !project.isInbox && depthOf(projects, id) < MAX_PROJECT_DEPTH;
};
