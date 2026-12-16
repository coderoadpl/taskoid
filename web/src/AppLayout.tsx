import { LocaleProvider, useI18n } from './i18n/locale.js';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Box, Button, Divider, Fab, Link, MenuItem, Stack, ThemeProvider, Typography } from '@mui/material';
import { styled, type Theme } from '@mui/material/styles';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createLink, Link as RouterLink, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import { ArrowRight, Calendar, CalendarDays, ChartGantt, Columns3, Inbox, LayoutDashboard, ListTodo, NotebookPen, Plus, Settings, SquareKanban, Users } from 'lucide-react';

import { ApiError } from '@taskoid/client';
import { z } from 'zod';

import { actions } from './api.js';
import { AppShell } from './components/layout/AppShell.js';
import { ProjectsNav } from './components/layout/ProjectsNav.js';
import { errorMessage } from './i18n/errors.js';
import { intlLocale } from './lib/copy.js';
import { openEpicCount } from './lib/epic.js';
import { readBrowserPreference, writeBrowserPreference } from './lib/browser-storage.js';
import { RefreshSnackbar } from './RefreshSnackbar.js';
import { BrandSplash } from './components/layout/BrandSplash.js';
import { FocusCard } from './components/layout/FocusCard.js';
import { EpicsEntry, Sidebar, SidebarAddAction, SidebarItem, SidebarSection } from './components/layout/Sidebar.js';
import { StatusView, type PageState } from './components/layout/StatusView.js';
import { TopBar } from './components/layout/TopBar.js';
import { WorkspaceAvatar, WorkspaceMenu } from './components/layout/WorkspaceMenu.js';
import { tenantHue, tenantUrl } from './lib/tenant.js';
import { useThemeMode } from './theme-mode.js';
import { createThemeForMode, Wordmark } from './theme.js';
import { tk } from './theme/taskoid-theme.js';
import { EmailVerificationBanner, type Account } from './features/auth/EmailVerificationBanner.js';
import { CreateTenantForm } from './features/settings/CreateTenantForm.js';
import { EpicRestoreSync } from './features/epics/EpicRestoreSync.js';
import { LiveCount } from './features/live/LiveCount.js';
import { LiveProvider } from './features/live/LiveProvider.js';
import { InspectorHost } from './features/inspector/InspectorHost.js';
import { endInspectorSession } from './features/inspector/index.web.js';
import { SearchAction, ShortcutActions, ShortcutMenuItems } from './features/shortcuts/ShortcutActions.js';
import { ShortcutLayer } from './features/shortcuts/ShortcutLayer.js';
import { QuickAddHost } from './features/tasks/QuickAddHost.js';
import { ProjectDialogHost, useProjectNavHandlers } from './features/projects/ProjectDialogHost.js';
import { useQuickAddRequest } from './features/tasks/quick-add-context.js';
import { groupToday, mergeById } from './lib/day-groups.js';
import { localDate } from './lib/due.js';

const RoleLabel = styled('span')(({ theme }) => ({
  marginLeft: 'auto',
  ...theme.typography.caption,
  color: tk(theme).text.tertiary,
}));

const errorCodeOf = (error: unknown): string | null =>
  error instanceof ApiError ? error.appError.code : null;

const sessionOf = (userId: string, tenant: { id: string } | null | undefined) => `${userId}:${tenant?.id ?? 'none'}`;

const useSignOut = () => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    ...actions.signOut,
    onSuccess: async () => {
      endInspectorSession();
      await queryClient.invalidateQueries();
      await navigate({ to: '/login' });
    },
  });
};

export const AppLayout = () => {
  const { t } = useI18n();
  const navigate = useNavigate();
  const me = useQuery(actions.me);
  const code = errorCodeOf(me.error);
  const unauthorized = code === 'unauthorized';

  useEffect(() => {
    if (!unauthorized) return;
    endInspectorSession();
    void navigate({ to: '/login', replace: true });
  }, [unauthorized, navigate]);

  // Nothing authenticated may render before the session resolves — the shell
  // chrome would advertise the app's navigation to a logged-out visitor.
  if (me.isPending || unauthorized) return <BrandSplash host={window.location.hostname} />;

  const noTenantHere =
    code === 'forbidden' || code === 'workspace_not_found' || (me.data && !me.data.tenant);
  if (noTenantHere) {
    const account = me.data;
    return account === undefined ? <Onboarding account={null} /> : (
      <LocaleProvider key={account.userId} userId={account.userId}>
        <Onboarding account={account} />
      </LocaleProvider>
    );
  }

  if (!me.data) {
    return (
      <Shell
        state={{ kind: 'error', message: t(errorMessage(me.error)) }}
      />
    );
  }

  return <WorkspaceShell key={sessionOf(me.data.userId, me.data.tenant)} tenant={me.data.tenant} account={me.data} />;
};

