import interLatin from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2';
import interLatinExt from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2';
import { createTheme, type Shadows, type Theme } from '@mui/material/styles';

import { FONT_DISPLAY, FONT_SANS, MOTION, taskoidDark, taskoidLight, type TaskoidTokens } from './taskoid-tokens.js';

export const TASKOID_SCHEME_ATTRIBUTE = 'data-taskoid-scheme';

const fontFace = (src: string, unicodeRange: string) => ({
  fontFamily: 'Inter Variable',
  fontStyle: 'normal',
  fontDisplay: 'swap',
  fontWeight: '100 900',
  src: `url(${src}) format('woff2-variations')`,
  unicodeRange,
});

export const INTER_LATIN_RANGE = 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD';

export const INTER_LATIN_EXT_RANGE = 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF';

const INTER_FACES = [
  fontFace(interLatin, INTER_LATIN_RANGE),
  fontFace(interLatinExt, INTER_LATIN_EXT_RANGE),
];

const paletteFor = (t: TaskoidTokens) => ({
  taskoid: t,
  primary: { main: t.accent, dark: t.accentHover, light: t.accentSoft, contrastText: t.onAccent },
  neutral: { main: t.bg.hoverStrong, dark: t.bg.hoverStrong, light: t.bg.hover, contrastText: t.text.primary },
  background: { default: t.bg.canvas, paper: t.bg.raised },
  text: { primary: t.text.primary, secondary: t.text.secondary, disabled: t.text.disabled },
  divider: t.divider,
  action: { hover: t.bg.hover, selected: t.bg.selected },
  error: { main: t.due.overdue },
  warning: { main: t.warn.line, light: t.warn.wash, dark: t.warn.text },
  success: { main: t.due.today },
  SnackbarContent: { bg: t.toast.bg, color: t.toast.text },
});

const shadowVar = (name: keyof TaskoidTokens['shadow']) => `var(--mui-palette-taskoid-shadow-${name})`;

const S1 = shadowVar('s1');
const S2 = shadowVar('s2');
const S3 = shadowVar('s3');

const SHADOWS: Shadows = [
  'none', S1, S2, S2, S2, S2, S2, S2,
  S3, S3, S3, S3, S3, S3, S3, S3, S3, S3, S3, S3, S3, S3, S3, S3, S3,
];

/**
 * Theme tokens through CSS variables, so a scheme switch swaps variables instead
 * of re-rendering. A bare MUI theme (no provider, e.g. a unit test) has no
 * `palette.taskoid` at runtime despite the augmented type, hence the fallback.
 */
export const tk = (theme: Theme): TaskoidTokens => (theme.vars ?? theme).palette.taskoid ?? taskoidLight;

export const cardShadow = (theme: Theme, stroke = tk(theme).border) =>
  `inset 0 0 0 1px ${stroke}, ${tk(theme).shadow.card}`;

export const countPill = (theme: Theme) => ({
  ...theme.typography.caption,
  padding: '0 6px',
  borderRadius: 999,
  color: tk(theme).text.secondary,
  backgroundColor: tk(theme).bg.hover,
  fontVariantNumeric: 'tabular-nums',
  fontWeight: 500,
});

