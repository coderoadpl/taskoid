import { generateKeyBetween, isLegalCategoryMove, statusCategorySchema, type Status } from '@taskoid/domain';

export type Category = Status['category'];

export const CATEGORIES = statusCategorySchema.options;
export const RECENT_DAYS = 7;
const DAY_MS = 86_400_000;

export interface BoardTask {
  readonly id: string;
  readonly projectId: string;
  readonly statusId: string;
  readonly statusCategory: Category;
  readonly rank: string;
  readonly version: number;
  readonly parentId?: string | null | undefined;
  readonly completedAt: string | null;
  readonly cancelledAt: string | null;
}

export interface BoardStatus {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly category: Category;
  readonly color: string;
  readonly rank: string;
  readonly isDefault: boolean;
  readonly wipLimit?: number | null | undefined;
  readonly archivedAt: string | null;
}

export interface BoardColumn<T extends BoardTask> {
  readonly key: string;
  readonly statusId: string | null;
  readonly category: Category;
  readonly name: string | null;
  readonly color: string;
  readonly wipLimit: number | null;
  readonly cards: readonly T[];
  readonly full: number;
  readonly visible: number;
  readonly overBy: number;
  readonly terminal: boolean;
}

export interface Position {
  readonly after?: string;
  readonly before?: string;
}

export interface Placement {
  readonly position: Position;
  readonly rank: string;
}

export const isTerminal = (category: Category) => category === 'completed' || category === 'cancelled';

const byRank = (a: { rank: string; id: string }, b: { rank: string; id: string }) =>
  a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export const isRecent = (task: BoardTask, now: number, recentDays = RECENT_DAYS) => {
  if (!isTerminal(task.statusCategory)) return true;
  const closedAt = task.completedAt ?? task.cancelledAt;
  return closedAt !== null && Date.parse(closedAt) >= now - recentDays * DAY_MS;
};

export const wipOf = (full: number, limit: number | null) => ({
  exceeded: limit !== null && full > limit,
  overBy: limit === null ? 0 : Math.max(0, full - limit),
});

interface ColumnsInput<T extends BoardTask> {
  readonly statuses: readonly BoardStatus[] | null;
  readonly tasks: readonly T[];
  readonly matches: (task: T) => boolean;
  readonly now: number;
  readonly recentDays?: number;
}

const column = <T extends BoardTask>(key: string, statusId: string | null, category: Category, name: string | null, color: string, wipLimit: number | null, members: readonly T[], matches: (task: T) => boolean): BoardColumn<T> => {
  const sorted = [...members].sort(byRank);
  const cards = sorted.filter(matches);
  return { key, statusId, category, name, color, wipLimit, cards, full: sorted.length, visible: cards.length, terminal: isTerminal(category), ...wipOf(sorted.length, wipLimit) };
};

export const boardColumns = <T extends BoardTask>({ statuses, tasks, matches, now, recentDays = RECENT_DAYS }: ColumnsInput<T>): BoardColumn<T>[] => {
  const shown = tasks.filter((task) => (task.parentId ?? null) === null && isRecent(task, now, recentDays));
  if (statuses === null) {
    return CATEGORIES.map((category) => column(category, null, category, null, 'gray', null, shown.filter((task) => task.statusCategory === category), matches));
  }
  return [...statuses]
    .filter((status) => status.archivedAt === null || shown.some((task) => task.statusId === status.id))
    .sort(byRank)
    .map((status) => column(status.id, status.id, status.category, status.name, status.color, status.wipLimit ?? null, shown.filter((task) => task.statusId === status.id), matches));
};

export const targetStatusId = (target: Pick<BoardColumn<BoardTask>, 'statusId' | 'category'>, task: BoardTask, statuses: readonly BoardStatus[] | undefined): string | null => {
  if (target.statusId !== null) return target.statusId;
  if (task.statusCategory === target.category) return task.statusId;
  const candidates = (statuses ?? []).filter((status) => status.projectId === task.projectId && status.archivedAt === null && status.category === target.category);
  return candidates.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || byRank(a, b))[0]?.id ?? null;
};

export const canDropOn = (target: Pick<BoardColumn<BoardTask>, 'statusId' | 'category'>, task: BoardTask, statuses: readonly BoardStatus[] | undefined) =>
  targetStatusId(target, task, statuses) !== null && isLegalCategoryMove(task.statusCategory, target.category);

const between = (lower: string | null, upper: string | null, fallback: string) => {
  try {
    return generateKeyBetween(lower, upper);
  } catch {
    return fallback;
  }
};

export const placementAt = (cards: readonly BoardTask[], slot: number, moving: BoardTask): Placement => {
  const others = cards.filter((card) => card.id !== moving.id);
  const clamped = Math.max(0, Math.min(slot, others.length));
  const lower = others.slice(0, clamped).filter((card) => card.projectId === moving.projectId).at(-1);
  const upper = others.slice(clamped).find((card) => card.projectId === moving.projectId);
  const position: Position = { ...(lower === undefined ? {} : { after: lower.id }), ...(upper === undefined ? {} : { before: upper.id }) };
  const rank = lower === undefined && upper === undefined ? moving.rank : between(lower?.rank ?? null, upper?.rank ?? null, moving.rank);
  return { position, rank };
};

export const slotOf = (cards: readonly BoardTask[], taskId: string) => {
  const index = cards.findIndex((card) => card.id === taskId);
  return index === -1 ? cards.length : index;
};

export interface KeyboardTarget {
  readonly key: string;
  readonly slot: number;
}

export const keyboardStep = (
  columns: readonly { readonly key: string; readonly size: number; readonly legal: boolean }[],
  current: KeyboardTarget,
  direction: 'up' | 'down' | 'left' | 'right',
): KeyboardTarget => {
  const index = columns.findIndex((column) => column.key === current.key);
  const here = columns[index];
  if (here === undefined) return current;
  if (direction === 'up') return { key: current.key, slot: Math.max(0, current.slot - 1) };
  if (direction === 'down') return { key: current.key, slot: Math.min(here.size, current.slot + 1) };
  const step = direction === 'left' ? -1 : 1;
  for (let next = index + step; next >= 0 && next < columns.length; next += step) {
    const column = columns[next];
    if (column?.legal === true) return { key: column.key, slot: Math.min(current.slot, column.size) };
  }
  return current;
};
