import type { EpicBar, EpicGroup, GroupProject, OverviewNode, PlanBar } from './hierarchy.js';

export const WINDOW_PRESETS = ['quarter', 'halfYear', 'year'] as const;
export type WindowPreset = (typeof WINDOW_PRESETS)[number];
export const MAX_WINDOW_DAYS = 3660;

export interface GanttWindow {
  readonly preset: WindowPreset | 'custom';
  readonly from: string;
  readonly to: string;
}

const DAY_MS = 86_400_000;
const MONTHS: Record<WindowPreset, { readonly span: number; readonly step: number }> = {
  quarter: { span: 3, step: 3 },
  halfYear: { span: 6, step: 6 },
  year: { span: 13, step: 12 },
};

const pad = (value: number) => String(value).padStart(2, '0');
const isoOf = (ms: number) => {
  const date = new Date(ms);
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
};
const msOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const addDays = (iso: string, days: number) => isoOf(msOf(iso) + days * DAY_MS);
const daysBetween = (from: string, to: string) => Math.round((msOf(to) - msOf(from)) / DAY_MS);
const monthStart = (iso: string, offset = 0) => {
  const date = new Date(msOf(iso));
  return isoOf(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + offset, 1));
};
const monthEnd = (iso: string) => addDays(monthStart(iso, 1), -1);

const presetWindow = (preset: WindowPreset, from: string): GanttWindow => ({
  preset, from, to: addDays(monthStart(from, MONTHS[preset].span), -1),
});

export const defaultWindow = (today: string, preset: WindowPreset = 'year'): GanttWindow => presetWindow(preset, monthStart(today));

export const customWindow = (from: string, to: string): GanttWindow => {
  const [start, end] = from <= to ? [from, to] : [to, from];
  return { preset: 'custom', from: start, to: daysBetween(start, end) < MAX_WINDOW_DAYS ? end : addDays(start, MAX_WINDOW_DAYS - 1) };
};

export const shiftWindow = (window: GanttWindow, direction: -1 | 1): GanttWindow =>
  window.preset === 'custom'
    ? customWindow(addDays(window.from, direction * (daysBetween(window.from, window.to) + 1)), addDays(window.to, direction * (daysBetween(window.from, window.to) + 1)))
    : presetWindow(window.preset, monthStart(window.from, direction * MONTHS[window.preset].step));

export const overviewWindow = (today: string) => ({ from: addDays(today, -Math.floor(MAX_WINDOW_DAYS / 2) + 10), to: addDays(today, Math.floor(MAX_WINDOW_DAYS / 2) - 10) });

const windowDays = (window: GanttWindow) => daysBetween(window.from, window.to) + 1;

export interface MonthColumn {
  readonly key: string;
  readonly month: number;
  readonly year: number;
  readonly start: string;
  readonly end: string;
  readonly leftPct: number;
  readonly widthPct: number;
}

const pct = (days: number, total: number) => (days / total) * 100;

export const monthColumns = (window: GanttWindow): readonly MonthColumn[] => {
  const total = windowDays(window);
  const columns: MonthColumn[] = [];
  for (let first = monthStart(window.from); first <= window.to; first = monthStart(first, 1)) {
    const start = first < window.from ? window.from : first;
    const last = monthEnd(first);
    const end = last > window.to ? window.to : last;
    columns.push({
      key: first.slice(0, 7), month: Number(first.slice(5, 7)), year: Number(first.slice(0, 4)), start, end,
      leftPct: pct(daysBetween(window.from, start), total), widthPct: pct(daysBetween(start, end) + 1, total),
    });
  }
  return columns;
};

export const todayPct = (window: GanttWindow, today: string): number | null =>
  today < window.from || today > window.to ? null : pct(daysBetween(window.from, today) + 0.5, windowDays(window));

export interface BarGeometry {
  readonly leftPct: number;
  readonly widthPct: number;
  readonly clippedLeft: boolean;
  readonly clippedRight: boolean;
  readonly isProjected: boolean;
  readonly visible: boolean;
}

export const barGeometry = (span: PlanBar['span'], window: GanttWindow): BarGeometry => {
  const total = windowDays(window);
  const start = daysBetween(window.from, span.start);
  const end = daysBetween(window.from, span.end) + 1;
  const left = Math.min(Math.max(start, 0), total);
  const right = Math.min(Math.max(end, 0), total);
  return {
    leftPct: pct(left, total), widthPct: pct(right - left, total),
    clippedLeft: start < 0, clippedRight: end > total, isProjected: span.endSource === 'projected', visible: end > 0 && start < total,
  };
};

type Tick = PlanBar['ticks'][number];
export interface TickMark {
  readonly leftPct: number;
  readonly at: string;
  readonly day: string;
  readonly clippedLeft: boolean;
  readonly workLogId: string;
  readonly agentKind: Tick['agentKind'];
  readonly state: Tick['state'];
  readonly host: string;
  readonly open: Tick['open'];
}

const civilDay = (at: string, timezone: string) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
  } catch {
    return at.slice(0, 10);
  }
};

