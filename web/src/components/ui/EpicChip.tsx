import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, type Hue } from '../../theme/taskoid-tokens.js';

const ChipRoot = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: Hue }>(({ theme, hue }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 20,
  padding: '0 7px 0 6px',
  borderRadius: 6,
  fontSize: '12px',
  lineHeight: '18px',
  fontWeight: 500,
  whiteSpace: 'nowrap',
  color: tk(theme).hue[hue],
  backgroundColor: `color-mix(in srgb, ${tk(theme).hue[hue]} ${tk(theme).tint}, transparent)`,
  '&::before': {
    content: '""',
    width: 7,
    height: 7,
    flex: 'none',
    borderRadius: 1.5,
    transform: 'rotate(45deg)',
    backgroundColor: 'currentColor',
  },
}));

export interface EpicRef {
  name: string;
  color: string;
}

/** Renders nothing until the epics resource exists (spec §10): callers pass `epic` once they have one. */
export const EpicChip = ({ epic }: { epic?: EpicRef | null }) =>
  epic ? <ChipRoot hue={hueOf(epic.color)}>{epic.name}</ChipRoot> : null;
