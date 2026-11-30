import { styled } from '@mui/material/styles';

import { keyCaps, platformOf } from '../../lib/keys.js';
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
  boxShadow: `inset 0 0 0 1px ${tk(theme).border}`,
  color: tk(theme).text.secondary,
  fontFamily: 'inherit',
  fontSize: 11,
  fontWeight: 500,
  lineHeight: 1,
}));

const platform = platformOf(typeof navigator === 'undefined' ? '' : navigator.userAgent);

export const Kbd = ({ keys }: { keys: readonly string[] }) => (
  <Keys data-kbd="">
    {keyCaps(keys, platform).map((cap, index) => <Cap key={index}>{cap}</Cap>)}
  </Keys>
);