type Tenant = {
  id: string;
  slug: string;
  name: string;
  staffRole: 'owner' | 'admin' | null;
  memberId: string | null;
};

interface ShellProps {
  tenant?: Tenant | null;
  account?: Account | null;
  session?: string;
  state?: PageState;
}

const SidebarLink = createLink(SidebarItem);
const EpicsLink = createLink(EpicsEntry);

const keepOuterTheme = (outer: Theme) => outer;

const ICON = { size: 18, strokeWidth: 1.6, 'aria-hidden': true } as const;

const WorkspaceShell = ({ tenant, account }: { tenant: Tenant | null; account: Account & { userId: string } }) => {
  const workspace = useQuery({ ...actions.workspace, enabled: tenant !== null });
  return (
    <LocaleProvider userId={account.userId} {...(tenant === null ? {} : { workspaceId: tenant.id })} workspaceLocale={workspace.data?.locale}>
      <Shell tenant={tenant} account={account} session={sessionOf(account.userId, tenant)} />
    </LocaleProvider>
  );
};

const collapsedIds = z.array(z.string());

const useCollapsedProjects = (slug: string) => {
  const storageKey = `taskoid-sidebar:${slug}`;
  const [collapsed, setCollapsed] = useState(() => new Set(collapsedIds.safeParse(readBrowserPreference(storageKey)).data));
  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCollapsed(next);
    writeBrowserPreference(storageKey, [...next]);
  };
  return { collapsed, toggle };
};

const WorkspaceProjects = ({ collapsed, toggle }: ReturnType<typeof useCollapsedProjects>) => {
  const { t, f, locale } = useI18n();
  const projects = useQuery(actions.projects);
  const navHandlers = useProjectNavHandlers();
  const number = new Intl.NumberFormat(intlLocale(locale));
  const listed = (projects.data?.items ?? []).filter((project) => !project.isInbox);
  const notice = projects.isPending ? t('loadingProjects') : projects.isError ? t(errorMessage(projects.error)) :
    listed.length === 0 ? t('noProjects') : undefined;
  return (
    <ProjectsNav projects={listed} collapsed={collapsed} notice={notice}
      toggle={toggle}
      onAddProject={navHandlers.onAddProject}
      onEditProject={navHandlers.onEditProject}
      renderLink={(project, dot) => {
        const open = project.openTaskCount;
        return (
          <SidebarLink to="/app/tasks" search={{ project: project.id }} activeOptions={{ exact: true }}
            icon={dot} label={project.name} title={project.name}
            count={<LiveCount id={project.id}>{open === undefined ? null : <span aria-label={f.openTaskCount(open)}>{number.format(open)}</span>}</LiveCount>} />
        );
      }}
    />
  );
};

const countLabel = (count: number | undefined, label: (count: number) => string) =>
  count === undefined || count === 0 ? undefined : <span aria-label={label(count)}>{count}</span>;

const InboxEntry = () => {
  const { t, f } = useI18n();
  const projects = useQuery(actions.projects);
  const inbox = projects.data?.items.find((project) => project.isInbox);
  return <SidebarLink to="/app/inbox" icon={<Inbox {...ICON} />} label={t('inbox')} count={countLabel(inbox?.openTaskCount, f.openTaskCount)} />;
};

const TodayEntry = () => {
  const { t, f } = useI18n();
  const today = localDate(new Date());
  const due = useQuery(actions.tasksByDay({ dueTo: today, open: 'true' }));
  const deadline = useQuery(actions.tasksByDay({ deadlineFrom: today, deadlineTo: today, open: 'true' }));
  const groups = due.data === undefined || deadline.data === undefined ? undefined : groupToday(mergeById(due.data.items, deadline.data.items), today);
  const count = groups === undefined ? undefined : groups.overdue.length + groups.today.length;
  return <SidebarLink to="/app/today" icon={<Calendar {...ICON} />} label={t('today')} count={countLabel(count, f.openTaskCount)} />;
};

