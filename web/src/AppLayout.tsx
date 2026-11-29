import { useEffect, useMemo } from 'react';
import { Box, Button, Divider, Fab, Link, MenuItem, Stack, ThemeProvider, Typography } from '@mui/material';
import { styled, type Theme } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLink, Link as RouterLink, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { Columns3, ListTodo, NotebookPen, Plus, Settings, SquareKanban, Users } from 'lucide-react';

import { ApiError } from '@taskoid/client';

import { actions } from './api.js';
import { AppShell } from './components/layout/AppShell.js';
import { BrandSplash } from './components/layout/BrandSplash.js';
import { FocusCard } from './components/layout/FocusCard.js';
import { EpicsEntry, Sidebar, SidebarItem } from './components/layout/Sidebar.js';
import { StatusView, type PageState } from './components/layout/StatusView.js';
import { TopBar } from './components/layout/TopBar.js';
import { WorkspaceAvatar, WorkspaceMenu } from './components/layout/WorkspaceMenu.js';
import { tenantHue, tenantUrl } from './lib/tenant.js';
import { useThemeMode } from './theme-mode.js';
import { createThemeForMode, Wordmark } from './theme.js';
import { tk } from './theme/taskoid-theme.js';
import { EmailVerificationBanner, type Account } from './features/auth/EmailVerificationBanner.js';
import { CreateTenantForm } from './features/settings/CreateTenantForm.js';

const RoleLabel = styled('span')(({ theme }) => ({
  marginLeft: 'auto',
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
}));

const errorCodeOf = (error: unknown): string | null =>
  error instanceof ApiError ? error.appError.code : null;

const useSignOut = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    ...actions.signOut,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      await navigate({ to: '/login' });
    },
  });
};

export const AppLayout = () => {
  const navigate = useNavigate();
  const me = useQuery(actions.me);
  const code = errorCodeOf(me.error);
  const unauthorized = code === 'unauthorized';

  useEffect(() => {
    if (unauthorized) void navigate({ to: '/login' });
  }, [unauthorized, navigate]);

  // Nothing authenticated may render before the session resolves — the shell
  // chrome would advertise the app's navigation to a logged-out visitor.
  if (me.isPending || unauthorized) return <BrandSplash host={window.location.hostname} />;

  const noTenantHere =
    code === 'forbidden' || code === 'workspace_not_found' || (me.data && !me.data.tenant);
  if (noTenantHere) return <Onboarding account={me.data ?? null} />;

  if (me.isError || !me.data) {
    return (
      <Shell
        state={{ kind: 'error', message: me.error?.message ?? 'Something went wrong' }}
      />
    );
  }

  return <Shell tenant={me.data.tenant} account={me.data} />;
};

type Tenant = {
  id: string;
  slug: string;
  name: string;
  staffRole: string | null;
  memberId: string | null;
};

interface ShellProps {
  tenant?: Tenant | null;
  account?: Account | null;
  state?: PageState;
}

const SidebarLink = createLink(SidebarItem);

const keepOuterTheme = (outer: Theme) => outer;

const ICON = { size: 18, strokeWidth: 1.6, 'aria-hidden': true } as const;

const crumbsFor = (pathname: string, workspace: string): string[] =>
  pathname.startsWith('/app/settings/') ? [workspace, 'Settings'] : [workspace];

