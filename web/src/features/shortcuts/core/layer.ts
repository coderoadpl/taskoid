import type { ShortcutScope } from '@taskoid/domain';

export type RowScope = Extract<ShortcutScope, 'list' | 'board'>;
export type PickerField = 'status' | 'priority' | 'due' | 'labels' | 'assignee' | 'move' | 'epic';
export const PALETTE_MODES = ['everything', 'tasks', 'commands'] as const;
export type PaletteMode = (typeof PALETTE_MODES)[number];
