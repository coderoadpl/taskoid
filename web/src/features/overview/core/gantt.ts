import type { EpicBar, OverviewNode, PlanBar } from './hierarchy.js';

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
  readonly day: string;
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
    return day < window.from || day > window.to ? [] : [{ leftPct: pct(daysBetween(window.from, day) + 0.5, total), day, workLogId, agentKind, state, host, open }];
  });
};

export type GanttRow =
  | { readonly kind: 'project'; readonly key: string; readonly node: OverviewNode }
  | { readonly kind: 'epic'; readonly key: string; readonly depth: number; readonly epic: EpicBar; readonly geometry: BarGeometry; readonly ticks: readonly TickMark[] }
  | { readonly kind: 'unplanned'; readonly key: string; readonly depth: number; readonly node: OverviewNode; readonly bar: PlanBar; readonly geometry: BarGeometry; readonly ticks: readonly TickMark[] }
  | { readonly kind: 'unassigned'; readonly key: string };

export const ganttRows = (roots: readonly OverviewNode[], unassigned: readonly EpicBar[], window: GanttWindow, timezone: string): readonly GanttRow[] => {
  const epicRow = (epic: EpicBar, depth: number): GanttRow => ({
    kind: 'epic', key: `epic:${epic.id}`, depth, epic, geometry: barGeometry(epic.span, window), ticks: tickMarks(epic.ticks, window, timezone),
  });
  const walk = (node: OverviewNode): readonly GanttRow[] => [
    { kind: 'project', key: `project:${node.id}`, node },
    ...node.epics.map((epic) => epicRow(epic, node.depth + 1)),
    ...(node.unplanned === null ? [] : [{
      kind: 'unplanned' as const, key: `unplanned:${node.id}`, depth: node.depth + 1, node, bar: node.unplanned,
      geometry: barGeometry(node.unplanned.span, window), ticks: tickMarks(node.unplanned.ticks, window, timezone),
    }]),
    ...node.children.flatMap(walk),
  ];
  return [
    ...roots.flatMap(walk),
    ...(unassigned.length === 0 ? [] : [{ kind: 'unassigned' as const, key: 'unassigned' }, ...unassigned.map((epic) => epicRow(epic, 1))]),
  ];
};
