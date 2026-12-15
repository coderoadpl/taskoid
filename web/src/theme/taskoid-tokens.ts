const PRIORITIES = [1, 2, 3, 4] as const;
export type Priority = (typeof PRIORITIES)[number];

export const toPriority = (value: number): Priority => PRIORITIES.find((priority) => priority === value) ?? 4;

export const HUES = ['gray', 'rose', 'orange', 'amber', 'green', 'cyan', 'blue', 'violet', 'slate'] as const;
export type Hue = (typeof HUES)[number];

export type DueUrgency = 'overdue' | 'today' | 'tomorrow' | 'week' | 'later';

interface PriorityTokens {
  ring: string;
  fill: string;
  ink: string;
}

interface ActorTokens {
  bg: string;
  ink: string;
}

type Landscape = { sky: string; sun: string; far: string; mid: string; near: string; deep: string };

export interface TaskoidTokens {
  cover: Record<'alpine' | 'woodland' | 'sunset' | 'sand' | 'coast', Landscape>;
  bg: {
    canvas: string;
    sidebar: string;
    board: string;
    raised: string;
    hover: string;
    hoverStrong: string;
    selected: string;
    rowSelected: string;
    input: string;
  };
  workspaceLightness: string;
  scrim: string;
  text: { primary: string; secondary: string; tertiary: string; disabled: string };
  divider: string;
  border: string;
  borderStrong: string;
  accent: string;
  accentHover: string;
  accentInk: string;
  accentSoft: string;
  onAccent: string;
  warn: { text: string; wash: string; line: string; surface: string; border: string };
  timeline: { today: string; fill: string };
  progressTrack: string;
  toast: { bg: string; text: string; action: string };
  priority: Record<`p${Priority}`, PriorityTokens>;
  due: Record<DueUrgency, string>;
  hue: Record<Hue, string>;
  tint: string;
  actor: { human: ActorTokens; claude: ActorTokens; codex: ActorTokens; t3: ActorTokens };
  shadow: { card: string; s1: string; s2: string; s3: string; panel: string };
}

export const taskoidLight: TaskoidTokens = {
  cover: {
    alpine: { sky: '#e2d9dd', sun: '#fff3d3', far: '#b9a8c3', mid: '#9280ab', near: '#65557f', deep: '#3e3654' },
    woodland: { sky: '#bde0c9', sun: '#fff4bb', far: '#80b195', mid: '#549176', near: '#286956', deep: '#174237' },
    sunset: { sky: '#ffcfb6', sun: '#ffefc6', far: '#f79580', mid: '#db5c62', near: '#a33451', deep: '#70203d' },
    sand: { sky: '#f6dfb4', sun: '#fff8db', far: '#e7b873', mid: '#d4874d', near: '#ad5739', deep: '#733b2c' },
    coast: { sky: '#cde1e5', sun: '#fff6db', far: '#9abdc5', mid: '#7192a6', near: '#40647a', deep: '#273f51' },
  },
  bg: {
    canvas: '#f8f6ef',
    sidebar: '#f3f0e8',
    board: '#f4f1e9',
    raised: '#ffffff',
    hover: 'rgba(51, 40, 26, 0.045)',
    hoverStrong: 'rgba(51, 40, 26, 0.08)',
    selected: '#fbe4d4',
    rowSelected: '#fff0e6',
    input: '#ffffff',
  },
  workspaceLightness: '33%',
  scrim: 'rgba(47, 35, 21, 0.32)',
  text: { primary: '#26231f', secondary: '#554f46', tertiary: '#655e54', disabled: '#a7a093' },
  divider: '#e6e1d6',
  border: '#dcd6c9',
  borderStrong: '#847d72',
  accent: '#c2410c',
  accentHover: '#b43b0b',
  accentInk: '#9d340d',
  accentSoft: '#fbe4d4',
  onAccent: '#ffffff',
  warn: { text: '#8a4b00', wash: '#fdf1dc', line: '#e9a23b', surface: '#fffbf3', border: '#ebd6b1' },
  timeline: { today: '#c2410c', fill: '34%' },
  progressTrack: '#e5e0d6',
  toast: { bg: '#302a23', text: '#fffaf1', action: '#ffad82' },
  priority: {
    p1: { ring: '#cc2f55', fill: 'rgba(204, 47, 85, 0.10)', ink: '#b0224a' },
    p2: { ring: '#d9651a', fill: 'rgba(217, 101, 26, 0.10)', ink: '#a24a0c' },
    p3: { ring: '#4763d6', fill: 'rgba(71, 99, 214, 0.10)', ink: '#3651bd' },
    p4: { ring: '#837e73', fill: 'transparent', ink: '#554f46' },
  },
  due: { overdue: '#c1293f', today: '#1d7a43', tomorrow: '#a8560a', week: '#7046c2', later: '#554f46' },
  hue: {
    gray: '#665e55',
    rose: '#ae334e',
    orange: '#b0500f',
    amber: '#8f6400',
    green: '#156951',
    cyan: '#0f6f86',
    blue: '#535da5',
    violet: '#735095',
    slate: '#56606b',
  },
  tint: '10%',
  actor: {
    human: { bg: '#efeae1', ink: '#49433b' },
    claude: { bg: '#fbefd9', ink: '#915800' },
    codex: { bg: '#e9e9fb', ink: '#4b4fc4' },
    t3: { bg: '#fce5d8', ink: '#993411' },
  },
  shadow: {
    card: '0 1px 3px rgba(47, 35, 21, 0.045)',
    s1: '0 1px 2px rgba(47, 35, 21, 0.06), 0 0 0 1px rgba(47, 35, 21, 0.05)',
    s2: '0 4px 12px rgba(47, 35, 21, 0.08), 0 0 0 1px rgba(47, 35, 21, 0.06)',
    s3: '0 12px 32px rgba(47, 35, 21, 0.14), 0 0 0 1px rgba(47, 35, 21, 0.06)',
    panel: '-8px 0 24px rgba(47, 35, 21, 0.06), -1px 0 0 rgba(47, 35, 21, 0.08)',
  },
};

