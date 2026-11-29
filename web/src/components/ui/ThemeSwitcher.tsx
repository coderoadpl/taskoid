import { Fragment } from 'react';
import { ToggleButton, ToggleButtonGroup } from '@mui/material';
import { styled } from '@mui/material/styles';
import { Monitor, Moon, Sun, type LucideIcon } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import type { Message } from '../../lib/copy.js';
import { COLOR_SCHEMES, DENSITIES, useThemeMode, type ColorScheme } from '../../theme-mode.js';
import { THEME_MODES, type ThemeMode } from '../../theme.js';

const Root = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: 'max-content minmax(0, 1fr)',
  alignItems: 'center',
  justifyItems: 'start',
  gap: '8px 12px',
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: 'minmax(0, 1fr)' },
}));
const Label = styled('span')(({ theme }) => ({ ...theme.typography.body2, fontWeight: 500 }));
const Group = styled(ToggleButtonGroup)({ flexWrap: 'wrap', maxWidth: '100%' });

const modeLabels = { taskoid: 'modeTaskoid', logbook: 'modeLogbook', material: 'modeMaterial' } satisfies Record<ThemeMode, Message>;
const schemeIcons = { system: Monitor, light: Sun, dark: Moon } satisfies Record<ColorScheme, LucideIcon>;

export const useAppearanceControls = () => {
  const { t, locale, setLocale } = useI18n();
  const { mode, setMode, scheme, setScheme, density, setDensity } = useThemeMode();
  return [
    {
      id: 'theme', label: t('theme'), ariaLabel: t('themeGroup'),
      options: THEME_MODES.map((id) => ({ id, label: t(modeLabels[id]), selected: id === mode, pick: () => setMode(id) })),
    },
    {
      id: 'color', label: t('color'), ariaLabel: t('colorScheme'),
      options: COLOR_SCHEMES.map((id) => ({
        id, label: t(id), selected: id === (mode === 'taskoid' ? scheme : 'light'), disabled: mode !== 'taskoid',
        pick: () => setScheme(id), Icon: schemeIcons[id],
      })),
    },
    {
      id: 'density', label: t('density'), ariaLabel: t('density'),
      options: DENSITIES.map((id) => ({ id, label: t(id), selected: id === density, pick: () => setDensity(id) })),
    },
    {
      id: 'language', label: t('language'), ariaLabel: t('language'),
      options: (['en', 'pl'] as const).map((id) => ({
        id, label: t(id === 'en' ? 'english' : 'polish'), selected: id === locale, pick: () => setLocale(id),
      })),
    },
  ] satisfies { id: string; label: string; ariaLabel: string; options: AppearanceOption[] }[];
};

interface AppearanceOption {
  id: string;
  label: string;
  selected: boolean;
  pick: () => void;
  disabled?: boolean;
  Icon?: LucideIcon;
}

export const AppearanceChoiceLabel = ({ label, Icon }: Pick<AppearanceOption, 'label' | 'Icon'>) => (
  <>
    {Icon === undefined ? null : <Icon size={15} strokeWidth={1.6} aria-hidden />}
    {label}
  </>
);

export const ThemeSwitcher = () => {
  const controls = useAppearanceControls();
  return (
    <Root>
      {controls.map(({ id, label, ariaLabel, options }) => (
        <Fragment key={id}>
          <Label>{label}</Label>
          <Group size="small" exclusive value={options.find((option) => option.selected)?.id} aria-label={ariaLabel}>
            {options.map((option: AppearanceOption) => (
              <ToggleButton key={option.id} value={option.id} disabled={option.disabled ?? false} onClick={option.pick}>
                <AppearanceChoiceLabel {...option} />
              </ToggleButton>
            ))}
          </Group>
        </Fragment>
      ))}
    </Root>
  );
};
