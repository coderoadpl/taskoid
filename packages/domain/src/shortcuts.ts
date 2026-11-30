export const SHORTCUT_SCOPES = ['global', 'list', 'board', 'inspector'] as const;
export type ShortcutScope = (typeof SHORTCUT_SCOPES)[number];

export const SHORTCUT_IDS = [
  'palette',
  'quickAdd',
  'search',
  'goOverview',
  'goInbox',
  'goToday',
  'goUpcoming',
  'goBoard',
  'next',
  'previous',
  'select',
  'open',
  'complete',
  'status',
  'priority',
  'due',
  'labels',
  'assignee',
  'move',
  'delete',
  'cheatSheet',
  'cycleFocus',
] as const;
export type ShortcutId = (typeof SHORTCUT_IDS)[number];

/** `mod` is ⌘ on macOS and Ctrl elsewhere; no binding declares any other modifier. */
export const MOD_KEY = 'mod';

export type ShortcutChord = readonly string[];

export interface ShortcutBinding {
  readonly id: ShortcutId;
  /** Alternatives; each one is a key sequence typed one key after another. */
  readonly keys: readonly ShortcutChord[];
  readonly scopes: readonly ShortcutScope[];
  readonly labelKey: `shortcut${Capitalize<ShortcutId>}`;
  readonly available: boolean;
  readonly repeats?: true;
}

const ROWS: readonly ShortcutScope[] = ['list', 'board'];
const TASK: readonly ShortcutScope[] = ['list', 'board', 'inspector'];

export const SHORTCUTS: readonly ShortcutBinding[] = [
  { id: 'palette', keys: [[`${MOD_KEY}+k`]], scopes: ['global'], labelKey: 'shortcutPalette', available: true },
  { id: 'quickAdd', keys: [['q']], scopes: ['global'], labelKey: 'shortcutQuickAdd', available: true },
  { id: 'search', keys: [['/']], scopes: ['global'], labelKey: 'shortcutSearch', available: true },
  { id: 'goOverview', keys: [['g', 'o']], scopes: ['global'], labelKey: 'shortcutGoOverview', available: false },
  { id: 'goInbox', keys: [['g', 'i']], scopes: ['global'], labelKey: 'shortcutGoInbox', available: true },
  { id: 'goToday', keys: [['g', 't']], scopes: ['global'], labelKey: 'shortcutGoToday', available: true },
  { id: 'goUpcoming', keys: [['g', 'u']], scopes: ['global'], labelKey: 'shortcutGoUpcoming', available: true },
  { id: 'goBoard', keys: [['g', 'b']], scopes: ['global'], labelKey: 'shortcutGoBoard', available: true },
  { id: 'next', keys: [['j']], scopes: TASK, labelKey: 'shortcutNext', available: true, repeats: true },
  { id: 'previous', keys: [['k']], scopes: TASK, labelKey: 'shortcutPrevious', available: true, repeats: true },
  { id: 'select', keys: [['x']], scopes: ROWS, labelKey: 'shortcutSelect', available: true },
  { id: 'open', keys: [['Enter'], ['o']], scopes: ROWS, labelKey: 'shortcutOpen', available: true },
  { id: 'complete', keys: [['e']], scopes: TASK, labelKey: 'shortcutComplete', available: true },
  { id: 'status', keys: [['s']], scopes: TASK, labelKey: 'shortcutStatus', available: true },
  { id: 'priority', keys: [['p']], scopes: TASK, labelKey: 'shortcutPriority', available: true },
  { id: 'due', keys: [['d']], scopes: TASK, labelKey: 'shortcutDue', available: true },
  { id: 'labels', keys: [['l']], scopes: TASK, labelKey: 'shortcutLabels', available: true },
  { id: 'assignee', keys: [['a']], scopes: TASK, labelKey: 'shortcutAssignee', available: true },
  { id: 'move', keys: [['m']], scopes: TASK, labelKey: 'shortcutMove', available: true },
  { id: 'delete', keys: [['Backspace'], ['Delete']], scopes: TASK, labelKey: 'shortcutDelete', available: true },
  { id: 'cheatSheet', keys: [['?']], scopes: ['global'], labelKey: 'shortcutCheatSheet', available: true },
  { id: 'cycleFocus', keys: [['F6']], scopes: ['global'], labelKey: 'shortcutCycleFocus', available: true },
];

export const availableShortcuts = (): readonly ShortcutBinding[] => SHORTCUTS.filter((binding) => binding.available);

export const shortcutById = (id: ShortcutId): ShortcutBinding | undefined => SHORTCUTS.find((binding) => binding.id === id);

export const shortcutCollisions = (bindings: readonly ShortcutBinding[] = SHORTCUTS): readonly string[] => {
  const collisions: string[] = [];
  bindings.forEach((left, leftIndex) => {
    bindings.slice(leftIndex + 1).forEach((right) => {
      const global = left.scopes.includes('global') || right.scopes.includes('global');
      if (!global && !left.scopes.some((scope) => right.scopes.includes(scope))) return;
      for (const a of left.keys) {
        for (const b of right.keys) {
          const shorter = a.length <= b.length ? a : b;
          const longer = shorter === a ? b : a;
          if (shorter.every((key, index) => longer[index] === key)) collisions.push(`${left.id}/${right.id}: ${a.join(' ')} ~ ${b.join(' ')}`);
        }
      }
    });
  });
  return collisions;
};
