import { createContext, useContext } from 'react';

interface ProjectCapabilities {
  readonly canEdit: boolean;
  readonly canAddSubproject: boolean;
}

export interface ProjectDialogValue {
  create(parentId?: string | null): void;
  edit(projectId: string): void;
  capabilities(projectId: string): ProjectCapabilities;
}

export const ProjectDialogContext = createContext<ProjectDialogValue | null>(null);

export const useProjectDialog = () => useContext(ProjectDialogContext);
