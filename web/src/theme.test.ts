import { createTheme } from '@mui/material/styles';
import { describe, expect, it } from 'vitest';

import { createAppTheme, createPlainTheme, createRootTheme, createThemeForMode, THEME_MODES } from './theme.js';

describe('createPlainTheme', () => {
  it('carries the tenant accent as the primary color', () => {
    expect(createPlainTheme(120).palette.primary.main).toBe('hsl(120 62% 42%)');
  });

  it('keeps the MUI default primary when no accent is provided', () => {
    expect(createPlainTheme().palette.primary.main).toBe(createTheme().palette.primary.main);
  });

  it('scales the display heading down from the raw MUI default', () => {
    expect(createPlainTheme().typography.h1.fontSize).toBe('2.125rem');
  });
});

describe('createThemeForMode', () => {
  it('returns the CSS-variables taskoid theme in taskoid mode, ignoring the tenant hue', () => {
    const theme = createThemeForMode('taskoid', 200);

    expect(theme.colorSchemes.light?.palette.primary.main).toBe('#0d7466');
    expect(theme.colorSchemes.dark).toBeDefined();
    expect(theme.shape.borderRadius).toBe(6);
  });

  it('returns the stock Material theme in material mode', () => {
    const theme = createThemeForMode('material', 200);

    expect(theme.palette.primary.main).toBe('hsl(200 62% 42%)');
    expect(theme.shape.borderRadius).toBe(4);
  });

  it('returns the logbook theme in logbook mode', () => {
    const theme = createThemeForMode('logbook', 200);

    expect(theme.palette.primary.main).toBe('hsl(200 62% 42%)');
    expect(theme.shape.borderRadius).toBe(0);
    expect(theme.palette.taskoid.bg.canvas).toBe('#f6f2ea');
    expect(theme.palette.taskoid.accent).toBe('hsl(200 62% 42%)');
  });

  it('gives the material theme the shared shell tokens tinted by the tenant accent', () => {
    expect(createThemeForMode('material', 200).palette.taskoid.accentInk).toBe('hsl(200 70% 28%)');
    expect(createThemeForMode('material').palette.taskoid.accent).toBe('#1976d2');
  });
});

describe('createAppTheme', () => {
  it('defaults to the warm accent hue and paper palette', () => {
    const theme = createAppTheme();

    expect(theme.palette.primary.main).toBe('hsl(24 62% 42%)');
    expect(theme.palette.background.default).toBe('#f6f2ea');
  });
});

describe('createRootTheme', () => {
  it('builds every mode as a CSS-variables theme so the root provider never changes type', () => {
    for (const mode of THEME_MODES) {
      expect(createRootTheme(mode).colorSchemes.light).toBeDefined();
    }
    expect(createRootTheme('logbook').colorSchemes.light?.palette.background.default).toBe('#f6f2ea');
    expect(createRootTheme('logbook').colorSchemes.dark).toBeUndefined();
    expect(createRootTheme('material').colorSchemes.light?.palette.primary.main).toBe(createTheme().palette.primary.main);
  });
});
