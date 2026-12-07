import type { Identity } from '@taskoid/domain';

export interface WorkLogVisibility {
  projectIds: readonly string[] | null;
  includeSensitive: boolean;
  withUnrouted: boolean;
}

export const workLogVisibility = ({ projectAccess, scopes }: Identity): WorkLogVisibility => {
  const projectIds = projectAccess?.mode === 'listed' ? projectAccess.projectIds : null;
  const includeSensitive = scopes?.includes('sensitive:read') !== false;
  return { projectIds, includeSensitive, withUnrouted: projectIds === null && includeSensitive };
};
