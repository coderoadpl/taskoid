export interface ProjectBranch {
  id: string;
  name: string;
  color: string;
  parentId: string | null;
  openTaskCount?: number | undefined;
}

export const projectTree = (projects: readonly ProjectBranch[]) => {
  const ids = new Set(projects.map(({ id }) => id));
  const byParent = new Map<string | null, ProjectBranch[]>();
  for (const project of projects) {
    const parent = ids.has(project.parentId ?? '') ? project.parentId : null;
    const group = byParent.get(parent);
    if (group === undefined) byParent.set(parent, [project]);
    else group.push(project);
  }
  return byParent;
};
