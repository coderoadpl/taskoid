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

const isPillar = (project: ProjectRow) => !project.isInbox && project.archivedAt === null;

export const buildHierarchy = ({ projects, overview, portfolio }: HierarchySources): readonly OverviewNode[] => {
  const live = projects.filter(isPillar);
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
    projects: projects.filter(isPillar).length,
    openTasks: overview.projects.reduce((sum, row) => sum + row.openCount, 0),
    startedTasks: overview.projects.reduce((sum, row) => sum + row.startedCount, 0),
    openEpics: openEpics.length,
    epicAveragePercent: averagePercent(openEpics.map(({ progress }) => progress)),
    blocked: overview.blocked.length,
    needsDecision: overview.needsDecision.length,
    activeAgents: overview.activeWorkLogs.length,
  };
};

export interface GroupProject {
  readonly id: string;
  readonly name: string;
  readonly color: string;
}

export interface EpicGroup {
  readonly key: string;
  readonly project: GroupProject | null;
  readonly epics: readonly EpicBar[];
  readonly unplanned: PlanBar | null;
}

export const outsideGroups = ({ projects, portfolio }: Omit<HierarchySources, 'overview'>): readonly EpicGroup[] => {
  if (portfolio === undefined) return [];
  const pillarIds = new Set(projects.filter(isPillar).map(({ id }) => id));
  const detached = portfolio.projects
    .filter((plan) => !pillarIds.has(plan.id) && (plan.epics.length > 0 || plan.unplanned !== null))
    .map(({ id, name, color, epics, unplanned }) => ({ key: `group:${id}`, project: { id, name, color }, epics, unplanned }));
  return portfolio.unassignedEpics.length === 0 ? detached : [...detached, { key: 'group:none', project: null, epics: portfolio.unassignedEpics, unplanned: null }];
};

export type EpicSummary = Overview['epics'][number];

export const epicsOutsidePortfolio = (overview: Overview, portfolio: Portfolio | undefined): readonly EpicSummary[] => {
  const drawn = new Set([...(portfolio?.projects ?? []).flatMap(({ epics }) => epics), ...(portfolio?.unassignedEpics ?? [])].map(({ id }) => id));
  return overview.epics.filter(({ id }) => !drawn.has(id));
};

type AttentionReason = Overview['needsDecision'][number]['reasons'][number];

export interface AttentionRow {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly reasons: readonly AttentionReason[];
  readonly blocked: boolean;
}

export const attentionRows = (overview: Overview): readonly AttentionRow[] => {
  const rows = new Map<string, AttentionRow>();
  for (const { id, ref, title, reasons } of overview.needsDecision) {
    const known = rows.get(id);
    rows.set(id, { id, ref, title, reasons: [...new Set([...(known?.reasons ?? []), ...reasons])], blocked: known?.blocked ?? false });
  }
  for (const { id, ref, title } of overview.blocked) {
    rows.set(id, { ...(rows.get(id) ?? { id, ref, title, reasons: [] }), blocked: true });
  }
  return [...rows.values()];
};
