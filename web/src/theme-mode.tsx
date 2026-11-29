import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ThemeProvider, useColorScheme } from '@mui/material';
import { z } from 'zod';

import { readBrowserPreference, writeBrowserPreference } from './lib/browser-storage.js';
import { createRootTheme, THEME_MODES, type ThemeMode } from './theme.js';

export const COLOR_SCHEMES = ['system', 'light', 'dark'] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

export const DENSITIES = ['comfortable', 'compact'] as const;
type Density = (typeof DENSITIES)[number];

export const THEME_STORAGE_KEY = 'taskoid-theme';

const preferenceSchema = z.object({
  mode: z.enum(THEME_MODES).catch('taskoid'),
  scheme: z.enum(COLOR_SCHEMES).catch('system'),
  density: z.enum(DENSITIES).catch('comfortable'),
});
type ThemePreference = z.infer<typeof preferenceSchema>;

const DEFAULT_PREFERENCE: ThemePreference = { mode: 'taskoid', scheme: 'system', density: 'comfortable' };

interface ThemeModeValue extends ThemePreference {
  setMode: (mode: ThemeMode) => void;
  setScheme: (scheme: ColorScheme) => void;
  setDensity: (density: Density) => void;
}

const ThemeModeContext = createContext<ThemeModeValue>({
  ...DEFAULT_PREFERENCE,
  setMode: () => undefined,
  setScheme: () => undefined,
  setDensity: () => undefined,
});

export const useThemeMode = () => useContext(ThemeModeContext);

const loadPreference = (): ThemePreference =>
  preferenceSchema.safeParse(readBrowserPreference(THEME_STORAGE_KEY)).data ?? DEFAULT_PREFERENCE;

const SchemeSync = ({ scheme }: { scheme: ColorScheme }) => {
  const { setMode } = useColorScheme();
  useEffect(() => {
    setMode(scheme);
  }, [scheme, setMode]);
  return null;
};

export const ThemeModeProvider = ({ children }: { children: ReactNode }) => {
  const [preference, setPreference] = useState<ThemePreference>(loadPreference);

  const value = useMemo<ThemeModeValue>(() => {
    const update = (next: ThemePreference) => {
      writeBrowserPreference(THEME_STORAGE_KEY, next);
      setPreference(next);
    };
    return {
      ...preference,
      setMode: (mode) => update({ ...preference, mode }),
      setScheme: (scheme) => update({ ...preference, scheme }),
      setDensity: (density) => update({ ...preference, density }),
    };
  }, [preference]);
  const theme = useMemo(() => createRootTheme(preference.mode), [preference.mode]);
  const scheme = preference.mode === 'taskoid' ? preference.scheme : 'light';

  return (
    <ThemeModeContext value={value}>
      <ThemeProvider theme={theme} defaultMode={scheme} storageManager={null}>
        <SchemeSync scheme={scheme} />
        {children}
      </ThemeProvider>
    </ThemeModeContext>
  );
};