export const taskoidDark: TaskoidTokens = {
  cover: {
    alpine: { sky: '#363148', sun: '#f6dfbd', far: '#76638c', mid: '#594b70', near: '#392e4e', deep: '#231d33' },
    woodland: { sky: '#1e4542', sun: '#ccd9a5', far: '#527f68', mid: '#366256', near: '#1c4841', deep: '#0b302e' },
    sunset: { sky: '#502338', sun: '#ffbc78', far: '#bb5266', mid: '#8c374d', near: '#61273e', deep: '#371c30' },
    sand: { sky: '#59382d', sun: '#ffd697', far: '#ac6943', mid: '#83432a', near: '#592c23', deep: '#361f1d' },
    coast: { sky: '#23364c', sun: '#ffeece', far: '#496981', mid: '#344e6a', near: '#1c354a', deep: '#102234' },
  },
  bg: {
    canvas: '#171614',
    sidebar: '#1c1b18',
    board: '#151411',
    raised: '#23211d',
    hover: 'rgba(255, 241, 220, 0.05)',
    hoverStrong: 'rgba(255, 241, 220, 0.09)',
    selected: '#492a1c',
    rowSelected: '#36241b',
    input: '#23211d',
  },
  workspaceLightness: '74%',
  scrim: 'rgba(0, 0, 0, 0.5)',
  text: { primary: '#faf5e9', secondary: '#c7c0b4', tertiary: '#b1aa9c', disabled: '#797266' },
  divider: '#37342d',
  border: '#454037',
  borderStrong: '#837b6d',
  accent: '#f07c4a',
  accentHover: '#ea6b35',
  accentInk: '#ffad82',
  accentSoft: '#492a1c',
  onAccent: '#23160e',
  warn: { text: '#f2b866', wash: '#33291a', line: '#a8721f', surface: '#2c261e', border: '#594329' },
  timeline: { today: '#ea6b35', fill: '35%' },
  progressTrack: '#443e35',
  toast: { bg: '#f6efe3', text: '#26231f', action: '#9d340d' },
  priority: {
    p1: { ring: '#f0607d', fill: 'rgba(240, 96, 125, 0.14)', ink: '#f27d95' },
    p2: { ring: '#f2944e', fill: 'rgba(242, 148, 78, 0.14)', ink: '#f5a668' },
    p3: { ring: '#8199f2', fill: 'rgba(129, 153, 242, 0.14)', ink: '#98abf5' },
    p4: { ring: '#8c8478', fill: 'transparent', ink: '#c7c0b4' },
  },
  due: { overdue: '#f77085', today: '#4fc27f', tomorrow: '#eea04d', week: '#b399f0', later: '#c7c0b4' },
  hue: {
    gray: '#b8b0a1',
    rose: '#f27a9b',
    orange: '#f3a467',
    amber: '#e5bd4f',
    green: '#79c9a5',
    cyan: '#5fc6df',
    blue: '#8fa6f5',
    violet: '#bb9cf3',
    slate: '#a9b1ba',
  },
  tint: '16%',
  actor: {
    human: { bg: '#403a33', ink: '#ebe6dc' },
    claude: { bg: '#3a2e1b', ink: '#f0b45a' },
    codex: { bg: '#2a2b45', ink: '#a3a6f5' },
    t3: { bg: '#492a1c', ink: '#ffad82' },
  },
  shadow: {
    card: '0 2px 4px rgba(0, 0, 0, 0.18)',
    s1: '0 1px 2px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 241, 220, 0.06)',
    s2: '0 6px 16px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 241, 220, 0.07)',
    s3: '0 16px 40px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 241, 220, 0.08)',
    panel: '-8px 0 24px rgba(0, 0, 0, 0.35), -1px 0 0 rgba(255, 241, 220, 0.07)',
  },
};

export const hueOf = (token: string): Hue => HUES.find((hue) => hue === token) ?? 'gray';

export const FONT_DISPLAY = '"Iowan Old Style", "New York", Georgia, serif';

export const FONT_SANS =
  '"Inter Variable", -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", Inter, Roboto, "Helvetica Neue", Arial, sans-serif';

export const MOTION = {
  fast: 120,
  base: 150,
  move: 180,
  easing: 'cubic-bezier(0.2, 0, 0, 1)',
} as const;
