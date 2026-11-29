import { useId, useState, type ReactNode } from 'react';
import { Divider, ListSubheader, Menu, MenuItem } from '@mui/material';
import { styled } from '@mui/material/styles';
import { ChevronDown, LogOut } from 'lucide-react';

import { MODE_LABELS, SCHEME_ICONS, SCHEME_LABELS } from '../ui/ThemeSwitcher.js';
import { COLOR_SCHEMES, useThemeMode } from '../../theme-mode.js';
import { THEME_MODES } from '../../theme.js';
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

const AppearanceRow = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '48px auto',
  alignItems: 'center',
  justifyItems: 'start',
  columnGap: 8,
  padding: '4px 8px',
  ...theme.typography.body2,
  fontWeight: 500,
}));

const Segments = styled('div')(({ theme }) => ({
  display: 'inline-flex',
  gap: 2,
  padding: 2,
  borderRadius: 8,
  backgroundColor: tk(theme).bg.hover,
}));

const Segment = styled(MenuItem)(({ theme }) => ({
  minHeight: 28,
  height: 28,
  [theme.breakpoints.up('sm')]: { minHeight: 28 },
  padding: '0 10px',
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
  const { mode, setMode, scheme, setScheme } = useThemeMode();
  const schemeAvailable = mode === 'taskoid';
  const activeScheme = schemeAvailable ? scheme : 'light';
  const themeLabel = useId();
  const colorLabel = useId();

  return (
    <>
      <AppearanceRow>
        <span id={themeLabel}>Theme</span>
        <Segments role="group" aria-labelledby={themeLabel}>
          {THEME_MODES.map((option) => (
            <Segment
              key={option}
              role="menuitemradio"
              aria-checked={mode === option}
              onClick={() => setMode(option)}
            >
              {MODE_LABELS[option]}
            </Segment>
          ))}
        </Segments>
      </AppearanceRow>
      <AppearanceRow>
        <span id={colorLabel}>Color</span>
        <Segments role="group" aria-labelledby={colorLabel}>
          {COLOR_SCHEMES.map((option) => {
            const Icon = SCHEME_ICONS[option];
            return (
              <Segment
                key={option}
                role="menuitemradio"
                aria-checked={activeScheme === option}
                disabled={!schemeAvailable}
                onClick={() => setScheme(option)}
              >
                <Icon size={15} strokeWidth={1.6} aria-hidden />
                {SCHEME_LABELS[option]}
              </Segment>
            );
          })}
        </Segments>
      </AppearanceRow>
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
        <AppearanceItems />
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
