import { useState } from 'react';
import { Divider, IconButton, ListItemText, Menu, MenuItem } from '@mui/material';
import { styled } from '@mui/material/styles';
import { Diamond } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';
import { hueOf, type Hue } from '../../theme/taskoid-tokens.js';

interface EpicOption {
  id: string;
  ref: string;
  name: string;
  color: string;
}

const Mark = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: Hue }>(({ theme, hue }) => ({
  width: 9,
  height: 9,
  marginRight: 12,
  flex: 'none',
  borderRadius: 2,
  transform: 'rotate(45deg)',
  backgroundColor: tk(theme).hue[hue],
}));

const Ref = styled('span')(({ theme }) => ({
  marginLeft: 16,
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
  fontVariantNumeric: 'tabular-nums',
}));

const Empty = styled('p')(({ theme }) => ({
  margin: 0,
  padding: '6px 16px',
  maxWidth: 260,
  ...theme.typography.caption,
  color: tk(theme).text.secondary,
}));

interface EpicMenuProps {
  label: string;
  options: readonly EpicOption[];
  value: string | null;
  disabled?: boolean;
  onPick: (epicId: string | null) => void;
}

export const EpicMenu = ({ label, options, value, disabled = false, onPick }: EpicMenuProps) => {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const pick = (epicId: string | null) => {
    setAnchor(null);
    if (epicId !== value) onPick(epicId);
  };
  return (
    <>
      <IconButton
        size="small"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        disabled={disabled}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <Diamond size={16} strokeWidth={1.8} aria-hidden />
      </IconButton>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {options.length === 0 ? <Empty>{t('noOpenEpics')}</Empty> : null}
        {options.map((option) => (
          <MenuItem key={option.id} selected={option.id === value} onClick={() => pick(option.id)}>
            <Mark hue={hueOf(option.color)} aria-hidden />
            <ListItemText>{option.name}</ListItemText>
            <Ref>{option.ref}</Ref>
          </MenuItem>
        ))}
        {value === null ? null : <Divider />}
        {value === null ? null : <MenuItem onClick={() => pick(null)}>{t('noEpic')}</MenuItem>}
      </Menu>
    </>
  );
};
