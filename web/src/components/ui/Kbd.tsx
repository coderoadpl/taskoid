import { styled } from '@mui/material/styles';

import { keyCaps, platformOf, type CapPart, type KeyGlyph, type Platform } from '../../lib/keys.js';
import { tk } from '../../theme/taskoid-theme.js';

const Keys = styled('span')({ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 'auto', paddingLeft: 12, flexShrink: 0 });

const Cap = styled('kbd')(({ theme }) => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 20,
  height: 20,
  padding: '0 5px',
  boxSizing: 'border-box',
  borderRadius: 4,
  backgroundColor: tk(theme).bg.raised,
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}, 0 1px 0 ${tk(theme).border}`,
  color: tk(theme).text.secondary,
  fontFamily: 'inherit',
  fontSize: 11,
  fontWeight: 500,
  lineHeight: 1,
}));

const GLYPH_PATHS: Readonly<Record<KeyGlyph, string>> = {
  enter: 'M10 2.5V6a1.5 1.5 0 0 1-1.5 1.5H2.5M4.5 5.5l-2 2 2 2',
  backspace: 'M4.5 2.5h6v7h-6L1.5 6zM6 4.5l3 3M9 4.5l-3 3',
  command: 'M4.5 4.5h3v3h-3zM4.5 4.5v-1a1 1 0 1 0-1 1zM7.5 4.5v-1a1 1 0 1 1 1 1zM7.5 7.5v1a1 1 0 1 0 1-1zM4.5 7.5v1a1 1 0 1 1-1-1z',
  shift: 'M6 1.5 1.5 6.5h2.5v4h4v-4h2.5z',
  option: 'M1.5 3h2.5l4 6h2.5M7.5 3h3',
  arrowLeft: 'M10.5 6h-9M4.5 3 1.5 6l3 3',
  arrowRight: 'M1.5 6h9M7.5 3l3 3-3 3',
};

const Glyph = ({ glyph, label }: { glyph: KeyGlyph; label: string }) => (
  <svg role="img" aria-label={label} width={11} height={11} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.2} strokeLinecap="round" strokeLinejoin="round">
    <path d={GLYPH_PATHS[glyph]} />
  </svg>
);

const Part = ({ part }: { part: CapPart }) => ('text' in part ? <>{part.text}</> : <Glyph glyph={part.glyph} label={part.label} />);

const detected = platformOf(typeof navigator === 'undefined' ? '' : navigator.userAgent);

export const Kbd = ({ keys, platform = detected }: { keys: readonly string[]; platform?: Platform }) => (
  <Keys data-kbd="">
    {keyCaps(keys, platform).map((cap, index) => <Cap key={index}>{cap.map((part, at) => <Part key={at} part={part} />)}</Cap>)}
  </Keys>
);
