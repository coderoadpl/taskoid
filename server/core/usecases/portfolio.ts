import { type Portfolio, type PortfolioQuery } from '@taskoid/contract';
import { encodePublicId, epicProgress, err, forbidden, isClosedEpicState, ok } from '@taskoid/domain';
import { authorize, authorizeTenant } from '../authorize.js';
import type { Ctx } from '../context.js';
import type { PortfolioRepository, PortfolioSnapshot, PortfolioTask } from '../portfolio-port.js';
import type { Clock } from '../ports.js';

const DAY_MS = 86_400_000;
type Epic = PortfolioSnapshot['epics'][number];
type EpicBar = Portfolio['unassignedEpics'][number];
type Span = EpicBar['span'];
type Tick = EpicBar['ticks'][number];

const earlier = (a: string | undefined, b: string): string => a === undefined || a > b ? b : a;
const later = (a: string, b: string): string => Date.parse(a) < Date.parse(b) ? b : a;
const isoDay = (at: number) => new Date(at).toISOString().slice(0, 10);

const groupOf = (task: PortfolioTask) => ({
  root: task.root, statusCategory: task.statusCategory, pointsScheme: task.pointsScheme,
  count: 1, estimate: task.estimate ?? 0, unestimated: task.estimate === null ? 1 : 0,
});

const startOf = (epic: Epic, firstActivity: string | undefined): Pick<Span, 'start' | 'startSource'> => {
  if (epic.startOn !== null) return { start: epic.startOn, startSource: 'startOn' };
  if (epic.startedAt !== null) return { start: epic.startedAt, startSource: 'startedAt' };
  if (firstActivity !== undefined) return { start: firstActivity, startSource: 'firstActivity' };
  return { start: epic.createdAt, startSource: 'createdAt' };
};

const endOf = (epic: Epic, projected: string): Pick<Span, 'end' | 'endSource'> | null => {
  if (epic.targetOn !== null) return { end: epic.targetOn, endSource: 'targetOn' };
  if (epic.completedAt !== null) return { end: epic.completedAt, endSource: 'completedAt' };
  if (epic.cancelledAt !== null) return { end: epic.cancelledAt, endSource: 'cancelledAt' };
  return isClosedEpicState(epic.state) ? null : { end: projected, endSource: 'projected' };
};

const overlaps = (span: Span, query: PortfolioQuery) => span.start <= query.to && span.end >= query.from;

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
  const firstUnplannedActivity = new Map<string, string>();
  const projectActivity = new Map(data.projects.map((p) => [p.id, p.updatedAt]));
  for (const row of data.tasks) {
    if (row.root && row.epicId === null) append(projectTasks, row.projectId, row);
    projectActivity.set(row.projectId, later(projectActivity.get(row.projectId) ?? row.updatedAt, row.updatedAt));
    if (row.epicId === null) continue;
    firstEpicActivity.set(row.epicId, earlier(firstEpicActivity.get(row.epicId), row.createdOn));
    append(epicTasks, row.epicId, row);
  }
  for (const row of data.activity) {
    if (row.epicId === null) firstUnplannedActivity.set(row.projectId, earlier(firstUnplannedActivity.get(row.projectId), row.firstOn));
    else firstEpicActivity.set(row.epicId, earlier(firstEpicActivity.get(row.epicId), row.firstOn));
    projectActivity.set(row.projectId, later(projectActivity.get(row.projectId) ?? row.lastActivityAt, row.lastActivityAt));
  }
  return { epicTasks, projectTasks, firstEpicActivity, firstUnplannedActivity, projectActivity };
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
    const tick = { ...row, at: new Date(row.at).toISOString(), workLogId: encodePublicId('wl', id) ?? '' };
    if (epicId === null) add(byProject, projectId, id, tick);
    else add(byEpic, epicId, id, tick);
  }
  return { byEpic, byProject };
};

const projectTimeline = (data: PortfolioSnapshot, query: PortfolioQuery): Portfolio => {
  const index = indexTasks(data);
  const ticks = indexTicks(data.ticks);
  const activeIds = new Set(data.projects.map((project) => project.id));
  const home = new Map<string, string>();
  const hasHomeEpic = new Set<string>();
  const history = new Map<string, number[]>();
  const cutoff = isoDay(Date.parse(data.today) - 90 * DAY_MS);
  for (const epic of data.epics) {
    const projectId = homeOf(index.epicTasks.get(epic.id)?.filter((task) => task.root && activeIds.has(task.projectId)) ?? []);
    if (projectId === undefined) continue;
    home.set(epic.id, projectId);
    index.projectActivity.set(projectId, later(index.projectActivity.get(projectId) ?? epic.updatedAt, epic.updatedAt));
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
    if (projectId !== undefined) hasHomeEpic.add(projectId);
    const start = startOf(epic, index.firstEpicActivity.get(epic.id));
    const projected = (projectId === undefined ? undefined : projection.get(projectId)) ?? data.today;
    const end = endOf(epic, projected);
    if (end === null) continue;
    const span: Span = { ...start, ...(end.end < start.start ? { end: start.start, endSource: 'clampedToStart' } : end) };
    const epicTicks = [...(ticks.byEpic.get(epic.id)?.values() ?? [])];
    if (!overlaps(span, query) && epicTicks.length === 0) continue;
    const tasks = index.epicTasks.get(epic.id) ?? [];
    const progress = epicProgress(tasks.map(groupOf));
    const touched = [...new Set(tasks.map((task) => task.projectId))].filter((id) => id !== projectId && activeIds.has(id)).sort();
    const bar: EpicBar = {
      id: encodePublicId('epc', epic.id) ?? '', ref: epic.ref, name: epic.name, color: epic.color, state: epic.state,
      span, targetOn: epic.targetOn, blocked: tasks.some((task) => task.root && task.blocked), percent: progress.percent, progress,
      otherProjectIds: touched.map((id) => encodePublicId('prj', id) ?? ''), ticks: epicTicks,
    };
    if (projectId === undefined) unassignedEpics.push(bar);
    else append(assigned, projectId, bar);
  }
  const projects: Portfolio['projects'] = data.projects.map((project) => {
    const roots = index.projectTasks.get(project.id) ?? [];
    const epics = assigned.get(project.id) ?? [];
    const first = roots.reduce((at, row) => earlier(at, row.createdOn), index.firstUnplannedActivity.get(project.id));
    const start = first ?? data.today;
    const progress = epicProgress(roots.map(groupOf));
    const span: Span = {
      start, end: start > data.today ? start : data.today, startSource: first === undefined ? 'today' : 'firstActivity', endSource: 'projected',
    };
    const projectTicks = [...(ticks.byProject.get(project.id)?.values() ?? [])];
    const unplanned = !hasHomeEpic.has(project.id) && (overlaps(span, query) || projectTicks.length > 0) ? {
      span, blocked: roots.some((task) => task.blocked), percent: progress.percent, progress, ticks: projectTicks,
    } : null;
    return {
      id: encodePublicId('prj', project.id) ?? '', key: project.key, name: project.name, color: project.color,
      lastActivityAt: new Date(index.projectActivity.get(project.id) ?? project.updatedAt).toISOString(), epics, unplanned,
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
    withEpics: authorize(ctx, 'epic:read') === null && grants?.includes('epics:read') !== false,
  });
  return ok(projectTimeline(data, query));
};
