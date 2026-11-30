export type InspectorMode = 'docked' | 'overlay' | 'fullscreen';

export const DOCKED_MIN_WIDTH = 1440;
export const OVERLAY_MIN_WIDTH = 900;

export const inspectorMode = (width: number): InspectorMode =>
  width >= DOCKED_MIN_WIDTH ? 'docked' : width >= OVERLAY_MIN_WIDTH ? 'overlay' : 'fullscreen';

export const neighbours = (refs: readonly string[], current: string): { readonly previous: string | null; readonly next: string | null } => {
  const index = refs.indexOf(current);
  if (index === -1) return { previous: null, next: null };
  return { previous: refs[index - 1] ?? null, next: refs[index + 1] ?? null };
};

export const TASK_REF_PATTERN = /^[A-Z]{2,6}-[1-9][0-9]*$/;
