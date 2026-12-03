import { type Portfolio, type PortfolioQuery } from '@taskoid/contract';
import { encodePublicId, epicProgress, err, forbidden, isClosedEpicState, ok } from '@taskoid/domain';
import { authorize, authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { PortfolioRepository, PortfolioSnapshot, PortfolioTask } from '../portfolio-port.js';
import type { Clock } from '../ports.js';

const DAY_MS = 86_400_000;
type Epic = PortfolioSnapshot['epics'][number];
type Project = PortfolioSnapshot['projects'][number];
type EpicBar = Portfolio['unassignedEpics'][number];
type Tick = EpicBar['ticks'][number];

const earlier = (a: string | undefined, b: string): string => a === undefined || a > b ? b : a;
const later = (a: string, b: string): string => Date.parse(a) < Date.parse(b) ? b : a;
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);

const groupOf = (task: PortfolioTask, byId: ReadonlyMap<string, Project>) => ({
  root: task.root, statusCategory: task.statusCategory, pointsScheme: byId.get(task.projectId)?.estimateScheme === 'points',
  count: 1, estimate: task.estimate ?? 0, unestimated: task.estimate === null ? 1 : 0,
});

const startOf = (epic: Epic, firstActivity: string | undefined) => epic.startOn !== null
  ? { start: epic.startOn, startSource: 'startOn' as const }
  : epic.startedAt !== null ? { start: epic.startedAt, startSource: 'startedAt' as const }
    : { start: firstActivity ?? epic.createdAt, startSource: 'firstActivity' as const };

const median = (days: number[]): number => {
  const sorted = days.toSorted((a, b) => a - b);
  return Math.round(((sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) + (sorted[Math.floor(sorted.length / 2)] ?? 0)) / 2);
};

const append = <K, T>(map: Map<K, T[]>, key: K, value: T) => {
  const found = map.get(key);
  if (found) found.push(value);
  else map.set(key, [value]);
};

const homeOf = (roots: readonly PortfolioTask[]) => {
  const projects = new Map<string, { count: number; oldest: bigint | null }>();
  for (const task of roots) {
    const group = projects.get(task.projectId) ?? { count: 0, oldest: null };
    const link = task.linkSeq === null ? null : BigInt(task.linkSeq);
    if (link !== null && (group.oldest === null || link < group.oldest)) group.oldest = link;
    group.count++;
    projects.set(task.projectId, group);
  }
  return [...projects].sort(([idA, a], [idB, b]) => b.count - a.count
    || (a.oldest === b.oldest ? idA.localeCompare(idB) : b.oldest === null || (a.oldest !== null && a.oldest < b.oldest) ? -1 : 1))[0]?.[0];
};

const indexTasks = (data: PortfolioSnapshot) => {
  const epicTasks = new Map<string, PortfolioTask[]>();
  const projectTasks = new Map<string, PortfolioTask[]>();
  const firstEpicActivity = new Map<string, string>();
  const projectActivity = new Map(data.projects.map((p) => [p.id, p.updatedAt]));
  for (const row of data.tasks) {
    if (row.root) append(projectTasks, row.projectId, row);
    projectActivity.set(row.projectId, later(projectActivity.get(row.projectId) ?? row.updatedAt, row.updatedAt));
    if (row.epicId === null) continue;
    firstEpicActivity.set(row.epicId, earlier(firstEpicActivity.get(row.epicId), row.createdOn));
    append(epicTasks, row.epicId, row);
  }
  for (const row of data.activity) {
    if (row.epicId !== null) firstEpicActivity.set(row.epicId, earlier(firstEpicActivity.get(row.epicId), row.firstOn));
    projectActivity.set(row.projectId, later(projectActivity.get(row.projectId) ?? row.lastActivityAt, row.lastActivityAt));
  }
  return { epicTasks, projectTasks, firstEpicActivity, projectActivity };
};

const indexTicks = (rows: PortfolioSnapshot['ticks']) => {
  const byEpic = new Map<string, Map<string, Tick>>();
  const byProject = new Map<string, Map<string, Tick>>();
  const add = (index: typeof byEpic, key: string, id: string, tick: Tick) => {
    const unique = index.get(key) ?? new Map<string, Tick>();
    unique.set(id, tick);
    index.set(key, unique);
  };
  for (const { id, epicId, projectId, ...row } of rows) {
    const tick = { ...row, workLogId: encodePublicId('wl', id) ?? '' };
    add(byProject, projectId, id, tick);
    if (epicId !== null) add(byEpic, epicId, id, tick);
  }
  return { byEpic, byProject };
};

