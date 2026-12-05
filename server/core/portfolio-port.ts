import type { Portfolio, PortfolioQuery } from '@taskoid/contract';
import type { Epic, Project, Status } from '@taskoid/domain';

type ProjectRow = Pick<Project, 'id' | 'key' | 'name' | 'color' | 'createdAt' | 'updatedAt' | 'estimateScheme'>;
type EpicRow = Pick<Epic, 'id' | 'ref' | 'name' | 'color' | 'rank' | 'state' | 'createdAt' | 'updatedAt' | 'startOn' | 'targetOn' | 'startedAt' | 'completedAt' | 'cancelledAt'>;
type Tick = Portfolio['unassignedEpics'][number]['ticks'][number];

export interface PortfolioTask {
  projectId: string;
  epicId: string | null;
  root: boolean;
  statusCategory: Status['category'];
  estimate: number | null;
  pointsScheme: boolean;
  createdOn: string;
  updatedAt: string;
  linkSeq: string | null;
  blocked: boolean;
}

interface PortfolioActivity {
  projectId: string;
  epicId: string | null;
  firstOn: string;
  lastActivityAt: string;
}

export interface PortfolioSnapshot {
  timezone: string;
  today: string;
  projects: ProjectRow[];
  epics: EpicRow[];
  tasks: PortfolioTask[];
  activity: PortfolioActivity[];
  ticks: (Omit<Tick, 'workLogId'> & { id: string; projectId: string; epicId: string | null })[];
}

export interface PortfolioRepository {
  read: (tenantId: string, query: PortfolioQuery, options: {
    projectIds: readonly string[] | null;
    at: string;
    withTicks: boolean;
    includeSensitive: boolean;
    withTasks: boolean;
    withEpics: boolean;
  }) => Promise<PortfolioSnapshot>;
}
