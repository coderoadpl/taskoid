import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ThemeProvider, useColorScheme } from '@mui/material';
import { z } from 'zod';

import { createRootTheme, THEME_MODES, type ThemeMode } from './theme.js';

export const COLOR_SCHEMES = ['system', 'light', 'dark'] as const;
export type ColorScheme = (typeof COLOR_SCHEMES)[number];

export const THEME_STORAGE_KEY = 'taskoid-theme';

const preferenceSchema = z.object({
  mode: z.enum(THEME_MODES).catch('taskoid'),
  scheme: z.enum(COLOR_SCHEMES).catch('system'),
});
type ThemePreference = z.infer<typeof preferenceSchema>;

const DEFAULT_PREFERENCE: ThemePreference = { mode: 'taskoid', scheme: 'system' };

interface ThemeModeValue extends ThemePreference {
  setMode: (mode: ThemeMode) => void;
  setScheme: (scheme: ColorScheme) => void;
}

const ThemeModeContext = createContext<ThemeModeValue>({
  ...DEFAULT_PREFERENCE,
  setMode: () => undefined,
  setScheme: () => undefined,
});

export const useThemeMode = () => useContext(ThemeModeContext);

const loadPreference = (): ThemePreference => {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === null) return DEFAULT_PREFERENCE;
    const parsed = preferenceSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : DEFAULT_PREFERENCE;
  } catch {
    return DEFAULT_PREFERENCE;
  }
};

// Written only from an explicit choice: persisting on mount would freeze every
// visitor on today's default and hide any later change of the default.
const savePreference = (preference: ThemePreference) => {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(preference));
  } catch {
    // private mode etc. — the choice just won't persist
  }
};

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
      savePreference(next);
      setPreference(next);
    };
    return {
      ...preference,
      setMode: (mode) => update({ ...preference, mode }),
      setScheme: (scheme) => update({ ...preference, scheme }),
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