const projectTimeline = (data: PortfolioSnapshot, query: PortfolioQuery): Portfolio => {
  const index = indexTasks(data);
  const ticks = indexTicks(data.ticks);
  const projectById = new Map(data.projects.map((project) => [project.id, project]));
  const home = new Map<string, string>();
  const history = new Map<string, number[]>();
  const cutoff = isoDay(Date.parse(data.today) - 90 * DAY_MS);
  for (const epic of data.epics) {
    const projectId = homeOf(index.epicTasks.get(epic.id)?.filter((task) => task.root) ?? []);
    if (projectId === undefined) continue;
    home.set(epic.id, projectId);
    const closedOn = epic.completedAt ?? epic.cancelledAt;
    if (closedOn !== null) {
      const { start } = startOf(epic, index.firstEpicActivity.get(epic.id));
      append(history, projectId, Math.max(0, (Date.parse(closedOn) - Date.parse(start)) / DAY_MS));
    }
  }
  const projection = new Map([...history].map(([project, days]) => [project, isoDay(Date.parse(data.today) + median(days) * DAY_MS)]));
  const assigned = new Map<string, EpicBar[]>();
  const unassignedEpics: EpicBar[] = [];
  for (const epic of data.epics) {
    if (isClosedEpicState(epic.state) && (query.includeClosed !== 'true' || (epic.completedAt ?? epic.cancelledAt ?? '') < cutoff)) continue;
    const projectId = home.get(epic.id);
    const start = startOf(epic, index.firstEpicActivity.get(epic.id));
    const projected = (projectId === undefined ? undefined : projection.get(projectId)) ?? data.today;
    const end = epic.targetOn ?? epic.completedAt ?? (projected < start.start ? start.start : projected);
    const endSource = epic.targetOn !== null ? 'targetOn' : epic.completedAt !== null ? 'completedAt' : 'projected';
    if ((start.start > query.to && end > query.to) || (start.start < query.from && end < query.from)) continue;
    const tasks = index.epicTasks.get(epic.id) ?? [];
    const progress = epicProgress(tasks.map((task) => groupOf(task, projectById)));
    const touched = [...new Set(tasks.map((task) => task.projectId))].filter((id) => id !== projectId).sort();
    const bar: EpicBar = {
      id: encodePublicId('epc', epic.id) ?? '', ref: epic.ref, name: epic.name, color: epic.color, state: epic.state,
      span: { ...start, end, endSource }, blocked: tasks.some((task) => task.root && task.blocked), percent: progress.percent, progress,
      otherProjectIds: touched.map((id) => encodePublicId('prj', id) ?? ''), ticks: [...(ticks.byEpic.get(epic.id)?.values() ?? [])],
    };
    if (projectId === undefined) unassignedEpics.push(bar);
    else append(assigned, projectId, bar);
  }
  const projects: Portfolio['projects'] = data.projects.map((project) => {
    const roots = index.projectTasks.get(project.id) ?? [];
    const epics = assigned.get(project.id) ?? [];
    const first = roots.reduce<string | undefined>((at, row) => earlier(at, row.createdOn), undefined) ?? data.today;
    const progress = epicProgress(roots.map((task) => groupOf(task, projectById)));
    const unplanned = epics.length > 0 ? null : {
      span: { start: first, end: first > data.today ? first : data.today, startSource: 'firstActivity' as const, endSource: 'projected' as const },
      blocked: roots.some((task) => task.blocked), percent: progress.percent, progress, ticks: [...(ticks.byProject.get(project.id)?.values() ?? [])],
    };
    return {
      id: encodePublicId('prj', project.id) ?? '', key: project.key, name: project.name, color: project.color,
      lastActivityAt: index.projectActivity.get(project.id) ?? project.updatedAt, epics, unplanned,
    };
  });
  projects.sort((a, b) => Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt) || a.key.localeCompare(b.key));
  return { today: data.today, timezone: data.timezone, projects, unassignedEpics };
};

export const readPortfolio = async (ctx: Ctx, query: PortfolioQuery, deps: { portfolio: PortfolioRepository; clock: Clock }) => {
  const scope = authorizeTenant(ctx, 'project:read');
  if (!scope.ok) return scope;
  const grants = ctx.identity.scopes;
  if (grants?.includes('projects:read') === false) return err(forbidden('The token cannot read projects'));
  const access = ctx.identity.projectAccess;
  const data = await deps.portfolio.read(scope.value, query, {
    projectIds: access?.mode === 'listed' ? access.projectIds : null,
    at: deps.clock.nowIso(), withTicks: grants?.includes('worklogs:read') !== false,
    includeSensitive: grants?.includes('sensitive:read') !== false,
    withTasks: authorize(ctx, 'task:read') === null && grants?.includes('tasks:read') !== false,
    withEpics: authorize(ctx, 'epic:read') === null,
  });
  return ok(projectTimeline(data, query));
};
