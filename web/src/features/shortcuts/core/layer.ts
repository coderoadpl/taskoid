import type { ShortcutScope } from '@taskoid/domain';

export type RowScope = Extract<ShortcutScope, 'list' | 'board'>;
export type PickerField = 'status' | 'priority' | 'due' | 'labels' | 'assignee' | 'move' | 'epic';
export type PaletteMode = 'everything' | 'tasks';
