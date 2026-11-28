import { useState, type ReactNode } from 'react';
import { Divider, ListSubheader, Menu, MenuItem } from '@mui/material';
import { styled } from '@mui/material/styles';
import { ChevronDown, LogOut } from 'lucide-react';

import { ThemeSwitcher } from '../ui/ThemeSwitcher.js';
import { tk } from '../../theme/taskoid-theme.js';

const Trigger = styled('button')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  height: 36,
  padding: '0 8px 0 6px',
  border: 'none',
  borderRadius: 6,
  background: 'none',
  cursor: 'pointer',
  font: 'inherit',
  ...theme.typography.body1,
  fontWeight: 600,
  color: tk(theme).text.primary,
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '& .taskoid-ws-chevron': { color: tk(theme).text.tertiary, flex: 'none' },
}));

const Name = styled('span')({ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' });

export const WorkspaceAvatar = styled('span', { shouldForwardProp: (prop) => prop !== 'hue' })<{ hue: number }>(
  ({ hue }) => ({
    width: 24,
    height: 24,
    flex: 'none',
    display: 'grid',
    placeItems: 'center',
    borderRadius: 6,
    fontSize: '12px',
    lineHeight: 1,
    fontWeight: 600,
    color: '#ffffff',
    backgroundColor: `hsl(${hue} 42% 52%)`,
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

const AppearanceBox = styled('div')({ padding: '4px 8px 8px' });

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
}

export const WorkspaceMenu = ({ name, hue, email, renderItems, onSignOut, signingOut }: WorkspaceMenuProps) => {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);

  return (
    <>
      <Trigger
        type="button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label="Switch tenant"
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
        open={anchor !== null}
        onClose={close}
        slotProps={{ paper: { sx: { width: 340 } } }}
      >
        <Subheader>Workspaces</Subheader>
        {renderItems(close)}
        <Divider />
        <Subheader>Appearance</Subheader>
        <AppearanceBox>
          <ThemeSwitcher />
        </AppearanceBox>
        <Divider />
        {email === null ? null : <Account>{email}</Account>}
        <MenuItem disabled={signingOut} onClick={onSignOut}>
          <LogOut size={16} strokeWidth={1.6} aria-hidden />
          Sign out
        </MenuItem>
      </Menu>
    </>
  );
};
