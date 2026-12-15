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

export interface TaskoidTokens {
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
  timeline: { track: string; fill: string; stroke: string };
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
  bg: {
    canvas: '#ffffff',
    sidebar: '#f7f6f3',
    board: '#f3f2ef',
    raised: '#ffffff',
    hover: 'rgba(31, 35, 40, 0.045)',
    hoverStrong: 'rgba(31, 35, 40, 0.08)',
    selected: '#e1f1ee',
    rowSelected: '#eef7f5',
    input: '#ffffff',
  },
  workspaceLightness: '33%',
  scrim: 'rgba(17, 19, 22, 0.32)',
  text: { primary: '#1f2328', secondary: '#535a63', tertiary: '#606771', disabled: '#a2a7ad' },
  divider: '#e9e8e4',
  border: '#dcdad5',
  borderStrong: '#80868e',
  accent: '#0d7466',
  accentHover: '#0a6155',
  accentInk: '#0a5c51',
  accentSoft: '#e1f1ee',
  onAccent: '#ffffff',
  warn: { text: '#8a4b00', wash: '#fdf1dc', line: '#e9a23b', surface: '#fffbf3', border: '#ebd6b1' },
  timeline: { track: '13%', fill: '34%', stroke: '45%' },
  progressTrack: '#e5e6e5',
  toast: { bg: '#25272b', text: '#f3f4f6', action: '#7fd8ca' },
  priority: {
    p1: { ring: '#cc2f55', fill: 'rgba(204, 47, 85, 0.10)', ink: '#b0224a' },
    p2: { ring: '#d9651a', fill: 'rgba(217, 101, 26, 0.10)', ink: '#a24a0c' },
    p3: { ring: '#4763d6', fill: 'rgba(71, 99, 214, 0.10)', ink: '#3651bd' },
    p4: { ring: '#7d838b', fill: 'transparent', ink: '#535a63' },
  },
  due: { overdue: '#c1293f', today: '#1d7a43', tomorrow: '#a8560a', week: '#7046c2', later: '#535a63' },
  hue: {
    gray: '#5f6670',
    rose: '#b4234f',
    orange: '#b0500f',
    amber: '#8f6400',
    green: '#2f7a2f',
    cyan: '#0f6f86',
    blue: '#3157c4',
    violet: '#7444c4',
    slate: '#56606b',
  },
  tint: '10%',
  actor: {
    human: { bg: '#e8e7e3', ink: '#3d434a' },
    claude: { bg: '#fbefd9', ink: '#915800' },
    codex: { bg: '#e9e9fb', ink: '#4b4fc4' },
    t3: { bg: '#ddf3f2', ink: '#0b6a67' },
  },
  shadow: {
    card: '0 1px 3px rgba(17, 19, 22, 0.045)',
    s1: '0 1px 2px rgba(17, 19, 22, 0.06), 0 0 0 1px rgba(17, 19, 22, 0.05)',
    s2: '0 4px 12px rgba(17, 19, 22, 0.08), 0 0 0 1px rgba(17, 19, 22, 0.06)',
    s3: '0 12px 32px rgba(17, 19, 22, 0.14), 0 0 0 1px rgba(17, 19, 22, 0.06)',
    panel: '-8px 0 24px rgba(17, 19, 22, 0.06), -1px 0 0 rgba(17, 19, 22, 0.08)',
  },
};

export const taskoidDark: TaskoidTokens = {
  bg: {
    canvas: '#18191b',
    sidebar: '#1f2023',
    board: '#131416',
    raised: '#232427',
    hover: 'rgba(255, 255, 255, 0.05)',
    hoverStrong: 'rgba(255, 255, 255, 0.09)',
    selected: '#1d3431',
    rowSelected: '#1b2826',
    input: '#232427',
  },
  workspaceLightness: '74%',
  scrim: 'rgba(0, 0, 0, 0.5)',
  text: { primary: '#e7e8ea', secondary: '#a4a9b0', tertiary: '#9399a1', disabled: '#5d636a' },
  divider: '#2b2c30',
  border: '#393b40',
  borderStrong: '#6f767e',
  accent: '#3fb3a3',
  accentHover: '#4fc4b4',
  accentInk: '#7fd8ca',
  accentSoft: '#1d3431',
  onAccent: '#06201c',
  warn: { text: '#f2b866', wash: '#33291a', line: '#a8721f', surface: '#2c261e', border: '#594329' },
  timeline: { track: '14%', fill: '29%', stroke: '50%' },
  progressTrack: '#383b40',
  toast: { bg: '#e9eaec', text: '#1f2328', action: '#0a5c51' },
  priority: {
    p1: { ring: '#f0607d', fill: 'rgba(240, 96, 125, 0.14)', ink: '#f27d95' },
    p2: { ring: '#f2944e', fill: 'rgba(242, 148, 78, 0.14)', ink: '#f5a668' },
    p3: { ring: '#8199f2', fill: 'rgba(129, 153, 242, 0.14)', ink: '#98abf5' },
    p4: { ring: '#757c84', fill: 'transparent', ink: '#a4a9b0' },
  },
  due: { overdue: '#f77085', today: '#4fc27f', tomorrow: '#eea04d', week: '#b399f0', later: '#a4a9b0' },
  hue: {
    gray: '#9ca2a9',
    rose: '#f27a9b',
    orange: '#f3a467',
    amber: '#e5bd4f',
    green: '#7fcf7f',
    cyan: '#5fc6df',
    blue: '#8fa6f5',
    violet: '#bb9cf3',
    slate: '#a9b1ba',
  },
  tint: '16%',
  actor: {
    human: { bg: '#34363b', ink: '#d4d6da' },
    claude: { bg: '#3a2e1b', ink: '#f0b45a' },
    codex: { bg: '#2a2b45', ink: '#a3a6f5' },
    t3: { bg: '#1b3534', ink: '#5fd0cb' },
  },
  shadow: {
    card: '0 2px 4px rgba(0, 0, 0, 0.18)',
    s1: '0 1px 2px rgba(0, 0, 0, 0.4), 0 0 0 1px rgba(255, 255, 255, 0.06)',
    s2: '0 6px 16px rgba(0, 0, 0, 0.45), 0 0 0 1px rgba(255, 255, 255, 0.07)',
    s3: '0 16px 40px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.08)',
    panel: '-8px 0 24px rgba(0, 0, 0, 0.35), -1px 0 0 rgba(255, 255, 255, 0.07)',
  },
};

export const hueOf = (token: string): Hue => HUES.find((hue) => hue === token) ?? 'gray';

export const FONT_SANS =
  '-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", "Inter Variable", Inter, Roboto, "Helvetica Neue", Arial, sans-serif';

export const MOTION = {
  fast: 120,
  base: 150,
  move: 180,
  easing: 'cubic-bezier(0.2, 0, 0, 1)',
} as const;
