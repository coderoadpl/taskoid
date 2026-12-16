import { useI18n } from '../../i18n/locale.js';
import { useState, type ReactNode } from 'react';
import { Divider, ListSubheader, Menu, MenuItem } from '@mui/material';
import { styled } from '@mui/material/styles';
import { ChevronDown, LogOut } from 'lucide-react';

import { AppearanceChoiceLabel, useAppearanceControls } from '../ui/ThemeSwitcher.js';
import { tk } from '../../theme/taskoid-theme.js';

const Trigger = styled('button')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  height: 42,
  width: '100%',
  padding: '0 8px 0 6px',
  border: 'none',
  borderRadius: 6,
  background: 'none',
  cursor: 'pointer',
  font: 'inherit',
  ...theme.typography.body1,
  fontWeight: 600,
  color: tk(theme).text.primary,
  '&:hover, &[aria-expanded="true"]': { backgroundColor: tk(theme).bg.hoverStrong },
  '& .taskoid-ws-chevron': { marginLeft: 'auto', color: tk(theme).text.tertiary, flex: 'none' },
}));

const Name = styled('span')({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });

export const WorkspaceAvatar = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: number }>(
  ({ theme, hue }) => ({
    boxShadow: tk(theme).shadow.card,
    width: 30,
    height: 30,
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    borderRadius: 9,
    fontSize: '12px',
    lineHeight: 1,
    fontWeight: 600,
    color: tk(theme).onAccent,
    backgroundColor: `hsl(${hue} 42% ${tk(theme).workspaceLightness})`,
  }),
);

const Subheader = styled(ListSubheader)(({ theme }) => ({
  ...theme.typography.caption,
  fontWeight: 600,
  lineHeight: '28px',
  padding: '0 8px',
  backgroundColor: 'transparent',
  color: tk(theme).text.tertiary,
}));

const AppearanceRow = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '52px minmax(0, 1fr)',
  alignItems: 'center',
  justifyItems: 'start',
  columnGap: 8,
  padding: '4px 8px',
  ...theme.typography.body2,
  fontWeight: 500,
}));

const Segments = styled('div')(({ theme }) => ({
  display: 'inline-flex',
  flexWrap: 'wrap',
  maxWidth: '100%',
  gap: 2,
  padding: 2,
  borderRadius: 8,
  backgroundColor: tk(theme).bg.hover,
}));

const Segment = styled(MenuItem)(({ theme }) => ({
  minHeight: 28,
  height: 28,
  [theme.breakpoints.up('sm')]: { minHeight: 28 },
  padding: '0 6px',
  gap: 6,
  fontWeight: 500,
  color: tk(theme).text.secondary,
  '&:hover': { color: tk(theme).text.primary },
  '&[aria-checked="true"], &[aria-checked="true"]:hover': {
    backgroundColor: tk(theme).bg.raised,
    color: tk(theme).text.primary,
    boxShadow: tk(theme).shadow.s1,
  },
}));

const AppearanceItems = () => {
  const controls = useAppearanceControls();
  return (
    <>
      {controls.map(({ id, label, options }) => (
        <AppearanceRow key={id}>
          <span>{label}</span>
          <Segments role="group" aria-label={label}>
            {options.map((option) => (
              <Segment key={option.id} role="menuitemradio" aria-checked={option.selected}
                disabled={'disabled' in option && option.disabled === true} onClick={option.pick}>
                <AppearanceChoiceLabel {...option} />
              </Segment>
            ))}
          </Segments>
        </AppearanceRow>
      ))}
    </>
  );
};

const Account = styled('div')(({ theme }) => ({
  ...theme.typography.caption,
  padding: '4px 8px',
  color: tk(theme).text.tertiary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
}));

interface WorkspaceMenuProps {
  name: string;
  hue: number;
  email: string | null;
  renderItems: (close: () => void) => ReactNode;
  onSignOut: () => void;
  signingOut: boolean;
  /** The menu opens only once `renderItems` has its final rows, so no choice moves under a pointer that is pressing it. */
  ready?: boolean;
}

export const WorkspaceMenu = ({ name, hue, email, renderItems, onSignOut, signingOut, ready = true }: WorkspaceMenuProps) => {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);
  const open = anchor !== null && ready;

  return (
    <>
      <Trigger
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={t('switchTenant')}
        onClick={(event) => setAnchor(event.currentTarget)}
      >
        <WorkspaceAvatar hue={hue} aria-hidden>
          {name.slice(0, 1).toUpperCase()}
        </WorkspaceAvatar>
        <Name>{name}</Name>
        <ChevronDown className="taskoid-ws-chevron" size={14} strokeWidth={1.6} aria-hidden />
      </Trigger>
      <Menu
        anchorEl={anchor}
        open={open}
        onClose={close}
        slotProps={{ paper: { sx: { width: 340 } } }}
      >
        <Subheader>{t('workspaces')}</Subheader>
        {renderItems(close)}
        <Divider />
        <Subheader>{t('appearance')}</Subheader>
        <AppearanceItems />
        <Divider />
        {email === null ? null : <Account>{email}</Account>}
        <MenuItem disabled={signingOut} onClick={onSignOut}>
          <LogOut size={16} strokeWidth={1.6} aria-hidden />
          {t('signOutMenu')}
        </MenuItem>
      </Menu>
    </>
  );
};