const Shell = ({ tenant = null, account = null, state }: ShellProps) => {
  const { mode } = useThemeMode();
  const signOut = useSignOut();
  const pathname = useRouterState({ select: (router) => router.location.pathname });
  const slug = tenant?.slug ?? 'app';
  const hue = tenantHue(slug);
  const accentTheme = useMemo(
    () => (mode === 'taskoid' ? keepOuterTheme : createThemeForMode(mode, hue)),
    [mode, hue],
  );
  const workspaceName = tenant?.name ?? 'taskoid';

  const shell = (
    <AppShell
      location={pathname}
      sidebar={
        <Sidebar
          header={
            <WorkspaceMenu
              name={workspaceName}
              hue={hue}
              email={account?.email ?? null}
              signingOut={signOut.isPending}
              onSignOut={() => signOut.mutate()}
              renderItems={(close) => <TenantItems activeSlug={tenant?.slug ?? null} onPick={close} />}
            />
          }
          footer={<SidebarLink to="/app/settings" icon={<Settings {...ICON} />} label="Settings" />}
        >
          <SidebarLink to="/app/tasks" hash="new-task" variant="add" label="Add task" />
          <SidebarLink to="/app/tasks" icon={<ListTodo {...ICON} />} label="Tasks" />
          <SidebarLink
            to="/app"
            activeOptions={{ exact: true }}
            icon={<NotebookPen {...ICON} />}
            label="Ledger"
          />
          <EpicsEntry />
          <SidebarLink to="/app/board" icon={<SquareKanban {...ICON} />} label="Board" />
          <SidebarLink to="/app/team-board" icon={<Columns3 {...ICON} />} label="Team board" />
          {tenant?.staffRole ? (
            <SidebarLink to="/app/members" icon={<Users {...ICON} />} label="Members" />
          ) : null}
        </Sidebar>
      }
      topBar={<TopBar crumbs={crumbsFor(pathname, workspaceName)} />}
      fab={
        <Fab
          component={RouterLink}
          to="/app/tasks"
          hash="new-task"
          aria-label="Add task"
          sx={{ position: 'fixed', right: 16, bottom: 24, display: { xs: 'inline-flex', md: 'none' } }}
        >
          <Plus size={24} strokeWidth={2.2} aria-hidden />
        </Fab>
      }
      {...(state === undefined ? {} : { state })}
    >
      <EmailVerificationBanner account={account} />
      <Outlet />
    </AppShell>
  );

  return <ThemeProvider theme={accentTheme}>{shell}</ThemeProvider>;
};

const TenantItems = ({ activeSlug, onPick }: { activeSlug: string | null; onPick: () => void }) => {
  const tenants = useQuery(actions.tenants);

  return (
    <>
      {tenants.data?.tenants.map((membership) => {
        const url = tenantUrl(membership.tenant.slug);
        return (
          <MenuItem
            key={membership.tenant.id}
            selected={membership.tenant.slug === activeSlug}
            disabled={url === null}
            {...(url === null ? {} : { component: 'a', href: url })}
            onClick={onPick}
          >
            <WorkspaceAvatar hue={tenantHue(membership.tenant.slug)} aria-hidden>
              {membership.tenant.name.slice(0, 1).toUpperCase()}
            </WorkspaceAvatar>
            {membership.tenant.name}
            <RoleLabel>{membership.staffRole}</RoleLabel>
          </MenuItem>
        );
      })}
      <MenuItem component={RouterLink} to="/app/settings" onClick={onPick}>
        <Plus size={16} strokeWidth={1.6} aria-hidden />
        Create or manage tenants
      </MenuItem>
    </>
  );
};

const Onboarding = ({ account }: { account: Account | null }) => {
  const tenants = useQuery(actions.tenants);
  const signOut = useSignOut();
  const canCreateTenant = tenants.data?.canCreateTenant === true;
  const tenantLinks =
    tenants.data && tenants.data.tenants.length > 0 ? (
      <Box sx={{ mb: '1.4rem' }}>
        <Typography variant="overline">your tenants</Typography>
        <Stack useFlexGap spacing="0.4rem" sx={{ mt: '0.4rem' }}>
          {tenants.data.tenants.map((membership) => {
            const url = tenantUrl(membership.tenant.slug);
            return url === null ? (
              <Typography key={membership.tenant.id} variant="body2">
                {membership.tenant.name} — open via the CLI (--tenant {membership.tenant.slug})
              </Typography>
            ) : (
              <Link key={membership.tenant.id} href={url} variant="body2">
                {membership.tenant.name} →
              </Link>
            );
          })}
        </Stack>
        <Divider sx={{ my: '1.2rem' }} />
      </Box>
    ) : undefined;

  return (
    <FocusCard
      header={<Wordmark variant="h1">taskoid</Wordmark>}
      action={
        <Button
          variant="text"
          size="small"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          sign out
        </Button>
      }
    >
      <StatusView
        surface={false}
        state={{
          kind: 'empty',
          title: canCreateTenant
            ? 'no tenant here yet — create one to get started'
            : 'no tenant is available on this host',
          body: tenantLinks,
          action: canCreateTenant ? <CreateTenantForm /> : undefined,
        }}
      />
      <EmailVerificationBanner account={account} />
    </FocusCard>
  );
};
