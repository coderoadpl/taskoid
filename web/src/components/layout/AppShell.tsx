import { useI18n } from '../../i18n/locale.js';
import { useState, type MouseEvent, type ReactNode } from 'react';
import { Box, Drawer, GlobalStyles, IconButton, useMediaQuery } from '@mui/material';
import { styled, useTheme } from '@mui/material/styles';
import { Menu as MenuIcon } from 'lucide-react';

import { MobileDisplay } from './MobileDisplay.js';
import { StatusView, type PageState } from './StatusView.js';
import { tk } from '../../theme/taskoid-theme.js';

const SIDEBAR_WIDTH = 280;

const SidebarDrawer = styled(Drawer)(({ theme }) => ({
  '& .MuiDrawer-paper': {
    width: SIDEBAR_WIDTH,
    boxSizing: 'border-box',
    overflow: 'hidden',
    padding: '0 15px 12px',
    borderRight: `1px solid ${tk(theme).border}`,
    borderRadius: 0,
    backgroundColor: tk(theme).bg.sidebar,
    boxShadow: 'none',
  },
}));

const MobileBar = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  height: 52,
  padding: '0 8px',
  flex: 'none',
  borderBottom: `1px solid ${tk(theme).divider}`,
  backgroundColor: tk(theme).bg.sidebar,
  [theme.breakpoints.up('md')]: { display: 'none' },
}));

// Fixed-position overlays outside the shell (the refresh toast) center on the
// main region through this variable instead of the viewport.
const SIDEBAR_WIDTH_VARIABLE = (
  <GlobalStyles
    styles={(theme) => ({
      [theme.breakpoints.up('md')]: { ':root': { '--taskoid-sidebar-width': `${SIDEBAR_WIDTH}px` } },
    })}
  />
);

const DesktopOnly = styled('div')(({ theme }) => ({
  [theme.breakpoints.down('md')]: { display: 'none' },
}));

interface AppShellProps {
  sidebar: ReactNode;
  topBar: ReactNode;
  location: string;
  fab?: ReactNode;
  state?: PageState;
  aside?: ReactNode;
  children?: ReactNode;
}

const isLinkClick = (event: MouseEvent) => event.target instanceof Element && event.target.closest('a[href], [data-closes-drawer]') !== null;

// The temporary drawer is open only for the location it was opened on, so a
// navigation closes it without the layout reading the router; a link click
// closes it too, because a link to the current location changes nothing.
export const AppShell = ({ sidebar, topBar, location, fab, state, aside, children }: AppShellProps) => {
  const { t } = useI18n();
  const [openAt, setOpenAt] = useState<string | null>(null);
  const isDesktop = useMediaQuery(useTheme().breakpoints.up('md'), { noSsr: true });

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      {SIDEBAR_WIDTH_VARIABLE}
      <SidebarDrawer
        variant="permanent"
        sx={{ display: { xs: 'none', md: 'block' }, width: SIDEBAR_WIDTH, flexShrink: 0 }}
      >
        {sidebar}
      </SidebarDrawer>
      <SidebarDrawer
        variant="temporary"
        open={!isDesktop && openAt === location}
        onClose={() => setOpenAt(null)}
        onClick={(event) => {
          if (isLinkClick(event)) setOpenAt(null);
        }}
        sx={{ display: { xs: 'block', md: 'none' } }}
      >
        {sidebar}
      </SidebarDrawer>
      <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <MobileBar>
          <IconButton aria-label={t('openSidebar')} onClick={() => setOpenAt(location)}>
            <MenuIcon size={18} strokeWidth={1.6} aria-hidden />
          </IconButton>
          {state === undefined ? <MobileDisplay /> : null}
        </MobileBar>
        <DesktopOnly>{topBar}</DesktopOnly>
        <Box component="main" data-focus-region="main" sx={{ flex: 1, minWidth: 0 }}>
          {state === undefined ? (
            children
          ) : (
            <Box data-testid="app-shell-status" sx={{ maxWidth: 800, mx: 'auto', px: { xs: 2, md: 5 }, py: 6 }}>
              <StatusView state={state} />
            </Box>
          )}
        </Box>
      </Box>
      {aside}
      {fab}
    </Box>
  );
};
