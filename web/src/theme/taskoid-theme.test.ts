import { createTheme, getContrastRatio } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';

import { createTaskoidTheme, tk } from './taskoid-theme.js';
import { taskoidDark, taskoidLight, toPriority } from './taskoid-tokens.js';

describe('createTaskoidTheme', () => {
  const theme = createTaskoidTheme();

  it('defines a light and a dark scheme from the token records', () => {
    expect(theme.colorSchemes.light?.palette.taskoid).toEqual(taskoidLight);
    expect(theme.colorSchemes.dark?.palette.taskoid).toEqual(taskoidDark);
    expect(theme.colorSchemes.dark?.palette.background.default).toBe('#171614');
    expect(theme.colorSchemes.light?.palette.primary.main).toBe('#c2410c');
    expect(theme.colorSchemes.light?.palette.neutral.contrastText).toBe(taskoidLight.text.primary);
  });

  it.each([taskoidLight, taskoidDark])('keeps brand and text contrast at AA', (tokens) => {
    for (const bg of [tokens.bg.canvas, tokens.bg.sidebar, tokens.bg.raised]) {
      for (const ink of [tokens.accent, tokens.text.primary, tokens.text.secondary, tokens.text.tertiary]) {
        expect(getContrastRatio(ink, bg)).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(getContrastRatio(tokens.accentInk, tokens.accentSoft)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(tokens.onAccent, tokens.accent)).toBeGreaterThanOrEqual(4.5);
    expect(getContrastRatio(tokens.onAccent, tokens.accentHover)).toBeGreaterThanOrEqual(4.5);
  });

  it('reads tokens through CSS variables so a scheme switch needs no re-render', () => {
    expect(tk(theme).bg.sidebar).toMatch(/^var\(--mui-palette-taskoid-bg-sidebar/);
    expect(theme.shadows[1]).toBe('var(--mui-palette-taskoid-shadow-s1)');
    expect(theme.shadows[24]).toBe('var(--mui-palette-taskoid-shadow-s3)');
  });

  it('keeps the stock 8 px spacing unit, a 6 px radius and the spec type scale', () => {
    expect(theme.spacing(1)).toBe('var(--mui-spacing, 8px)');
    expect(theme.spacing(2)).toBe('calc(2 * var(--mui-spacing, 8px))');
    expect(theme.shape.borderRadius).toBe(6);
    expect(theme.typography.h1.fontSize).toBe('42px');
    expect(theme.typography.h1.fontFamily).toContain('Georgia');
    expect(theme.typography.body1.fontSize).toBe('14px');
    expect(theme.typography.button.textTransform).toBe('none');
    expect(theme.typography.fontFamily).toContain('"Inter Variable"');
    expect(theme.transitions.duration.shortest).toBe(120);
  });

  it('falls back to the light tokens for a bare MUI theme', () => {
    expect(tk(createTheme())).toBe(taskoidLight);
  });

  it('keeps the dark and light records on identical keys', () => {
    const keys = (value: object): string[] =>
      Object.entries(value).flatMap(([key, child]) =>
        typeof child === 'object' && child !== null ? keys(child).map((sub) => `${key}.${sub}`) : [key],
      );
    expect(keys(taskoidDark)).toEqual(keys(taskoidLight));
  });
});

describe('toPriority', () => {
  it('narrows a stored priority and treats anything else as p4', () => {
    expect([1, 2, 3, 4].map(toPriority)).toEqual([1, 2, 3, 4]);
    expect(toPriority(9)).toBe(4);
  });
});