export const tickMarks = (ticks: readonly Tick[], window: GanttWindow, timezone: string): readonly TickMark[] => {
  const total = windowDays(window);
  return ticks.flatMap(({ at, workLogId, agentKind, state, host, open }) => {
    const day = civilDay(at, timezone);
    if (day > window.to) return [];
    const clippedLeft = day < window.from;
    return [{ leftPct: clippedLeft ? 0 : pct(daysBetween(window.from, day) + 0.5, total), at, day, clippedLeft, workLogId, agentKind, state, host, open }];
  });
};

export const latestSessions = <T extends { readonly workLogId: string; readonly at: string }>(ticks: readonly T[]): readonly T[] => {
  const latest = new Map<string, T>();
  for (const tick of ticks) {
    const known = latest.get(tick.workLogId);
    if (known === undefined || tick.at > known.at) latest.set(tick.workLogId, tick);
  }
  return [...latest.values()].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
};

export interface TickGroup {
  readonly key: string;
  readonly leftPct: number;
  readonly from: string;
  readonly to: string;
  readonly sessions: readonly TickMark[];
}

const TICK_GROUP_PCT = 2.5;
const TICK_EDGE_PCT = 1.5;
const clampTick = (leftPct: number) => Math.min(Math.max(leftPct, TICK_EDGE_PCT), 100 - TICK_EDGE_PCT);

export const tickGroups = (marks: readonly TickMark[], gapPct = TICK_GROUP_PCT): readonly TickGroup[] => {
  const sorted = [...marks].sort((a, b) => a.leftPct - b.leftPct || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const clusters: TickMark[][] = [];
  for (const mark of sorted) {
    const cluster = clusters.at(-1);
    const first = cluster?.[0];
    if (cluster !== undefined && first !== undefined && mark.leftPct - first.leftPct < gapPct) cluster.push(mark);
    else clusters.push([mark]);
  }
  return clusters.flatMap((cluster) => {
    const [first] = cluster;
    const last = cluster.at(-1);
    return first === undefined || last === undefined ? [] : [{
      key: `${first.day}:${first.workLogId}`, leftPct: clampTick(first.leftPct), from: first.day, to: last.day, sessions: latestSessions(cluster),
    }];
  });
};

export type GanttRow =
  | { readonly kind: 'project'; readonly key: string; readonly node: OverviewNode }
  | { readonly kind: 'epic'; readonly key: string; readonly depth: number; readonly epic: EpicBar; readonly geometry: BarGeometry; readonly ticks: readonly TickGroup[] }
  | {
    readonly kind: 'unplanned'; readonly key: string; readonly depth: number; readonly project: GroupProject; readonly bar: PlanBar;
    readonly geometry: BarGeometry; readonly ticks: readonly TickGroup[];
  }
  | { readonly kind: 'group'; readonly key: string; readonly project: GroupProject | null };

export const ganttRows = (roots: readonly OverviewNode[], groups: readonly EpicGroup[], window: GanttWindow, timezone: string): readonly GanttRow[] => {
  const groupsOf = (bar: PlanBar) => tickGroups(tickMarks(bar.ticks, window, timezone));
  const epicRow = (epic: EpicBar, depth: number): GanttRow => ({
    kind: 'epic', key: `epic:${epic.id}`, depth, epic, geometry: barGeometry(epic.span, window), ticks: groupsOf(epic),
  });
  const unplannedRow = (project: GroupProject, bar: PlanBar | null, depth: number): readonly GanttRow[] => (bar === null || (bar.progress.total === 0 && bar.ticks.length === 0) ? [] : [{
    kind: 'unplanned', key: `unplanned:${project.id}`, depth, project, bar, geometry: barGeometry(bar.span, window), ticks: groupsOf(bar),
  }]);
  const walk = (node: OverviewNode): readonly GanttRow[] => [
    { kind: 'project', key: `project:${node.id}`, node },
    ...node.epics.map((epic) => epicRow(epic, node.depth + 1)),
    ...unplannedRow(node, node.unplanned, node.depth + 1),
    ...node.children.flatMap(walk),
  ];
  return [
    ...roots.flatMap(walk),
    ...groups.flatMap((group): readonly GanttRow[] => [
      { kind: 'group', key: group.key, project: group.project },
      ...group.epics.map((epic) => epicRow(epic, 1)),
      ...(group.project === null ? [] : unplannedRow(group.project, group.unplanned, 1)),
    ]),
  ];
};

export const quarterlyMilestones = (rows: readonly GanttRow[], range: GanttWindow) => {
  const quarters = Array.from({ length: 4 }, () => new Array<{ epic: EpicBar; date: string }>());
  for (const row of rows) {
    if (row.kind !== 'epic') continue;
    const date = row.epic.targetOn ?? row.epic.span.end;
    if (date < range.from || date > range.to) continue;
    const index = Math.floor((Number(date.slice(5, 7)) - 1) / 3);
    quarters[index]?.push({ epic: row.epic, date });
  }
  return quarters.map((items) => items.sort((a, b) => a.date.localeCompare(b.date)));
};
