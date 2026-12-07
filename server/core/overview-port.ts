import type { Overview } from '@taskoid/contract';
import type { EpicProgressBucket } from '@taskoid/domain';

interface OverviewAccess {
  projectIds: readonly string[] | null;
  includeSensitive: boolean;
  withTasks: boolean;
  withComments: boolean;
  withEpics: boolean;
  withWorkLogs: boolean;
  unroutedLimit: number;
}

interface OverviewSnapshot {
  projects: Overview['projects'];
  epics: (Omit<Overview['epics'][number], 'progress'> & { buckets: EpicProgressBucket[] })[];
  blocked: Overview['blocked'];
  needsDecision: Overview['needsDecision'];
  activeWorkLogs: Overview['activeWorkLogs'];
  unroutedWorkLogs: Omit<Overview['unroutedWorkLogs'][number], 'displayState'>[];
}

export interface OverviewRepository {
  read: (tenantId: string, access: OverviewAccess) => Promise<OverviewSnapshot>;
}