const AddTaskEntry = () => {
  const { t } = useI18n();
  const request = useQuickAddRequest();
  return <SidebarAddAction label={t('addTask')} onClick={() => request()} />;
};

const QuickAddFab = () => {
  const { t } = useI18n();
  const request = useQuickAddRequest();
  return (
    <Fab
      onClick={() => request('sheet')}
      aria-label={t('addTask')}
      sx={{ position: 'fixed', right: 16, bottom: 24, display: { xs: 'inline-flex', md: 'none' } }}
    >
      <Plus size={24} strokeWidth={2.2} aria-hidden />
    </Fab>
  );
};

const LEGACY_OPEN = 'legacy:open';
const LEGACY_PAGES: ReadonlySet<string> = new Set(['/app/board', '/app/team-board']);

const useLegacySection = ({ collapsed, toggle }: ReturnType<typeof useCollapsedProjects>, pathname: string) => {
  const [closedOn, setClosedOn] = useState<string | null>(null);
  const stored = collapsed.has(LEGACY_OPEN);
  const onLegacyPage = LEGACY_PAGES.has(pathname);
  const open = stored || (onLegacyPage && closedOn !== pathname);
  return {
    open,
    toggle: () => {
      if (onLegacyPage && !stored) {
        setClosedOn(open ? pathname : null);
        return;
      }
      if (onLegacyPage) setClosedOn(pathname);
      toggle(LEGACY_OPEN);
    },
  };
};

const LIST_PAGES: ReadonlySet<string> = new Set(['/app', '/app/', '/app/tasks', '/app/inbox', '/app/today', '/app/upcoming', '/app/overview', '/app/portfolio']);

const WorkspaceEpics = () => {
  const epics = useQuery(actions.epics);
  return <EpicsLink to="/app/epics" openCount={epics.data === undefined ? undefined : openEpicCount(epics.data.items)} />;
};

const destinations = ['overview', 'portfolio', 'tasks', 'today', 'inbox', 'upcoming', 'epics', 'settings', 'members', 'board'] as const;

