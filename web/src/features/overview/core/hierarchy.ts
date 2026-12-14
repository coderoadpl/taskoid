import type { Overview, Portfolio } from '@taskoid/contract';

export type EpicBar = Portfolio['unassignedEpics'][number];
export type PlanBar = NonNullable<Portfolio['projects'][number]['unplanned']>;

export interface ProjectRow {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly color: string;
  readonly parentId: string | null;
  readonly isInbox: boolean;
  readonly archivedAt: string | null;
}

export interface OverviewNode {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly color: string;
  readonly depth: number;
  readonly openCount: number;
  readonly startedCount: number;
  readonly nextDueOn: string | null;
  readonly lastActivityAt: string | null;
  readonly epics: readonly EpicBar[];
  readonly unplanned: PlanBar | null;
  readonly children: readonly OverviewNode[];
  readonly totalOpenCount: number;
  readonly totalStartedCount: number;
  readonly subtreeNextDueOn: string | null;
  readonly subtreeLastActivityAt: string | null;
  readonly subtreeEpicCount: number;
  readonly subtreeAveragePercent: number | null;
}

export interface HierarchySources {
  readonly projects: readonly ProjectRow[];
  readonly overview?: Overview | undefined;
  readonly portfolio?: Portfolio | undefined;
}

const earliest = (a: string | null, b: string | null) => (a === null ? b : b === null || a <= b ? a : b);
const latest = (a: string | null, b: string | null) => (a === null ? b : b === null || a >= b ? a : b);

const averagePercent = (epics: readonly { readonly percent: number | null }[]): number | null => {
  const known = epics.flatMap(({ percent }) => (percent === null ? [] : [percent]));
  return known.length === 0 ? null : Math.round(known.reduce((sum, percent) => sum + percent, 0) / known.length);
};

const subtreeEpics = (node: OverviewNode): readonly EpicBar[] => [...node.epics, ...node.children.flatMap(subtreeEpics)];

export const buildHierarchy = ({ projects, overview, portfolio }: HierarchySources): readonly OverviewNode[] => {
  const live = projects.filter((project) => !project.isInbox && project.archivedAt === null);
  const liveIds = new Set(live.map(({ id }) => id));
  const byParent = new Map<string | null, ProjectRow[]>();
  for (const project of live) {
    const parent = project.parentId !== null && liveIds.has(project.parentId) ? project.parentId : null;
    byParent.set(parent, [...(byParent.get(parent) ?? []), project]);
  }
  const metrics = new Map((overview?.projects ?? []).map((row) => [row.id, row]));
  const plans = new Map((portfolio?.projects ?? []).map((row) => [row.id, row]));
  const build = (project: ProjectRow, depth: number): OverviewNode => {
    const children = (byParent.get(project.id) ?? []).map((child) => build(child, depth + 1));
    const own = metrics.get(project.id);
    const plan = plans.get(project.id);
    const base = {
      id: project.id, key: project.key, name: project.name, color: project.color, depth,
      openCount: own?.openCount ?? 0, startedCount: own?.startedCount ?? 0, nextDueOn: own?.nextDueOn ?? null,
      lastActivityAt: latest(own?.lastActivityAt ?? null, plan?.lastActivityAt ?? null),
      epics: plan?.epics ?? [], unplanned: plan?.unplanned ?? null, children,
    };
    const epics = [...base.epics, ...children.flatMap(subtreeEpics)];
    return {
      ...base,
      totalOpenCount: children.reduce((sum, child) => sum + child.totalOpenCount, base.openCount),
      totalStartedCount: children.reduce((sum, child) => sum + child.totalStartedCount, base.startedCount),
      subtreeNextDueOn: children.reduce((at, child) => earliest(at, child.subtreeNextDueOn), base.nextDueOn),
      subtreeLastActivityAt: children.reduce((at, child) => latest(at, child.subtreeLastActivityAt), base.lastActivityAt),
      subtreeEpicCount: epics.length,
      subtreeAveragePercent: averagePercent(epics),
    };
  };
  return (byParent.get(null) ?? []).map((root) => build(root, 1));
};

export interface OverviewKpis {
  readonly projects: number;
  readonly openTasks: number;
  readonly startedTasks: number;
  readonly openEpics: number;
  readonly epicAveragePercent: number | null;
  readonly blocked: number;
  readonly needsDecision: number;
  readonly activeAgents: number;
}

export const overviewKpis = (projects: readonly ProjectRow[], overview: Overview): OverviewKpis => {
  const openEpics = overview.epics.filter(({ state }) => state === 'active' || state === 'planned');
  return {
    projects: projects.filter((project) => !project.isInbox && project.archivedAt === null).length,
    openTasks: overview.projects.reduce((sum, row) => sum + row.openCount, 0),
    startedTasks: overview.projects.reduce((sum, row) => sum + row.startedCount, 0),
    openEpics: openEpics.length,
    epicAveragePercent: averagePercent(openEpics.map(({ progress }) => progress)),
    blocked: overview.blocked.length,
    needsDecision: overview.needsDecision.length,
    activeAgents: overview.activeWorkLogs.length,
  };
};
