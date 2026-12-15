import { useI18n } from '../../i18n/locale.js';
import type { ComponentPropsWithRef, ReactNode } from 'react';
import { styled, type CSSObject, type Theme } from '@mui/material/styles';
import { ChevronDown, ChevronRight, Diamond, Plus } from 'lucide-react';

import { BuildStamp } from '../ui/BuildStamp.js';
import { tk } from '../../theme/taskoid-theme.js';

const Root = styled('div')({
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  height: '100%',
  minHeight: 0,
});

const Header = styled('div')({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  height: 56,
  paddingLeft: 2,
  flex: 'none',
});

const Nav = styled('nav')({ display: 'flex', flexDirection: 'column', gap: 1 });

const ScrollableNav = styled(Nav)({
  flex: '1 1 auto',
  minHeight: 0,
  overflowY: 'auto',
  scrollbarWidth: 'thin',
  '& > *': { flexShrink: 0 },
});

const Footer = styled('div')({
  flex: 'none',
  marginTop: 'auto',
  paddingTop: 12,
  display: 'flex',
  flexDirection: 'column',
  gap: 1,
});

const Stamp = styled('div')({ padding: '8px 8px 0' });

interface SidebarProps {
  header: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}

export const Sidebar = ({ header, children, footer }: SidebarProps) => {
  const { t } = useI18n();
  return (
    <Root data-focus-region="sidebar">
      <Header>{header}</Header>
      <ScrollableNav aria-label={t('mainNav')}>{children}</ScrollableNav>
      <Footer>
        <Nav aria-label={t('workspaceNav')}>{footer}</Nav>
        <Stamp>
          <BuildStamp />
        </Stamp>
      </Footer>
    </Root>
  );
};

const itemStyle = (theme: Theme): CSSObject => ({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  height: 34,
  padding: '0 8px',
  borderRadius: 6,
  ...theme.typography.body1,
  color: tk(theme).text.primary,
  textDecoration: 'none',
  whiteSpace: 'nowrap',
  transition: `background-color ${theme.transitions.duration.shortest}ms`,
  '& .taskoid-nav-icon': { display: 'inline-flex', color: tk(theme).text.secondary, flex: 'none' },
  '& .taskoid-nav-label': { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 },
  '& .taskoid-nav-count': {
    marginLeft: 'auto',
    ...theme.typography.caption,
    fontWeight: 500,
    color: tk(theme).text.tertiary,
    fontVariantNumeric: 'tabular-nums',
  },
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
  '&[data-variant="nav"][aria-current="page"]': {
    backgroundColor: tk(theme).bg.selected,
    color: tk(theme).accentInk,
    fontWeight: 600,
    '&::before': {
      content: '""', position: 'absolute', left: 0, top: 8, bottom: 8,
      width: 3, borderRadius: 2, backgroundColor: tk(theme).accent,
    },
    '& .taskoid-nav-icon, & .taskoid-nav-count': { color: tk(theme).accentInk },
  },
  '&[data-variant="add"]': {
    color: tk(theme).accentInk,
    fontWeight: 600,
  },
});

const ItemRoot = styled('a')(({ theme }) => itemStyle(theme));

const ActionRoot = styled('button')(({ theme }) => ({
  ...itemStyle(theme),
  width: '100%',
  border: 0,
  background: 'none',
  cursor: 'pointer',
  fontFamily: 'inherit',
  textAlign: 'left',
}));

const PlusDot = styled('span')(({ theme }) => ({
  width: 22,
  height: 22,
  margin: '0 -2px',
  flex: 'none',
  display: 'grid',
  placeItems: 'center',
  borderRadius: '50%',
  backgroundColor: tk(theme).accent,
  color: tk(theme).onAccent,
}));

interface SidebarItemProps extends ComponentPropsWithRef<'a'> {
  icon?: ReactNode;
  label: ReactNode;
  count?: ReactNode;
}

/** A plain anchor, so the shell can wrap it with the router's `createLink` (layout may not import the router). */
export const SidebarItem = ({ icon, label, count, ...anchor }: SidebarItemProps) => (
  <ItemRoot {...anchor} data-variant="nav">
    <span className="taskoid-nav-icon">{icon}</span>
    <span className="taskoid-nav-label">{label}</span>
    {count === undefined ? null : <span className="taskoid-nav-count">{count}</span>}
  </ItemRoot>
);

/** An action, not a page: it opens quick add where the user is and closes the mobile drawer like a link would. */
export const SidebarAddAction = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <ActionRoot type="button" data-variant="add" data-closes-drawer onClick={onClick}>
    <PlusDot>
      <Plus size={14} strokeWidth={2.2} aria-hidden />
    </PlusDot>
    <span className="taskoid-nav-label">{label}</span>
  </ActionRoot>
);

interface EpicsEntryProps extends Omit<ComponentPropsWithRef<'a'>, 'children'> {
  openCount?: number | undefined;
}

/** A plain anchor like `SidebarItem`, so the shell wraps it with the router's `createLink`. */
export const EpicsEntry = ({ openCount, ...anchor }: EpicsEntryProps) => {
  const { t, f } = useI18n();
  return (
    <SidebarItem
      {...anchor}
      icon={<Diamond size={18} strokeWidth={1.6} aria-hidden />}
      label={t('epics')}
      {...(openCount === undefined ? {} : { count: <span aria-label={f.openEpicCount(openCount)}>{openCount}</span> })}
    />
  );
};

const SectionRoot = styled('section')({ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 1 });

const SectionHeading = styled('button')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  width: '100%',
  minHeight: 32,
  padding: '0 8px',
  ...theme.typography.caption,
  fontWeight: 600,
  letterSpacing: '0.025em',
  color: tk(theme).text.secondary,
  background: 'none',
  border: 0,
  borderRadius: 6,
  cursor: 'pointer',
  '&:hover': { backgroundColor: tk(theme).bg.hover },
  '&:focus-visible': { outline: `2px solid ${tk(theme).accent}`, outlineOffset: -2 },
}));

export const SidebarSection = ({ label, expanded, onToggle, children }: { label: string; expanded: boolean; onToggle: () => void; children: ReactNode }) => {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <SectionRoot>
      <SectionHeading type="button" aria-expanded={expanded} onClick={onToggle}>
        {label}
        <Chevron size={16} strokeWidth={1.6} aria-hidden />
      </SectionHeading>
      {expanded ? children : null}
    </SectionRoot>
  );
};
