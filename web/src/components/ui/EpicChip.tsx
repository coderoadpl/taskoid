import type { ComponentPropsWithRef } from 'react';
import { styled, type Theme } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, type Hue } from '../../theme/taskoid-tokens.js';

const chipStyle = (theme: Theme, hue: Hue) => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  height: 20,
  maxWidth: '100%',
  padding: '0 7px 0 6px',
  borderRadius: 999,
  fontSize: '12px',
  lineHeight: '18px',
  fontWeight: 500,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  color: tk(theme).hue[hue],
  backgroundColor: `color-mix(in srgb, ${tk(theme).hue[hue]} ${tk(theme).tint}, ${tk(theme).bg.raised})`,
  boxShadow: `inset 0 0 0 1px color-mix(in srgb, currentColor ${tk(theme).tint}, transparent)`,
  textDecoration: 'none',
  '&::before': {
    content: '""',
    width: 7,
    height: 7,
    flex: 'none',
    borderRadius: 1.5,
    transform: 'rotate(45deg)',
    backgroundColor: 'currentColor',
  },
});

const hueProp = { shouldForwardProp: (prop: PropertyKey) => prop !== 'hue' };

const ChipRoot = styled('span', hueProp)<{ hue: Hue }>(({ theme, hue }) => chipStyle(theme, hue));

const ChipAnchor = styled('a', hueProp)<{ hue: Hue }>(({ theme, hue }) => ({
  ...chipStyle(theme, hue),
  '&:hover': { boxShadow: 'inset 0 0 0 1px color-mix(in srgb, currentColor 40%, transparent)' },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: 1 },
}));

export interface EpicRef {
  name: string;
  color: string;
}

export const EpicChip = ({ epic }: { epic?: EpicRef | null }) =>
  epic ? <ChipRoot hue={hueOf(epic.color)}>{epic.name}</ChipRoot> : null;

/** A plain anchor, so a feature can wrap it with the router's `createLink` (ui may not import the router). */
export const EpicChipLink = ({ epic, ...anchor }: { epic: EpicRef } & ComponentPropsWithRef<'a'>) => (
  <ChipAnchor {...anchor} hue={hueOf(epic.color)}>
    {epic.name}
  </ChipAnchor>
);