const Shell = ({ tenant = null, account = null, session = 'none', state }: ShellProps) => {
  const { t } = useI18n();
  const { mode } = useThemeMode();
  const signOut = useSignOut();
  const tenants = useQuery({ ...actions.tenants, enabled: tenant !== null });
  const { href, pathname, search } = useRouterState({ select: (router) => router.location });
  const project = pathname === '/app/tasks' && typeof search.project === 'string' ? search.project : undefined;
  const slug = tenant?.slug ?? 'app';
  const projectCollapse = useCollapsedProjects(slug);
  const legacy = useLegacySection(projectCollapse, pathname);
  const hue = tenantHue(slug);
  const accentTheme = useMemo(
    () => (mode === 'taskoid' ? keepOuterTheme : createThemeForMode(mode, hue)),
    [mode, hue],
  );
  const workspaceName = tenant?.name ?? 'taskoid';
  const destination = destinations.find((key) => key === pathname.split('/')[2]);

  const shell = (aside: ReactNode) => (
    <AppShell
      location={href}
      aside={aside}
      sidebar={
        <Sidebar
          header={
            <WorkspaceMenu
              name={workspaceName}
              hue={hue}
              email={account?.email ?? null}
              signingOut={signOut.isPending}
              onSignOut={() => signOut.mutate()}
              ready={tenant === null || !tenants.isPending}
              renderItems={(close) => (
                <>
                  <TenantItems activeSlug={tenant?.slug ?? null} onPick={close} />
                  <Divider />
                  <ShortcutMenuItems onPick={close} />
                </>
              )}
            />
          }
          footer={<SidebarLink to="/app/settings" icon={<Settings {...ICON} />} label={t('settings')} />}
        >
          <AddTaskEntry />
          {tenant === null ? null : <>
            <SidebarLink to="/app/overview" icon={<LayoutDashboard {...ICON} />} label={t('overview')} />
            <SidebarLink to="/app/portfolio" icon={<ChartGantt {...ICON} />} label={t('portfolio')} />
            <InboxEntry />
            <TodayEntry />
            <SidebarLink to="/app/upcoming" icon={<CalendarDays {...ICON} />} label={t('upcoming')} />
            <WorkspaceEpics />
          </>}
          <SidebarLink to="/app/tasks" activeOptions={{ exact: true }} search={{}} icon={<ListTodo {...ICON} />} label={t('tasks')} />
          <SidebarLink
            to="/app"
            activeOptions={{ exact: true }}
            icon={<NotebookPen {...ICON} />}
            label={t('ledger')}
          />
          {tenant?.staffRole ? (
            <SidebarLink to="/app/members" icon={<Users {...ICON} />} label={t('members')} />
          ) : null}
          {tenant === null ? null : <WorkspaceProjects {...projectCollapse} />}
          <SidebarSection label={t('legacy')} expanded={legacy.open} onToggle={legacy.toggle}>
            <SidebarLink to="/app/board" icon={<SquareKanban {...ICON} />} label={t('board')} />
            <SidebarLink to="/app/team-board" icon={<Columns3 {...ICON} />} label={t('teamBoard')} />
          </SidebarSection>
        </Sidebar>
      }
      topBar={
        <TopBar
          crumbs={destination === undefined ? [workspaceName] : [workspaceName, t(destination)]}
          actions={state === undefined ? <SearchAction /> : null}
        />
      }
      fab={LIST_PAGES.has(pathname) ? <QuickAddFab /> : null}
      {...(state === undefined ? {} : { state })}
    >
      <EmailVerificationBanner account={account} />
      <Outlet />
      <RefreshSnackbar />
      <EpicRestoreSync />
      <ShortcutActions canSeeMembers={tenant?.staffRole != null} onSignOut={() => signOut.mutate()} />
    </AppShell>
  );

  return (
    <ThemeProvider theme={accentTheme}>
      <LiveProvider enabled={tenant != null}>
        <ShortcutLayer>
          <ProjectDialogHost>
            <QuickAddHost projectId={project} location={href}>
              <InspectorHost isOwner={tenant?.staffRole === 'owner'} canReadAudit={tenant?.staffRole === 'owner' || tenant?.staffRole === 'admin'} session={session}>{shell}</InspectorHost>
            </QuickAddHost>
          </ProjectDialogHost>
        </ShortcutLayer>
      </LiveProvider>
    </ThemeProvider>
  );
};

const TenantItems = ({ activeSlug, onPick }: { activeSlug: string | null; onPick: () => void }) => {
  const { t } = useI18n();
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
            <RoleLabel>{t(membership.staffRole)}</RoleLabel>
          </MenuItem>
        );
      })}
      <MenuItem component={RouterLink} to="/app/settings" onClick={onPick}>
        <Plus size={16} strokeWidth={1.6} aria-hidden />
        {t('manageTenants')}
      </MenuItem>
    </>
  );
};

const Onboarding = ({ account }: { account: Account | null }) => {
  const { t, f } = useI18n();
  const tenants = useQuery(actions.tenants);
  const signOut = useSignOut();
  const canCreateTenant = tenants.data?.canCreateTenant === true;
  const tenantLinks =
    tenants.data && tenants.data.tenants.length > 0 ? (
      <Box sx={{ mb: '1.4rem' }}>
        <Typography variant="overline">{t('yourTenants')}</Typography>
        <Stack useFlexGap spacing="0.4rem" sx={{ mt: '0.4rem' }}>
          {tenants.data.tenants.map((membership) => {
            const url = tenantUrl(membership.tenant.slug);
            return url === null ? (
              <Typography key={membership.tenant.id} variant="body2">
                {membership.tenant.name} — {f.cliWorkspace(membership.tenant.slug)}
              </Typography>
            ) : (
              <Link key={membership.tenant.id} href={url} variant="body2" sx={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                {membership.tenant.name}<ArrowRight size={14} aria-hidden />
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
          {t('signOut')}
        </Button>
      }
    >
      <StatusView
        surface={false}
        state={{
          kind: 'empty',
          title: canCreateTenant
            ? t('noTenantCreate')
            : t('noTenantHost'),
          body: tenantLinks,
          action: canCreateTenant ? <CreateTenantForm /> : undefined,
        }}
      />
      <EmailVerificationBanner account={account} />
    </FocusCard>
  );
};
