import { styled } from '@mui/material/styles';

import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';
import { HUES, hueOf, type Hue } from '../../theme/taskoid-tokens.js';

const Group = styled('div')({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4 });

const Swatch = styled('button', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: Hue }>(({ theme, hue }) => ({
  width: 24,
  height: 24,
  padding: 0,
  display: 'grid',
  placeItems: 'center',
  border: 'none',
  borderRadius: 6,
  background: 'none',
  cursor: 'pointer',
  '&::before': {
    content: '""',
    width: 12,
    height: 12,
    borderRadius: 2.5,
    transform: 'rotate(45deg)',
    backgroundColor: tk(theme).hue[hue],
  },
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&[aria-checked="true"]': { boxShadow: `inset 0 0 0 1.5px ${tk(theme).hue[hue]}` },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 1 },
}));

interface HuePickerProps {
  label: string;
  value: string;
  onChange: (hue: Hue) => void;
}

export const HuePicker = ({ label, value, onChange }: HuePickerProps) => {
  const { f } = useI18n();
  const current = hueOf(value);
  return (
    <Group role="radiogroup" aria-label={label}>
      {HUES.map((hue) => (
        <Swatch
          key={hue}
          type="button"
          role="radio"
          hue={hue}
          aria-checked={hue === current}
          aria-label={f.hueName(hue)}
          title={f.hueName(hue)}
          onClick={() => onChange(hue)}
        />
      ))}
    </Group>
  );
};
