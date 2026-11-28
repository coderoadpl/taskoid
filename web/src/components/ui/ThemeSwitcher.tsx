import { ToggleButton, ToggleButtonGroup } from '@mui/material';
import { styled } from '@mui/material/styles';
import { Monitor, Moon, Sun } from 'lucide-react';

import { COLOR_SCHEMES, useThemeMode, type ColorScheme } from '../../theme-mode.js';
import { THEME_MODES, type ThemeMode } from '../../theme.js';

const Root = styled('div')({
  display: 'grid',
  gridTemplateColumns: 'auto 1fr',
  alignItems: 'center',
  justifyItems: 'start',
  gap: '8px 12px',
});

const Label = styled('span')(({ theme }) => ({ ...theme.typography.body2, fontWeight: 500 }));

export const MODE_LABELS: Record<ThemeMode, string> = { taskoid: 'Taskoid', logbook: 'Logbook', material: 'Material' };
export const SCHEME_LABELS: Record<ColorScheme, string> = { system: 'System', light: 'Light', dark: 'Dark' };
export const SCHEME_ICONS = { system: Monitor, light: Sun, dark: Moon } satisfies Record<ColorScheme, unknown>;

const isMode = (value: unknown): value is ThemeMode => THEME_MODES.some((mode) => mode === value);
const isScheme = (value: unknown): value is ColorScheme => COLOR_SCHEMES.some((scheme) => scheme === value);

export const ThemeSwitcher = () => {
  const { mode, setMode, scheme, setScheme } = useThemeMode();
  const schemeAvailable = mode === 'taskoid';

  return (
    <Root>
      <Label>Theme</Label>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={mode}
        onChange={(_event, value: unknown) => {
          if (isMode(value)) setMode(value);
        }}
        aria-label="theme"
      >
        {THEME_MODES.map((option) => (
          <ToggleButton key={option} value={option}>
            {MODE_LABELS[option]}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      <Label>Color</Label>
      <ToggleButtonGroup
        size="small"
        exclusive
        value={schemeAvailable ? scheme : 'light'}
        disabled={!schemeAvailable}
        onChange={(_event, value: unknown) => {
          if (isScheme(value)) setScheme(value);
        }}
        aria-label="color scheme"
      >
        {COLOR_SCHEMES.map((option) => {
          const Icon = SCHEME_ICONS[option];
          return (
            <ToggleButton key={option} value={option}>
              <Icon size={15} strokeWidth={1.6} aria-hidden />
              {SCHEME_LABELS[option]}
            </ToggleButton>
          );
        })}
      </ToggleButtonGroup>
    </Root>
  );
};
