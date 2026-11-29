export type EpicStateName = 'planned' | 'active' | 'completed' | 'cancelled';
export type TargetTone = 'overdue' | 'soon' | 'normal';

const DAY_MS = 86_400_000;
const SOON_DAYS = 7;

const EPIC_GROUPS = ['active', 'planned', 'completed', 'cancelled'] as const satisfies readonly EpicStateName[];

export const isOpenEpic = (state: EpicStateName) => state === 'planned' || state === 'active';

export const targetTone = (targetOn: string, state: EpicStateName, today: string): TargetTone => {
  if (!isOpenEpic(state)) return 'normal';
  const days = (Date.parse(`${targetOn}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS;
  if (days < 0) return 'overdue';
  return days <= SOON_DAYS ? 'soon' : 'normal';
};

export const groupEpics = <T extends { state: EpicStateName }>(epics: readonly T[]) =>
  EPIC_GROUPS.map((state) => ({ state, epics: epics.filter((epic) => epic.state === state) }))
    .filter((group) => group.epics.length > 0);

export const openEpicCount = (epics: readonly { state: EpicStateName }[]) =>
  epics.filter((epic) => isOpenEpic(epic.state)).length;