export const createTaskoidTheme = (): Theme =>
  createTheme({
    cssVariables: { colorSchemeSelector: TASKOID_SCHEME_ATTRIBUTE },
    colorSchemes: {
      light: { palette: paletteFor(taskoidLight) },
      dark: { palette: paletteFor(taskoidDark) },
    },
    shape: { borderRadius: 6 },
    shadows: SHADOWS,
    transitions: {
      duration: { shortest: MOTION.fast, shorter: MOTION.base, short: MOTION.move },
      easing: { easeOut: MOTION.easing },
    },
    typography: {
      fontFamily: FONT_SANS,
      fontSize: 14,
      h1: {
        fontFamily: FONT_DISPLAY,
        fontSize: '42px',
        lineHeight: '48px',
        fontWeight: 500,
        letterSpacing: '-0.025em',
        '@media (max-width:899.95px)': { fontSize: '34px', lineHeight: '40px' },
      },
      h2: { fontFamily: FONT_DISPLAY, fontSize: '22px', lineHeight: '28px', fontWeight: 600, letterSpacing: '-0.01em' },
      h3: { fontSize: '14px', lineHeight: '20px', fontWeight: 600, letterSpacing: 0 },
      subtitle1: { fontSize: '16px', lineHeight: '24px', fontWeight: 500 },
      body1: { fontSize: '14px', lineHeight: '21px' },
      body2: { fontSize: '13px', lineHeight: '20px' },
      caption: { fontSize: '12px', lineHeight: '18px' },
      overline: {
        fontSize: '12px',
        lineHeight: '18px',
        fontWeight: 500,
        letterSpacing: 0,
        textTransform: 'none',
      },
      button: { fontSize: '13px', lineHeight: '20px', fontWeight: 500, textTransform: 'none' },
    },
    components: {
      MuiCssBaseline: {
        styleOverrides: (theme) => [
          ...INTER_FACES.map((face) => ({ '@font-face': face })),
          {
            body: {
              fontSize: '14px',
              lineHeight: '21px',
              backgroundColor: tk(theme).bg.canvas,
              color: tk(theme).text.primary,
              fontVariantNumeric: 'tabular-nums',
              WebkitFontSmoothing: 'antialiased',
              MozOsxFontSmoothing: 'grayscale',
              fontFeatureSettings: '"cv11", "ss01"',
            },
            ':focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: '2px' },
            '@media (prefers-reduced-motion: reduce)': {
              '*:not([data-live-flash]), *::before, *::after': { transitionDuration: '0ms !important', animationDuration: '0ms !important' },
            },
          },
        ],
      },
      MuiTypography: {
        styleOverrides: {
          overline: ({ theme }) => ({ color: tk(theme).text.tertiary }),
          caption: ({ theme }) => ({ color: tk(theme).text.tertiary }),
        },
      },
      MuiButtonBase: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&.Mui-focusVisible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: '2px' },
          }),
        },
      },
      MuiButton: {
        defaultProps: { disableElevation: true, disableRipple: true },
        styleOverrides: {
          root: {
            minHeight: 36,
            padding: '0 14px',
            borderRadius: 9,
            fontSize: '13px',
            fontWeight: 500,
            textTransform: 'none',
          },
          sizeSmall: { minHeight: 28, padding: '0 10px' },
          contained: { fontWeight: 600 },
        },
        variants: [
          {
            props: { color: 'primary', variant: 'contained' },
            style: ({ theme }) => ({ '&:hover': { backgroundColor: tk(theme).accentHover } }),
          },
          {
            props: { color: 'primary', variant: 'text' },
            style: ({ theme }) => ({
              color: tk(theme).text.secondary,
              '&:hover': { backgroundColor: tk(theme).bg.hover, color: tk(theme).text.primary },
            }),
          },
          {
            props: { color: 'primary', variant: 'outlined' },
            style: ({ theme }) => ({
              border: 'none',
              color: tk(theme).text.primary,
              boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
              '&:hover': { border: 'none', backgroundColor: tk(theme).bg.hover },
            }),
          },
          {
            props: { color: 'neutral', variant: 'contained' },
            style: ({ theme }) => ({
              backgroundColor: tk(theme).bg.hoverStrong,
              color: tk(theme).text.primary,
              fontWeight: 500,
              '&:hover': { backgroundColor: tk(theme).bg.hoverStrong },
            }),
          },
        ],
      },
      MuiIconButton: {
        defaultProps: { disableRipple: true },
        styleOverrides: {
          root: ({ theme }) => ({
            width: 32,
            height: 32,
            borderRadius: 6,
            color: tk(theme).text.secondary,
            '&:hover': { backgroundColor: tk(theme).bg.hover, color: tk(theme).text.primary },
          }),
          sizeSmall: { width: 28, height: 28 },
        },
      },
      MuiChip: {
        styleOverrides: {
          root: { height: 28, borderRadius: 6, fontSize: '13px' },
          sizeSmall: { height: 20, fontSize: '12px', fontWeight: 500, '& .MuiChip-label': { padding: '0 7px' } },
          outlined: ({ theme }) => ({
            border: 'none',
            boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
            color: tk(theme).text.secondary,
          }),
        },
      },
      MuiPaper: {
        defaultProps: { elevation: 0 },
        styleOverrides: {
          root: { backgroundImage: 'none' },
          rounded: { borderRadius: 15 },
          outlined: ({ theme }) => ({ border: 'none', boxShadow: tk(theme).shadow.s1 }),
          elevation0: ({ theme }) => ({ boxShadow: tk(theme).shadow.s1 }),
        },
      },
      MuiInputBase: {
        styleOverrides: {
          root: { fontSize: '14px', lineHeight: '21px' },
          input: ({ theme }) => ({
            '&::placeholder': { color: tk(theme).text.disabled, opacity: 1 },
          }),
        },
      },
      MuiOutlinedInput: {
        styleOverrides: {
          root: ({ theme }) => ({
            minHeight: 36,
            borderRadius: 6,
            backgroundColor: tk(theme).bg.input,
            '& .MuiOutlinedInput-notchedOutline': { borderColor: tk(theme).borderStrong },
            '&:hover .MuiOutlinedInput-notchedOutline': { borderColor: tk(theme).text.tertiary },
            '&.Mui-focused .MuiOutlinedInput-notchedOutline': { borderColor: tk(theme).accent, borderWidth: 2 },
          }),
          input: { padding: '7px 12px' },
        },
      },
      MuiFormLabel: {
        styleOverrides: {
          root: ({ theme }) => ({
            display: 'block',
            fontSize: '13px',
            lineHeight: '20px',
            fontWeight: 500,
            color: tk(theme).text.secondary,
            marginBottom: 4,
            '&.Mui-focused': { color: tk(theme).text.secondary },
          }),
        },
      },
      MuiLink: {
        defaultProps: { underline: 'hover' },
        styleOverrides: {
          root: ({ theme }) => ({
            color: tk(theme).accentInk,
            '&[aria-current="true"], &[aria-current="page"]': { fontWeight: 600 },
          }),
        },
      },
      MuiMenu: {
        styleOverrides: {
          paper: ({ theme }) => ({ borderRadius: 8, boxShadow: tk(theme).shadow.s3 }),
          list: { padding: 4 },
        },
      },
      MuiPopover: {
        styleOverrides: {
          paper: ({ theme }) => ({ borderRadius: 8, boxShadow: tk(theme).shadow.s3 }),
        },
      },
      MuiMenuItem: {
        styleOverrides: {
          root: ({ theme }) => ({
            minHeight: 32,
            [theme.breakpoints.up('sm')]: { minHeight: 32 },
            borderRadius: 6,
            fontSize: '13px',
            gap: 10,
            padding: '0 8px',
            '&.Mui-focusVisible': { outlineOffset: '-2px' },
            '&.Mui-selected': { backgroundColor: tk(theme).bg.selected, color: tk(theme).accentInk },
            '&.Mui-selected:hover': { backgroundColor: tk(theme).bg.selected },
          }),
        },
      },
      MuiListItem: {
        styleOverrides: {
          root: ({ theme }) => ({
            borderBottom: `1px solid ${tk(theme).divider}`,
            paddingTop: 10,
            paddingBottom: 9,
            minHeight: 44,
          }),
        },
      },
      MuiListItemText: {
        styleOverrides: { root: { margin: 0 } },
      },
      MuiTooltip: {
        defaultProps: { enterDelay: 500 },
        styleOverrides: {
          tooltip: ({ theme }) => ({
            backgroundColor: tk(theme).toast.bg,
            color: tk(theme).toast.text,
            fontSize: '12px',
            lineHeight: '18px',
            padding: '4px 8px',
            borderRadius: 6,
          }),
        },
      },
      MuiAvatar: {
        styleOverrides: {
          root: ({ theme }) => ({
            width: 20,
            height: 20,
            fontSize: '10px',
            fontWeight: 600,
            backgroundColor: tk(theme).actor.human.bg,
            color: tk(theme).actor.human.ink,
          }),
          rounded: { borderRadius: 5 },
        },
      },
      MuiDivider: {
        styleOverrides: { root: ({ theme }) => ({ borderColor: tk(theme).divider }) },
      },
      MuiLinearProgress: {
        styleOverrides: {
          root: ({ theme }) => ({ height: 4, borderRadius: 2, backgroundColor: tk(theme).progressTrack }),
          bar: ({ theme }) => ({ borderRadius: 2, backgroundColor: tk(theme).accent }),
        },
      },
      MuiBackdrop: {
        styleOverrides: {
          root: ({ theme }) => ({
            '&:not(.MuiBackdrop-invisible)': { backgroundColor: tk(theme).scrim },
          }),
        },
      },
      MuiFab: {
        defaultProps: { color: 'primary', disableRipple: true },
        styleOverrides: { root: ({ theme }) => ({ boxShadow: tk(theme).shadow.s3 }) },
      },
      MuiAlert: {
        defaultProps: { severity: 'error', variant: 'standard' },
        styleOverrides: {
          root: { borderRadius: 8, fontSize: '13px', lineHeight: '20px', padding: '6px 12px' },
          icon: { padding: '1px 0', fontSize: '18px' },
          message: { padding: '0' },
        },
      },
      MuiToggleButtonGroup: {
        styleOverrides: {
          root: ({ theme }) => ({
            padding: 2,
            gap: 2,
            borderRadius: 10,
            border: `1px solid ${tk(theme).border}`,
            backgroundColor: tk(theme).bg.sidebar,
          }),
          grouped: {
            border: 'none',
            borderRadius: '6px !important',
            margin: '0 !important',
          },
        },
      },
      MuiToggleButton: {
        defaultProps: { disableRipple: true },
        styleOverrides: {
          root: ({ theme }) => ({
            height: 31,
            padding: '0 12px',
            gap: 6,
            border: 'none',
            fontSize: '13px',
            fontWeight: 500,
            textTransform: 'none',
            color: tk(theme).text.secondary,
            '&:hover': { backgroundColor: tk(theme).bg.hover, color: tk(theme).text.primary },
            '&.Mui-selected, &.Mui-selected:hover': {
              backgroundColor: tk(theme).bg.raised,
              color: tk(theme).text.primary,
              boxShadow: tk(theme).shadow.s1,
            },
          }),
        },
      },
      MuiSnackbarContent: {
        styleOverrides: {
          root: ({ theme }) => ({
            minHeight: 44,
            padding: '0 8px 0 16px',
            borderRadius: 8,
            fontSize: '14px',
            backgroundColor: tk(theme).toast.bg,
            color: tk(theme).toast.text,
            boxShadow: tk(theme).shadow.s3,
            flexWrap: 'nowrap',
          }),
          message: { padding: '8px 0' },
          action: ({ theme }) => ({
            marginRight: 0,
            '& .MuiButton-root': { color: tk(theme).toast.action, fontWeight: 600, minHeight: 30 },
            '& .MuiIconButton-root': { color: tk(theme).toast.text, opacity: 0.7, width: 28, height: 28 },
          }),
        },
      },
    },
  });
