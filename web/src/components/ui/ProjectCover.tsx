import { styled, useTheme } from '@mui/material/styles';

import { TASKOID_SCHEME_ATTRIBUTE, tk } from '../../theme/taskoid-theme.js';
import type { TaskoidTokens } from '../../theme/taskoid-tokens.js';

type Palette = TaskoidTokens['cover']['alpine'];

const Print = styled('svg')({
  display: 'block',
  width: '100%',
  height: '100%',
  '& .stars': { display: 'none' },
  [`[${TASKOID_SCHEME_ATTRIBUTE}="dark"] & .stars`]: { display: 'inline' },
});

const pines = (count: number, position: (index: number) => [number, number, number]) =>
  Array.from({ length: count }, (_, index) => {
    const [x, y, h] = position(index);
    return `M${x} ${y - h}l${h * 0.24} ${h}h${-h * 0.48}Z`;
  }).join('');

const ridge = pines(38, (i) => [i * 13, 149 - 46 * ((i - 18) / 20) ** 2, 6 + (i * 19) % 16]);
const woods = pines(70, (i) => [i * 7, 98 + 13 * Math.cos(i / 6), 10 + (i * 13) % 28]);
const banks = pines(42, (i) => {
  const x = i < 21 ? i * 10 : 310 + (i - 21) * 8;
  return [x, 140, 26 + (i * 19) % 48 + Math.abs(x - 240) / 10];
});
const foreground = pines(20, (i) => [i < 10 ? i * 15 : 361 + (i - 10) * 12, 146, 17 + (i * 29) % 50]);

const Mountains = ({ sun, far, mid, near, deep }: Palette) => (
  <>
    <circle cx="312" cy="54" r="34" fill={sun} />
    <path d="M0 94 89 46 145 79 208 32 300 94 411 47 460 82V150H0Z" fill={far} />
    <path d="M0 104 70 83 126 95 220 19 298 90 356 65 460 110V150H0Z" fill={mid} />
    <path d="M220 19 169 60 196 51 203 59 219 41 231 56 239 52 264 60Z" fill={sun} />
    <path d="M220 19 206 71 164 112 127 95ZM0 64 103 107 149 101 225 128 296 95 330 96 404 59 460 86V150H0Z" fill={near} />
    <path d="M0 89Q135 147 214 136T460 88V150H0Z" fill={deep} />
    <path d={ridge} fill={deep} />
  </>
);

const Forest = ({ sun, far, mid, near, deep }: Palette) => (
  <>
    <circle cx="261" cy="63" r="46" fill={sun} />
    <path d="M0 63Q60 28 161 70T334 66Q394 37 460 52V150H0Z" fill={far} />
    <path d="M0 108Q103 94 161 87T309 80Q392 65 460 62V150H0Z" fill={mid} />
    <path d={woods} fill={mid} />
    <path d="M0 89Q85 69 230 117Q324 82 460 96V150H0Z" fill={near} />
    <path d="M229 111Q295 111 248 122T321 150H233Q201 134 234 125T229 111Z" fill={sun} />
    <path d={banks} fill={near} />
    <path d="M0 118Q90 96 215 150H0ZM460 102Q375 109 316 150H460Z" fill={deep} />
    <path d={foreground} fill={deep} />
  </>
);

const Waves = ({ sun, far, mid, near, deep }: Palette) => (
  <>
    <circle cx="287" cy="68" r="54" fill={sun} />
    <path d="M0 90Q60 37 180 81T460 57V150H0Z" fill={far} />
    <path d="M0 105Q81 65 180 101T340 94Q400 51 460 70V150H0Z" fill={mid} />
    <path d="M0 130Q89 66 191 119T374 101Q407 79 460 98V150H0Z" fill={near} />
    <path d="M0 124Q90 144 153 126T297 131Q360 150 460 106V150H0Z" fill={deep} />
    {Array.from({ length: 7 }, (_, i) => (
      <path key={i} transform={`translate(0 ${i * 6})`} d="M0 116Q85 162 211 115T460 113" stroke={sun} strokeWidth="1.2" opacity=".55" fill="none" />
    ))}
  </>
);

const Dunes = ({ sun, far, mid, near, deep }: Palette) => (
  <>
    <circle cx="326" cy="52" r="32" fill={sun} />
    <path d="M0 99Q142 37 278 72T460 56V150H0Z" fill={far} />
    <path d="M0 47C120 51 189 143 460 68V150H0Z" fill={mid} />
    <path d="M0 130C218 146 258 32 460 90V150H0Z" fill={near} />
    <path d="M0 79C105 72 249 174 460 119V150H0Z" fill={deep} />
  </>
);

const Horizon = ({ sun, far, mid, near, deep }: Palette) => (
  <>
    <circle cx="235" cy="65" r="37" fill={sun} />
    <path d="M0 87L96 51 157 74 203 81 305 74 396 43 460 51V150H0Z" fill={far} />
    <path d="M0 86H460V150H0Z" fill={mid} />
    <path d="M193 91h84l-70 5 64 6-84 3 81 7-49 5h32" stroke={sun} fill="none" strokeWidth="3" />
    <path d="M0 64L154 106 174 119H0ZM460 70 345 94 309 110H460Z" fill={near} />
    <path d="M0 99L152 132 260 150H0ZM460 94 317 135 285 150H460Z" fill={deep} />
  </>
);

const scenes = { mountains: Mountains, forest: Forest, waves: Waves, dunes: Dunes, horizon: Horizon };

export const projectCoverPreset = (color: string, projectKey: string) => {
  const alternate = Array.from(projectKey).reduce((sum, char) => sum + char.charCodeAt(0), 0) % 2 === 1;
  switch (color) {
    case 'blue': case 'indigo': case 'violet': return { palette: 'alpine', scene: 'mountains' } as const;
    case 'green': case 'emerald': case 'teal': return { palette: 'woodland', scene: 'forest' } as const;
    case 'rose': case 'red': return { palette: 'sunset', scene: 'waves' } as const;
    case 'orange': case 'amber': return { palette: 'sand', scene: alternate ? 'dunes' : 'waves' } as const;
    case 'cyan': return { palette: 'coast', scene: alternate ? 'horizon' : 'waves' } as const;
    default: return { palette: 'coast', scene: alternate ? 'mountains' : 'horizon' } as const;
  }
};

export const ProjectCover = ({ color, projectKey }: { color: string; projectKey: string }) => {
  const preset = projectCoverPreset(color, projectKey);
  const palette = tk(useTheme()).cover[preset.palette];
  const Scene = scenes[preset.scene];
  return (
    <Print viewBox="0 0 460 150" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
      <rect width="460" height="150" fill={palette.sky} />
      <g className="stars" fill={palette.sun}>
        {Array.from({ length: 22 }, (_, i) => <circle key={i} cx={(i * 73 + 11) % 460} cy={5 + (i * 29) % 45} r={i % 3 === 0 ? 1.1 : 0.6} />)}
      </g>
      <Scene {...palette} />
      <path d="M136 36q5 -2 9 3q3 -6 9 -5M153 26q5 -2 9 3q3 -6 9 -5M170 36q5 -2 9 3q3 -6 9 -5" fill="none" stroke={palette.deep} strokeLinecap="round" strokeWidth="1.6" />
    </Print>
  );
};
